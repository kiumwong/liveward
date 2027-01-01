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
import { CONTENT_CSP } from "../public/content-csp.js";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";
import { rollingAutosaveSchema } from "../tests/fixtures/rolling-autosave-schema.mjs";

const uid = () => crypto.randomUUID();
const origin = "https://studio.example.invalid";
const html = (label) => "<html><body>" + label + "</body></html>";

import { chromium } from "playwright-core";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";

async function run(
  width,
  preflight,
  rolling = false,
  nativeStudio = false,
  dashboardOnly = false,
  structured = false,
) {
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
        ...(rolling ? await rollingAutosaveSchema() : []),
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
    let activeSession = session;
    const alternateSession = Buffer.alloc(32, 8).toString("base64url");
    if (nativeStudio || dashboardOnly) {
      const alternate = uid(),
        alternateDigest = await digestToken(alternateSession);
      const alternateState = "synthetic-history-alternate";
      await db.batch([
        db
          .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
          .bind(alternate, "https://accounts.google.com", alternate),
        db
          .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
          .bind(alternateDigest, alternate, now + 300000),
        db
          .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
          .bind(
            alternateState,
            "challenge-alt",
            "proof-alt",
            "browser-alt",
            "",
            "",
            now - 1000,
            now + 300000,
          ),
        db
          .prepare("INSERT INTO public_oauth_session_links VALUES (?,?)")
          .bind(alternateState, alternateDigest),
      ]);
    }
    // Actual candidate route composition and real Workerd D1 service; no generation.
    const route = createAccountWorkspaceCandidateRouter({
      mode: "test",
      studioOrigin: origin,
      rollingAutosave: rolling,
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
      ...(structured ? { WORKSPACE_SECTION_EDITING: "on" } : {}),
    };
    let restoreWrites = 0,
      dropRestore = false,
      dropRolling = false;
    let holdHistoryPreview = false,
      releaseHistoryPreview = null;
    const requests = [];
    const transport = async (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", "__Host-liveward_session=" + activeSession);
      headers.set("Origin", origin);
      const method = init.method ?? "GET";
      requests.push({ path, method });
      const response = await route(new Request(origin + path, { ...init, headers }), env);
      if (method === "GET" && /\/history\/[^/]+$/.test(path) && holdHistoryPreview) {
        holdHistoryPreview = false;
        await new Promise((resolve) => {
          releaseHistoryPreview = resolve;
        });
      }
      if (method === "PUT" && path.endsWith("/rolling-draft") && dropRolling) {
        dropRolling = false;
        assert.equal(response.status, 200);
        throw Error("Synthetic lost working draft response after commit");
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
    const firstManifest = {
      sectionContractVersion: 1,
      sections: [
        {
          id: "hero",
          kind: "hero",
          fields: { title: "One", body: "Retained structured draft" },
          photos: [
            {
              attrs: [
                ["class", "lw-photo"],
                [
                  "src",
                  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
                ],
                ["alt", "Private retained image"],
                ["data-lw-photo-id", "retained-photo"],
                ["data-lw-photo-source", "upload:local"],
              ],
            },
          ],
        },
      ],
    };
    const first = await (
      await write(path + "/draft", {
        operationId: uid(),
        baseRevisionId: null,
        draftVersion: 0,
        ...(structured
          ? { revision: firstManifest }
          : { document: { documentContractVersion: 1, html: html("One") } }),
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
    let expectedRestored = html("One");
    if (structured) {
      const rendered = await (await read(path + "/revisions/" + first.revisionId)).json();
      assert.equal(rendered.revisionId, first.revisionId);
      assert.deepEqual(rendered.revision.sections, firstManifest.sections);
      expectedRestored = rendered.html.replace(
        '<meta http-equiv="Content-Security-Policy" content="' + CONTENT_CSP + '">',
        "",
      );
      env.WORKSPACE_SECTION_EDITING = "off";
      assert.equal((await read(path + "/revisions/" + first.revisionId)).status, 404);
      assert.equal(
        (
          await write(path + "/history/" + first.revisionId + "/restore", {
            operationId: uid(),
            baseRevisionId: second.revisionId,
            draftVersion: 2,
          })
        ).status,
        400,
      );
      assert.equal((await (await read(path)).json()).project.revisionId, second.revisionId);
      env.WORKSPACE_SECTION_EDITING = "on";
      restoreWrites = 0;
    }

    const stage = join(root, "runtime");
    await stageWorkspaceBrowserAssets({
      mode: dashboardOnly ? "production" : "test",
      outputDir: stage,
    });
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
    const fixtureHtml = nativeStudio
      ? await readFile("public/index.html", "utf8")
      : `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/project-restore-v8.css"><link rel="stylesheet" href="/workspace-dashboard-v8.css"></head><body><main><button id="homeButton">Home</button><section id="editor"><label for="fixtureDraft">Synthetic draft</label><textarea id="fixtureDraft"></textarea></section></main><script type="module" src="/fixture-history.mjs"></script></body></html>`;
    // Actual generated browser client, existing bound journal in real Chromium
    // IndexedDB, actual workspace mount; the editor text area is a synthetic app seam.
    const fixtureModule = `
      import {createStudioMount} from "/workspace-mount.mjs";
      import {createRollingDraftController} from "/rolling-draft-controller.mjs";
      import {createVerifiedWorkspacePorts} from "/join/verified-workspace-ports.mjs";
      import * as generated from "/runtime/entry.mjs";
      const field=document.getElementById("fixtureDraft");
      let mount;
      let homeClicks=0;
      document.getElementById("homeButton").addEventListener("click",()=>homeClicks++);
      window.fixtureHomeClicks=()=>homeClicks;
      const ports=createVerifiedWorkspacePorts({mode:${dashboardOnly ? "generated.productionMode" : '"test"'},generated,fetchFn:fetch.bind(window),
        hide:()=>{},readIndexedDB:()=>indexedDB,allowTransfer:()=>true,allowBriefTransfer:()=>true,
        name:"${dashboardOnly ? "lw-workspace-v1-history-native" : "lw-test-history-native"}",rollingAutosave:${rolling}});
      await ports.refresh();
      mount=createStudioMount({document,fetchFn:fetch.bind(window),events:window,
        flags:{workspaceMountEnabled:true,canonicalClientEnabled:true},
        captureClient:ports.captureClient,verifiedWorkspacePorts:ports,historyRestoreEnabled:true,dashboardV8Enabled:true,
        rollingAutosave:${rolling},createRollingDraftController,rollingAutosaveMs:250,canAutosaveCanonical:()=>true,
        getDraftHtml:()=>field.value,setDraftHtml:html=>{field.value=html;document.dispatchEvent(new CustomEvent("liveward:stage",{detail:"editor"}));}});
      field.addEventListener("input",()=>mount.edit(field.value));
      await mount.refreshIdentity();
      document.dispatchEvent(new CustomEvent("liveward:stage",{detail:"projects"}));
      await mount.refreshProjects();
      document.body.dataset.fixtureReady="yes";
      window.fixtureHead=()=>mount.readCanonicalHead();
      window.fixtureRefresh=()=>mount.refreshProjects();
    `;
    await context.route("**/*", async (intercept) => {
      const req = intercept.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return intercept.abort();
      if (url.pathname === "/")
        return intercept.fulfill({ contentType: "text/html", body: fixtureHtml });
      // Actual app.js and studio-entry are kept intact except the explicit
      // test-only workspace composition injection in the local intercept.
      if (nativeStudio && url.pathname === "/join/studio-entry.mjs") {
        let entry = await readFile("public/join/studio-entry.mjs", "utf8");
        entry = entry.replace(
          'loadProductionWorkspace: () => import("/workspace-runtime/entry.mjs"),',
          'stagedWorkspace: await import("/runtime/entry.mjs"), localWorkspacePolicy: {readIndexedDB:()=>indexedDB, allowTransfer:()=>true, allowBriefTransfer:()=>true, historyRestore:true, dashboardV8:true, rollingAutosave:true, rollingAutosaveMs:250},',
        );
        return intercept.fulfill({ contentType: "text/javascript", body: entry });
      }
      if (nativeStudio && url.pathname === "/api/studio/landing-config") {
        return intercept.fulfill({
          contentType: "application/json",
          headers: { "Cache-Control": "no-store" },
          body: JSON.stringify({ r92LandingEnabled: false }),
        });
      }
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
    const ready = async () =>
      nativeStudio
        ? page.waitForFunction(
            () =>
              globalThis.document.documentElement.dataset.workspaceMount === "on" &&
              globalThis.document.getElementById("projectsButton")?.disabled === false &&
              !globalThis.document.documentElement.dataset.studioFirstPaint,
          )
        : page.waitForSelector('body[data-fixture-ready="yes"]');
    await page.goto(origin);
    await ready();
    if (nativeStudio) {
      await page.locator("#projectsButton").click();
      await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      const waitFor = (copy) =>
        page.waitForFunction(
          (t) => globalThis.document.getElementById("workspaceSaveStatus").textContent === t,
          copy,
        );
      await waitFor("Saved");
      await page.locator("#showCode").click();
      const field = page.locator("#code");
      await field.fill(html("Committed actual Studio edit"));
      await page.waitForTimeout(400);
      assert.equal(
        (await (await read(path + "/rolling-draft")).json()).rolling,
        null,
        "uncommitted HTML must not dispatch",
      );
      await page.locator("#showPreview").click();
      await waitFor("Autosaved working draft — Save to keep a version");
      assert.equal(
        (await (await read(path + "/rolling-draft")).json()).rolling.html,
        html("Committed actual Studio edit"),
      );
      assert.equal((await (await read(path)).json()).project.revisionId, second.revisionId);
      // Simulate the verified same-browser session changing to another
      // synthetic account. The existing lifecycle must fence private
      // editor bytes and working-copy actions before that account renders.
      activeSession = alternateSession;
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.PopStateEvent("popstate")));
      await page.waitForFunction(() => {
        const editor = globalThis.document.getElementById("editor");
        const actions = globalThis.document.getElementById("workspaceRollingActions");
        const code = globalThis.document.getElementById("code");
        return (
          !code.value.includes("Committed actual Studio edit") && (editor.hidden || actions?.hidden)
        );
      });
      assert.notEqual((await read(path + "/rolling-draft")).status, 200);
      activeSession = session;
      await page.reload();
      await ready();
      await page.locator("#projectsButton").click();
      await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      await page.getByRole("button", { name: "Recover working draft", exact: true }).waitFor();
      await page.getByRole("button", { name: "Recover working draft", exact: true }).click();
      await waitFor("Autosaved working draft — Save to keep a version");
      await page.locator("#workspaceSave").click();
      await waitFor("Saved");
      assert.equal(
        (await (await read(path)).json()).project.revision.html,
        html("Committed actual Studio edit"),
      );
      assert.equal((await (await read(path)).json()).project.draftVersion, 3);
      assert.deepEqual(await (await read(path + "/rolling-draft")).json(), { rolling: null });
      assert.equal((await (await read(path + "/history")).json()).revisions.length, 3);
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        ),
        false,
      );
      assert.deepEqual(pageErrors, []);
      console.log(
        "PASS " +
          width +
          "px actual Studio app HTML commit event → rolling → owner switch fence → reload/recover → explicit Save promotion, exact real D1",
      );
      await context.close();
      return;
    }
    await page.getByRole("heading", { name: "My websites", level: 1 }).waitFor();
    if (dashboardOnly) {
      const more = page.getByRole("button", { name: "More options for Cafe", exact: true });
      if (structured) {
        await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
        await page.waitForFunction(
          () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
        );
        await page.locator("#fixtureDraft").fill(html("Unsaved local edits"));
        await page.waitForFunction(
          () =>
            globalThis.document.getElementById("workspaceSaveStatus").textContent ===
            "Unsaved changes",
        );
        await page.evaluate(() =>
          globalThis.document.dispatchEvent(
            new CustomEvent("liveward:stage", { detail: "projects" }),
          ),
        );
        await more.click();
        await page.getByRole("button", { name: "Version history", exact: true }).click();
        await page
          .getByRole("button", { name: /Saved version/ })
          .first()
          .click();
        const readOnly = page.locator(".lw-v8-project-dialog[open]");
        await readOnly.locator("iframe").nth(1).waitFor();
        assert.equal(await readOnly.getByRole("button", { name: "Restore to draft" }).count(), 0);
        assert.match(await readOnly.textContent(), /Save or explicitly discard/);
        await readOnly.getByRole("button", { name: "Close" }).click();
        assert.equal(restoreWrites, 0);
        assert.equal(await page.locator("#fixtureDraft").inputValue(), html("Unsaved local edits"));
        await page.reload();
        await ready();
      }

      await more.click();
      await page.getByRole("button", { name: "Version history", exact: true }).click();
      await page
        .getByRole("button", { name: /Saved version/ })
        .first()
        .click();
      const dialog = page.locator(".lw-v8-project-dialog[open]");
      await dialog.getByRole("heading", { name: "Compare drafts" }).waitFor();
      await dialog.getByRole("button", { name: "Restore to draft" }).waitFor();
      assert.equal(await dialog.locator("iframe").count(), 2);
      // V8 compare uses compact previews, not the legacy 600px editor canvas.
      const previewSizes = await dialog.locator("iframe").evaluateAll((frames) =>
        frames.map((frame) => ({
          height: frame.getBoundingClientRect().height,
          width: frame.getBoundingClientRect().width,
        })),
      );
      assert.ok(
        previewSizes.every(({ height, width }) => height <= 205 && height >= 190 && width > 0),
      );
      const restoreButton = dialog.getByRole("button", { name: "Restore to draft" });
      await restoreButton.scrollIntoViewIfNeeded();
      assert.equal(await restoreButton.isVisible(), true);
      await dialog.getByRole("button", { name: "Back to history" }).click();
      await dialog
        .getByRole("button", { name: /Saved version/ })
        .first()
        .waitFor();
      await dialog.getByRole("button", { name: "Close" }).click();
      assert.equal(restoreWrites, 0);
      // Fence a held old-account preview before a different account paints.
      await more.click();
      await page.getByRole("button", { name: "Version history", exact: true }).click();
      holdHistoryPreview = true;
      await page
        .getByRole("button", { name: /Saved version/ })
        .first()
        .click();
      const waitUntil = Date.now() + 8000;
      while (!releaseHistoryPreview && Date.now() < waitUntil)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(releaseHistoryPreview);
      activeSession = alternateSession;
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.PopStateEvent("popstate")));
      await dialog.waitFor({ state: "detached" });
      releaseHistoryPreview();
      assert.equal(restoreWrites, 0);
      activeSession = session;
      await page.reload();
      await ready();
      await more.click();
      await page.getByRole("button", { name: "Version history", exact: true }).click();
      await page
        .getByRole("button", { name: /Saved version/ })
        .first()
        .click();
      dropRestore = true;
      await page.getByRole("button", { name: "Restore to draft" }).click();
      await page.getByRole("button", { name: "Check restore status" }).waitFor();
      assert.equal(restoreWrites, 1);
      // A lost acknowledgement retains the visible read-only recovery route.
      assert.equal(await dialog.getByRole("button", { name: "Close" }).isDisabled(), true);
      assert.equal(
        await dialog
          .getByRole("button", { name: "Check restore status" })
          .evaluate((button) => button === globalThis.document.activeElement),
        true,
      );
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 1);
      assert.equal(
        await dialog.getByRole("button", { name: "Check restore status" }).isVisible(),
        true,
      );
      const requestsBeforeRefresh = requests.length;
      assert.equal(
        await page.evaluate(async () => (await globalThis.fixtureRefresh()).reason),
        "restore_pending",
      );
      assert.equal(requests.length, requestsBeforeRefresh);
      assert.equal(await dialog.count(), 1);
      dropRestore = false;
      const checkStart = requests.length;
      await page.getByRole("button", { name: "Check restore status" }).click();
      await page.waitForFunction(
        (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
        expectedRestored,
      );
      assert.ok(requests.slice(checkStart).every((row) => row.method === "GET"));
      const restored = (await (await read(path)).json()).project;
      assert.equal(restored.draftVersion, 3);
      if (structured) {
        assert.equal(restored.revision.sectionContractVersion, 1);
        assert.deepEqual(restored.revision.sections, firstManifest.sections);
        assert.notEqual(restored.revisionId, first.revisionId);
      } else assert.equal(restored.revision.html, html("One"));
      assert.equal(restoreWrites, 1);
      assert.equal(await dialog.count(), 0);
      if (structured) {
        // Prove the restored revision is still section-editable, not a flattened document.
        const editResponse = await write(path + "/draft/section", {
          operationId: uid(),
          baseRevisionId: restored.revisionId,
          draftVersion: restored.draftVersion,
          sectionId: "hero",
          changes: { title: "Edited restored section" },
        });
        assert.equal(editResponse.status, 200);
        const edited = (await (await read(path)).json()).project;
        assert.equal(edited.revision.sectionContractVersion, 1);
        assert.equal(edited.revision.sections[0].fields.title, "Edited restored section");
        assert.equal(edited.draftVersion, 4);
      }
      assert.deepEqual(pageErrors, []);
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        ),
        false,
      );
      console.log(
        "PASS Direct V8 dashboard More → history → compare → cancel no write → restore exact " +
          (structured ? "structured " : "document ") +
          "revision at " +
          width +
          "px",
      );
      await context.close();
      return;
    }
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
    await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
    await page.waitForFunction(
      (expected) => globalThis.document.getElementById("fixtureDraft").value === expected,
      html("Two"),
    );
    assert.equal(await page.locator("#workspaceProjectList").isVisible(), false);
    if (rolling) {
      const status = page.locator("#workspaceSaveStatus");
      const waitForStatus = (copy) =>
        page.waitForFunction(
          (text) => globalThis.document.getElementById("workspaceSaveStatus").textContent === text,
          copy,
        );
      await waitForStatus("Saved");
      const field = page.locator("#fixtureDraft");
      const working = "Autosaved working draft — Save to keep a version";
      const rollbackPoint = requests.length;
      for (let n = 1; n <= 10; n++) {
        if (n === 5) dropRolling = true;
        const value = html("Rolling copy " + n);
        await field.fill(value);
        await waitForStatus(working);
        const copy = (await (await read(path + "/rolling-draft")).json()).rolling;
        assert.equal(copy.html, value);
        assert.equal(copy.baseRevisionId, second.revisionId);
        assert.equal(copy.draftVersion, 2);
        assert.equal((await (await read(path)).json()).project.revisionId, second.revisionId);
      }
      assert.equal(
        requests
          .slice(rollbackPoint)
          .filter((r) => r.method === "PUT" && r.path.endsWith("/rolling-draft")).length,
        10,
      );
      assert.equal((await (await read(path + "/history")).json()).revisions.length, 2);
      assert.equal(
        await db
          .prepare("SELECT COUNT(*) AS n FROM workspace_rolling_drafts WHERE project_id=?")
          .bind(project.id)
          .first("n"),
        1,
      );
      // Refresh is native, and paints the saved revision first, never the
      // rolling bytes before the user's exact owner-bound recovery choice.
      await page.reload();
      await ready();
      await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      await page.getByRole("button", { name: "Recover working draft", exact: true }).waitFor();
      assert.equal(await field.inputValue(), html("Two"));
      await page.getByRole("button", { name: "Recover working draft", exact: true }).click();
      await waitForStatus(working);
      assert.equal(await field.inputValue(), html("Rolling copy 10"));
      // A freshly added embedded image is explicit-save-only. Safe previous
      // private copy remains unchanged until the user explicitly Saves.
      const last = html('Latest <img src="data:image/png;base64,AAAA" alt="Sample">');
      await field.fill(last);
      await page.waitForTimeout(400);
      assert.equal(
        (await (await read(path + "/rolling-draft")).json()).rolling.html,
        html("Rolling copy 10"),
      );
      assert.equal(await status.textContent(), "Unsaved changes");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await waitForStatus("Saved");
      const saved = (await (await read(path)).json()).project;
      assert.equal(saved.draftVersion, 3);
      assert.equal(saved.revision.html, last);
      assert.deepEqual(await (await read(path + "/rolling-draft")).json(), { rolling: null });
      assert.equal((await (await read(path + "/history")).json()).revisions.length, 3);

      // A second real Chromium tab legitimately replaces the same rolling
      // slot. The first tab cannot overwrite it, recover over dirty local
      // work, or clear it until the user explicitly resolves the newer token.
      await field.fill(html("First tab working copy"));
      await waitForStatus(working);
      const other = await context.newPage();
      await other.goto(origin);
      await other.waitForSelector('body[data-fixture-ready="yes"]');
      await other.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      await other.getByRole("button", { name: "Recover working draft", exact: true }).click();
      await other.waitForFunction(
        (t) => globalThis.document.getElementById("workspaceSaveStatus").textContent === t,
        working,
      );
      await other.locator("#fixtureDraft").fill(html("Second tab newer copy"));
      await other.waitForFunction(
        (t) => globalThis.document.getElementById("workspaceSaveStatus").textContent === t,
        working,
      );
      await field.fill(html("First tab local edits"));
      await waitForStatus("Working draft unconfirmed — check before saving");
      assert.equal(
        (await (await read(path + "/rolling-draft")).json()).rolling.html,
        html("Second tab newer copy"),
      );
      await page.getByRole("button", { name: "Check working draft", exact: true }).click();
      await waitForStatus("A private working draft is available — recover or discard");
      assert.equal(await page.locator("#workspaceRollingRecover").isVisible(), false);
      assert.equal(await field.inputValue(), html("First tab local edits"));
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export working draft", exact: true }).click();
      const exported = await downloadPromise;
      assert.equal(exported.suggestedFilename(), "liveward-working-draft.html");
      assert.equal(await readFile(await exported.path(), "utf8"), html("Second tab newer copy"));
      // Hold the real discard request before the fixture forwards it to D1.
      // A dirty editor must not announce Unsaved changes (the completion label)
      // or enable Save until the known private copy's discard settles.
      let releaseDiscard;
      const discardGate = new Promise((resolve) => (releaseDiscard = resolve));
      const discardPattern = "**/rolling-draft/discard";
      const holdDiscard = async (intercept) => {
        await discardGate;
        await intercept.fallback();
      };
      await page.route(discardPattern, holdDiscard);
      const discardRequested = page.waitForRequest((req) =>
        new URL(req.url()).pathname.endsWith("/rolling-draft/discard"),
      );
      try {
        page.once("dialog", (dialog) => dialog.accept());
        await page.getByRole("button", { name: "Discard working draft", exact: true }).click();
        await discardRequested;
        await waitForStatus("Checking working draft…");
        assert.equal(await page.locator("#workspaceSave").isDisabled(), true);
        assert.equal(
          (await (await read(path + "/rolling-draft")).json()).rolling.html,
          html("Second tab newer copy"),
        );
      } finally {
        releaseDiscard();
      }
      await waitForStatus("Unsaved changes");
      await page.unroute(discardPattern, holdDiscard);
      assert.deepEqual(await (await read(path + "/rolling-draft")).json(), { rolling: null });
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await waitForStatus("Saved");
      assert.equal(
        (await (await read(path)).json()).project.revision.html,
        html("First tab local edits"),
      );
      await other.close();

      // Synthetic older-client write emulates a stale restored base. The
      // existing slot remains exportable but cannot replace the newer head.
      await field.fill(html("Older-base copy"));
      await waitForStatus(working);
      const current = (await (await read(path)).json()).project;
      const olderWriter = createRevisionStore(db);
      const advanced = await olderWriter.apply({
        sessionDigest: digest,
        now: Date.now(),
        projectId: project.id,
        operationId: uid(),
        baseRevisionId: current.revisionId,
        draftVersion: current.draftVersion,
        revision: { id: "draft", documentContractVersion: 1, html: html("Newer immutable head") },
      });
      assert.equal(advanced.status, "ok");
      await page.reload();
      await ready();
      await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      await waitForStatus("Working draft is based on an older saved version — export or discard");
      assert.equal(await field.inputValue(), html("Newer immutable head"));
      assert.equal(await page.locator("#workspaceRollingRecover").isVisible(), false);
      const staleExportPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export working draft", exact: true }).click();
      assert.equal(
        await readFile(await (await staleExportPromise).path(), "utf8"),
        html("Older-base copy"),
      );
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByRole("button", { name: "Discard working draft", exact: true }).click();
      await waitForStatus("Saved");
      assert.deepEqual(await (await read(path + "/rolling-draft")).json(), { rolling: null });

      // All eight immutable slots remain available. At the limit, private
      // working copy remains recoverable; no ninth revision or copy deletion.
      let head = (await (await read(path)).json()).project;
      while (head.draftVersion < 8) {
        const response = await write(path + "/draft", {
          operationId: uid(),
          baseRevisionId: head.revisionId,
          draftVersion: head.draftVersion,
          document: {
            documentContractVersion: 1,
            html: html("Confirmed revision " + (head.draftVersion + 1)),
          },
        });
        assert.equal(response.status, 200);
        head = (await (await read(path)).json()).project;
      }
      await page.reload();
      await ready();
      await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
      await waitForStatus("Saved");
      await field.fill(html("Working copy at full history"));
      await waitForStatus(working);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await waitForStatus("Save limit reached — unsaved changes");
      assert.equal((await (await read(path + "/history")).json()).revisions.length, 8);
      assert.equal(
        (await (await read(path + "/rolling-draft")).json()).rolling.html,
        html("Working copy at full history"),
      );
      assert.equal((await (await read(path)).json()).project.revisionId, head.revisionId);
      assert.deepEqual(pageErrors, []);
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        ),
        false,
      );
      console.log(
        "PASS " +
          width +
          "px native rolling ten edits, one private slot, lost response readback, explicit reload recovery, new image requires Save, exact promotion, two tabs, stale export/discard, eight-version cap retention",
      );
      await context.close();
      return;
    }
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
    await page.getByRole("button", { name: "Edit website: Cafe", exact: true }).click();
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
const nativeStudio = process.argv.includes("--rolling-studio");
const rollingOnly = process.argv.includes("--rolling") || nativeStudio;
if (process.argv.includes("--dashboard-structured-history-only")) {
  for (const width of [1440, 390]) await run(width, false, false, false, true, true);
} else if (process.argv.includes("--dashboard-history-only")) {
  for (const width of [1440, 390]) await run(width, false, false, false, true);
} else if (preflight) await run(1440, true, rollingOnly);
else {
  for (const width of [1440, 390]) await run(width, false, rollingOnly, nativeStudio);
  if (!rollingOnly && !process.argv.includes("--history-only")) {
    for (const width of [1440, 390]) await run(width, false, false, false, true);
    for (const width of [1440, 390]) await run(width, false, false, false, true, true);
    for (const width of [1440, 390]) await run(width, false, true, false);
    for (const width of [1440, 390]) await run(width, false, true, true);
  }
}
