import assert from "node:assert/strict";
import { prepareNewSavedFavicon } from "../public/v1-favicon.mjs";
import { Miniflare } from "miniflare";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

const uid = () => crypto.randomUUID();
const origin = "https://studio.example.invalid";
const html = (label) =>
  "<!doctype html><html><head><title>" +
  label +
  "</title></head><body><h1>" +
  label +
  "</h1></body></html>";

import { chromium } from "playwright-core";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";

async function run(width, preflight) {
  const root = await mkdtemp(join(tmpdir(), "lw60-d1-history-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "history-fixture",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "history-d1" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default {fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  let browser;
  try {
    const db = await mf.getD1Database("DB");
    await db.batch(
      [
        ...googleAccountSchema,
        ...publicOAuthSchema,
        ...publicCallbackSchema,
        ...workspaceSchema,
        ...sectionRevisionSchema,
      ].map((sql) => db.prepare(sql)),
    );
    const account = uid(),
      session = Buffer.alloc(32, 7).toString("base64url"),
      digest = await digestToken(session),
      now = Date.now();
    const state = "synthetic-history";
    await db.batch([
      db
        .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
        .bind(account, "https://accounts.google.com", account),
      db
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
        .bind(digest, account, now + 300000),
      db
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
        .bind(state, "challenge", "proof", "browser", "", "", now - 1000, now + 300000),
      db.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").bind(state, digest),
    ]);
    // Actual candidate route composition and real Workerd D1 service; no generation.
    const route = createAccountWorkspaceCandidateRouter({
      mode: "test",
      studioOrigin: origin,
      key: new Uint8Array(32).fill(8),
      ledgerForRequest: () => {
        throw Error("No generation in history fixture");
      },
      readQuota: () => {
        throw Error("No quota calls in history fixture");
      },
      provider: {
        run: () => {
          throw Error("No provider calls in history fixture");
        },
      },
    });
    const env = {
      DB: db,
      WORKSPACE_MOUNT_ENABLED: "true",
      WORKSPACE_HISTORY_RESTORE_ENABLED: "true",
    };
    let saveWrites = 0,
      dropSave = false;
    let restoreWrites = 0,
      dropRestore = false;
    const requests = [];
    const transport = async (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", "__Host-liveward_session=" + session);
      headers.set("Origin", origin);
      const method = init.method ?? "GET";
      requests.push({ path, method });
      const response = await route(new Request(origin + path, { ...init, headers }), env);
      if (method === "POST" && path.endsWith("/draft")) {
        saveWrites++;
        if (dropSave) {
          assert.equal(response.status, 200);
          dropSave = false;
          throw Error("Synthetic lost save response after commit");
        }
      }
      if (method === "POST" && path.endsWith("/restore")) {
        restoreWrites++;
        if (dropRestore) {
          assert.equal(response.status, 200);
          throw Error("Synthetic lost response after commit");
        }
      }
      return response;
    };
    const binding = await (await transport("/api/workspace/account-binding")).json();
    const accountRef = binding.accountRef;
    assert.equal(binding.status, "authenticated");
    const write = (path, body) =>
      transport(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Account-Ref": accountRef,
        },
        body: JSON.stringify(body),
      });
    const read = (path) => transport(path, { headers: { "X-Liveward-Account-Ref": accountRef } });
    const created = await write("/api/projects", {
      operationId: uid(),
      title: "Cafe",
      brief: "Cafe",
    });
    assert.equal(created.status, 201);
    const { project } = await created.json();
    const path = "/api/projects/" + project.id;
    assert.equal(
      (
        await write("/api/projects", {
          operationId: uid(),
          title: "Another website",
          brief: "Another website",
        })
      ).status,
      201,
    );
    const stage = join(root, "runtime");
    await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stage });
    assert.equal((await (await read(path)).json()).project.revisionId, null);
    if (preflight) {
      console.log("PASS synthetic local D1 setup and staged browser graph (no browser)");
      return;
    }
    const executablePath = process.env.CHROME_BIN ?? process.env.CHROME_PATH ?? "google-chrome";
    browser = await chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const assetRoot = resolve("public");
    const fixtureHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/project-restore-v8.css"><link rel="stylesheet" href="/workspace-dashboard-v8.css"></head><body><main><button id="homeButton">Home</button><section id="editor"><label for="fixtureDraft">Synthetic draft</label><textarea id="fixtureDraft"></textarea><button id="fixturePrepare">Prepare new test website</button><button id="fixtureDownload">Download confirmed website</button><output id="fixtureExportStatus"></output></section></main><script type="module" src="/fixture-history.mjs"></script></body></html>`;
    // Actual generated browser client, existing bound journal in real Chromium
    // IndexedDB, actual workspace mount; the editor text area is a synthetic app seam.
    const fixtureModule = `
      import {createStudioMount} from "/workspace-mount.mjs";
      import {createVerifiedWorkspacePorts} from "/join/verified-workspace-ports.mjs";
      import * as generated from "/runtime/entry.mjs";
            import {repairDocument} from "/design.js";
      const field=document.getElementById("fixtureDraft");
      let mount;
      let homeClicks=0;
      document.getElementById("homeButton").addEventListener("click",()=>homeClicks++);
      window.fixtureHomeClicks=()=>homeClicks;
      const ports=createVerifiedWorkspacePorts({mode:"test",generated,fetchFn:fetch.bind(window),
        hide:()=>{},readIndexedDB:()=>indexedDB,allowTransfer:()=>true,allowBriefTransfer:()=>true,
        name:"lw-test-history-native"});
      await ports.refresh();
      mount=createStudioMount({document,fetchFn:fetch.bind(window),events:window,
        flags:{workspaceMountEnabled:true,canonicalClientEnabled:true},
        captureClient:ports.captureClient,verifiedWorkspacePorts:ports,historyRestoreEnabled:true,dashboardV8Enabled:true,savedFaviconEnabled:true,
        applyFirstSaveHtml:(original,next)=>{if(field.value!==original)return false;field.value=next;return true;},
        getDraftHtml:()=>field.value,setDraftHtml:html=>{field.value=html;document.dispatchEvent(new CustomEvent("liveward:stage",{detail:"editor"}));}});
      field.addEventListener("input",()=>mount.edit(field.value));
      document.getElementById("fixturePrepare").onclick=async()=>{
        const head=mount.readCanonicalHead();
        if(!head || head.revisionId!==null) throw Error("New project required");
        const initial="<!doctype html><html><head><title>Orchard</title></head><body><h1>Orchard</h1></body></html>";
        field.value=initial;
        mount.edit(field.value);
      };
      document.getElementById("fixtureDownload").onclick=async()=>{
        const status=document.getElementById("fixtureExportStatus");
        const result=await mount.readConfirmedFaviconArtifact(repairDocument);
        if(typeof result!=="string"){status.textContent="Save first";return;}
        const anchor=document.createElement("a");
        const url=URL.createObjectURL(new Blob([result],{type:"text/html"}));
        anchor.href=url;anchor.download="fixture-site.html";anchor.click();
        setTimeout(()=>URL.revokeObjectURL(url),5000);
        status.textContent="embedded";
      };
      await mount.refreshIdentity();
      document.dispatchEvent(new CustomEvent("liveward:stage",{detail:"projects"}));
      await mount.refreshProjects();
      document.body.dataset.fixtureReady="yes";
      window.fixtureHead=()=>mount.readCanonicalHead();
    `;
    await page.route("**/*", async (intercept) => {
      const req = intercept.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return intercept.abort();
      if (url.pathname === "/")
        return intercept.fulfill({ contentType: "text/html", body: fixtureHtml });
      if (url.pathname === "/fixture-history.mjs")
        return intercept.fulfill({ contentType: "text/javascript", body: fixtureModule });
      if (url.pathname.startsWith("/api/")) {
        try {
          const response = await transport(url.pathname, {
            method: req.method(),
            headers: req.headers(),
            ...(req.postData() === null ? {} : { body: req.postData() }),
          });
          return intercept.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        } catch {
          return intercept.abort();
        }
      }
      const isStaged = url.pathname.startsWith("/runtime/");
      const base = isStaged ? stage : assetRoot;
      const relative = isStaged ? url.pathname.slice("/runtime/".length) : url.pathname.slice(1);
      if (!/^[a-zA-Z0-9_./-]+\.(?:mjs|js|css)$/.test(relative)) return intercept.abort();
      const file = resolve(base, relative);
      if (!file.startsWith(base + sep)) return intercept.abort();
      try {
        return intercept.fulfill({
          contentType: file.endsWith(".css") ? "text/css" : "text/javascript",
          body: await readFile(file),
        });
      } catch {
        return intercept.abort();
      }
    });
    const ready = async () => page.waitForSelector('body[data-fixture-ready="yes"]');
    await page.goto(origin);
    await ready();
    await page.getByRole("heading", { name: "My websites", level: 1 }).waitFor();
    const open = page.getByRole("button", { name: /Open (draft|website): Cafe/ });
    await open.click();
    await page.waitForFunction(() => globalThis.fixtureHead()?.draftVersion === 0);
    await page.getByRole("button", { name: "Prepare new test website" }).click();
    const expected = await prepareNewSavedFavicon(html("Orchard"), {
      siteName: "Cafe",
    });
    await page.waitForFunction(
      (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
      html("Orchard"),
    );
    dropSave = true;
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Check save status" }).waitFor();
    const committed = (await (await read(path)).json()).project;
    assert.equal(committed.revision.html, expected);
    assert.equal(committed.draftVersion, 1);
    assert.equal(saveWrites, 1);
    await page.getByRole("button", { name: "Download confirmed website" }).click();
    assert.equal(await page.locator("#fixtureExportStatus").textContent(), "Save first");
    const beforeCheck = requests.length;
    await page.getByRole("button", { name: "Check save status" }).click();
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
    );
    assert.ok(requests.slice(beforeCheck).every((r) => r.method === "GET"));
    assert.equal(saveWrites, 1);
    async function download() {
      const event = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download confirmed website" }).click();
      const dl = await event;
      const data = await readFile(await dl.path(), "utf8");
      const marker = data.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];
      assert.ok(marker);
      return marker;
    }
    const originalIcon = await download();
    await page
      .locator("#fixtureDraft")
      .fill(expected.replace("<h1>Orchard</h1>", "<h1>Edited</h1>"));
    await page.getByRole("button", { name: "Download confirmed website" }).click();
    assert.equal(await page.locator("#fixtureExportStatus").textContent(), "Save first");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
    );
    assert.equal(saveWrites, 2);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page
      .getByRole("button", { name: /Preview saved version/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Restore as new draft" }).waitFor();
    await page.getByRole("button", { name: "Restore as new draft" }).click();
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
    );
    const restored = (await (await read(path)).json()).project;
    assert.equal(restored.draftVersion, 3);
    assert.equal(restored.revision.html, expected);
    assert.equal(restoreWrites, 1);
    assert.equal(await download(), originalIcon);
    await page.reload();
    await ready();
    await open.click();
    await page.waitForFunction(
      (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
      expected,
    );
    assert.equal(await download(), originalIcon);
    assert.deepEqual(pageErrors, []);
    console.log(
      "PASS " +
        width +
        "px native mounted Save/Check/Restore/Download and exact reopened PNG; local-only synthetic fixture.",
    );
    await context.close();
  } finally {
    await browser?.close();
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  }
}
const preflight = process.argv.includes("--preflight");
if (preflight) await run(1440, true);
else for (const width of [1440, 390]) await run(width, false);
