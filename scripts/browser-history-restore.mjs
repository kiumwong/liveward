import assert from "node:assert/strict";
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
const html = (label) => "<html><body>" + label + "</body></html>";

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
    const first = await (
      await write(path + "/draft", {
        operationId: uid(),
        baseRevisionId: null,
        draftVersion: 0,
        document: { documentContractVersion: 1, html: html("One") },
      })
    ).json();
    const second = await (
      await write(path + "/draft", {
        operationId: uid(),
        baseRevisionId: first.revisionId,
        draftVersion: 1,
        document: { documentContractVersion: 1, html: html("Two") },
      })
    ).json();
    assert.equal(second.draftVersion, 2);

    const stage = join(root, "runtime");
    await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stage });
    assert.equal((await (await read(path)).json()).project.revisionId, second.revisionId);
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
    const fixtureHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/project-restore-v8.css"><link rel="stylesheet" href="/workspace-dashboard-v8.css"></head><body><main><button id="homeButton">Home</button><section id="editor"><label for="fixtureDraft">Synthetic draft</label><textarea id="fixtureDraft"></textarea></section></main><script type="module" src="/fixture-history.mjs"></script></body></html>`;
    // Actual generated browser client, existing bound journal in real Chromium
    // IndexedDB, actual workspace mount; the editor text area is a synthetic app seam.
    const fixtureModule = `
      import {createStudioMount} from "/workspace-mount.mjs";
      import {createVerifiedWorkspacePorts} from "/join/verified-workspace-ports.mjs";
      import * as generated from "/runtime/entry.mjs";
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
        captureClient:ports.captureClient,verifiedWorkspacePorts:ports,historyRestoreEnabled:true,dashboardV8Enabled:true,
        canonicalAutosaveEnabled:true,canonicalAutosaveMs:2500,canAutosaveCanonical:()=>true,
        getDraftHtml:()=>field.value,setDraftHtml:html=>{field.value=html;document.dispatchEvent(new CustomEvent("liveward:stage",{detail:"editor"}));}});
      field.addEventListener("input",()=>mount.edit(field.value));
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
    const search = page.locator("#lw-workspace-project-search");
    await search.fill("Cafe");
    assert.equal(await page.getByText("Another website", { exact: true }).isVisible(), false);
    await search.fill("");
    await page.getByText("Another website", { exact: true }).waitFor();
    const beforeHome = requests.length;
    await page.getByRole("button", { name: "Create website", exact: true }).click();
    assert.equal(await page.evaluate(() => globalThis.fixtureHomeClicks()), 1);
    assert.ok(requests.slice(beforeHome).every((row) => row.method === "GET"));
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
      ),
      false,
    );
    await page.getByRole("button", { name: "Open draft: Cafe", exact: true }).click();
    await page.waitForFunction(
      (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
      html("Two"),
    );
    assert.equal(await page.locator("#workspaceProjectList").isVisible(), false);
    await page.getByRole("button", { name: "History", exact: true }).click();
    const preview = page.getByRole("button", { name: /Preview saved version/ }).first();
    await preview.click();
    await page.getByRole("button", { name: "Restore as new draft" }).waitFor();
    assert.equal(await page.locator(".workspace-restore-preview").count(), 1);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(restoreWrites, 0);
    assert.equal(await page.locator("#fixtureDraft").inputValue(), html("Two"));
    await preview.click();
    await page.getByRole("button", { name: "Restore as new draft" }).waitFor();
    dropRestore = true;
    await page.getByRole("button", { name: "Restore as new draft" }).click();
    await page.getByRole("button", { name: "Check restore status" }).waitFor();
    assert.equal(restoreWrites, 1);
    const committed = (await (await read(path)).json()).project;
    assert.equal(committed.draftVersion, 3);
    assert.equal(committed.revision.html, html("One"));
    // Actual browser navigation reload; keep the same browsing context and its
    // IndexedDB. The page bootstraps a fresh verified client using that journal.
    dropRestore = false;
    await page.reload();
    await ready();
    await page.getByRole("button", { name: "Open draft: Cafe", exact: true }).click();
    await page.waitForFunction(
      (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
      html("One"),
    );
    const before = requests.length;
    await page.getByRole("button", { name: "Check save status" }).click();
    await page.waitForFunction(
      () => !globalThis.document.getElementById("workspaceCheckSave").disabled,
    );
    await page.waitForFunction(() =>
      globalThis.document.getElementById("workspaceSaveStatus").textContent.includes("newer"),
    );
    assert.ok(requests.slice(before).every((row) => row.method === "GET"));
    assert.equal(restoreWrites, 1);
    // Use the existing mounted conflict reopen control; it rereads exact
    // current project bytes and resets the write base.
    const reopen = page.getByRole("button", {
      name: "Use the newer version and discard my changes",
    });
    if (await reopen.isVisible()) await reopen.click();
    else {
      // The mount's dedicated reopen button is selected by its accessible copy.
      await page
        .getByRole("button", { name: /Reopen|Reload newer version/i })
        .first()
        .click();
    }
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
    );
    assert.equal(await page.locator("#fixtureDraft").inputValue(), html("One"));
    await page.locator("#fixtureDraft").fill(html("After reload"));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
    );
    const saved = (await (await read(path)).json()).project;
    assert.equal(saved.draftVersion, 4);
    assert.equal(saved.revision.html, html("After reload"));
    assert.equal((await (await read(path + "/history")).json()).revisions.length, 4);
    // Native canonical autosave uses the same confirmed D1 revision path.
    // Two quick deliberate edits coalesce, with no explicit Save click.
    await page.locator("#fixtureDraft").fill(html("Autosave one"));
    await page.locator("#fixtureDraft").fill(html("Autosave two"));
    await page.waitForFunction(
      () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
      {},
      { timeout: 12000 },
    );
    const autoSaved = (await (await read(path)).json()).project;
    assert.equal(autoSaved.draftVersion, 5);
    assert.equal(autoSaved.revision.html, html("Autosave two"));
    assert.equal((await (await read(path + "/history")).json()).revisions.length, 5);
    // Newly introduced embedded data needs explicit Save.
    await page
      .locator("#fixtureDraft")
      .fill('<html><body><img src="data:image/png;base64,AAAA"></body></html>');
    await page.waitForTimeout(3000);
    assert.equal((await (await read(path)).json()).project.draftVersion, 5);
    assert.equal(await page.locator("#workspaceSaveStatus").innerText(), "Unsaved changes");
    console.log(
      "PASS " +
        width +
        "px canonical autosave coalesces real D1 revisions; new embedded data requires explicit Save",
    );
    assert.deepEqual(pageErrors, []);
    const overflow = await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
    );
    assert.equal(overflow, false);
    console.log(
      "PASS " +
        width +
        "px native history preview/cancel/restore/reload/Check/reopen/Save with real D1 and IndexedDB",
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
