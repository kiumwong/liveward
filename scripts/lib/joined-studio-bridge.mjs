// Local-only bridge for actual public/index.html + exact staged browser modules
// + actual production composition on disposable Workerd/D1. No public
// listener, live OAuth, provider call or production deployment.
import { rehearseReloadDuringCreate } from "./landing-reload-recovery.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, lstat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import https from "node:https";
import { Agent } from "undici";
import worker from "../../src/worker.mjs";
import { prepareNewSavedFavicon, buildConfirmedV1FaviconExport } from "../../public/v1-favicon.mjs";
import { repairDocument } from "../../public/design.js";
import { runSmoke } from "../smoke.mjs";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const publicRoot = fileURLToPath(new URL("../../public", import.meta.url));
const mime = (p) =>
  p.endsWith(".html")
    ? "text/html"
    : p.endsWith(".css")
      ? "text/css"
      : /\.(mjs|js)$/.test(p)
        ? "text/javascript"
        : p.endsWith(".webp")
          ? "image/webp"
          : p.endsWith(".svg")
            ? "image/svg+xml"
            : "application/octet-stream";
export async function runJoinedStudioBridge({
  mf,
  fixtureOrigin,
  account,
  createAccounts,
  db,
  escapedHtml,
  marker,
  accountRef,
  projectId,
  manifestSha256,
  native = false,
  rollingOnly = false,
  metadataOnly = false,
  landingOnly = process.env.LW_LANDING_ONLY === "1" || process.argv.includes("--landing-only"),
  // With --landing-only: the inspiration journey alone, in its own run, because the shared
  // fixture pool has no room for it beside the landing and reload journeys.
  inspirationOnly = process.argv.includes("--inspiration-only"),
  // #69 P0: the section editing journey alone, with section editing on.
  sectionsOnly = process.argv.includes("--sections-only"),
  // With --landing-only: a Gemini model chosen in Create, with Google stubbed.
  geminiOnly = process.argv.includes("--gemini-only"),
}) {
  const temp = await mkdtemp(join(tmpdir(), "lw-joined-studio-bridge-"));
  let server, agent, browser;
  try {
    const safeFiles = new Map();
    async function walk(dir) {
      for (const name of await readdir(dir)) {
        const p = join(dir, name),
          s = await lstat(p);
        if (s.isSymbolicLink()) throw Error("fixture static symlink refused");
        if (s.isDirectory()) await walk(p);
        else if (s.isFile() && /\.(html|css|mjs|js|webp|svg)$/.test(name)) {
          safeFiles.set("/" + relative(publicRoot, p).split(sep).join("/"), p);
        }
      }
    }
    await walk(publicRoot);
    const staticEnv = {
      ASSETS: {
        async fetch(req) {
          const path = new URL(req.url).pathname;
          const p = safeFiles.get(path === "/" ? "/index.html" : path);
          if (!p) return new Response(null, { status: 404 });
          return new Response(await readFile(p), {
            headers: { "Content-Type": mime(path === "/" ? "/index.html" : path) },
          });
        },
      },
    };
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-keyout",
        join(temp, "key.pem"),
        "-out",
        join(temp, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    let listenerOrigin;
    const counts = { generation: 0, workspace: 0, static: 0 };
    server = https.createServer(
      { key: await readFile(join(temp, "key.pem")), cert: await readFile(join(temp, "cert.pem")) },
      async (req, res) => {
        try {
          const input = new URL(req.url, listenerOrigin);
          if (
            input.origin !== listenerOrigin ||
            (!["GET", "POST", "DELETE", "PUT"].includes(req.method) &&
              !(
                metadataOnly &&
                req.method === "PATCH" &&
                /^\/api\/projects\/[a-f0-9-]{36}\/metadata$/.test(input.pathname)
              ))
          ) {
            res.statusCode = 403;
            res.end();
            return;
          }
          const path = input.pathname;
          const chunks = [];
          let length = 0;
          for await (const part of req) {
            length += part.length;
            if (length > 300000) {
              res.statusCode = 413;
              res.end();
              return;
            }
            chunks.push(part);
          }
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (
              typeof v === "string" &&
              ![
                "host",
                "connection",
                "content-length",
                "transfer-encoding",
                "x-fixture-production",
                "x-fixture-default",
                "x-fixture-rollback",
                "x-fixture-rolling",
                "x-fixture-metadata",
              ].includes(k)
            )
              headers.set(k, v);
          }
          if (headers.get("Origin") === listenerOrigin) headers.set("Origin", fixtureOrigin);
          const sameFixture = fixtureOrigin + path + input.search;
          const init = {
            method: req.method,
            headers,
            ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
          };
          let response;
          if (
            path.startsWith("/workspace-runtime/") ||
            path === "/api/studio/config" ||
            path === "/api/studio/section-config" ||
            path === "/api/health" ||
            path.startsWith("/api/projects") ||
            path.startsWith("/api/workspace/") ||
            path === "/api/generate" ||
            path === "/api/references" ||
            path === "/api/references/photo" ||
            path === "/api/publish" ||
            path === "/api/unpublish" ||
            path === "/api/metrics"
          ) {
            headers.set("X-Fixture-Production", "1");
            if (sectionsOnly || geminiOnly) headers.set("X-Fixture-Sections", "on");
            if (geminiOnly) headers.set("X-Fixture-Gemini", "founder");
            if (rollingOnly) headers.set("X-Fixture-Rolling", "on");
            if (metadataOnly) headers.set("X-Fixture-Metadata", "on");
            counts.workspace++;
            if (path === "/api/generate") counts.generation++;
            response = await mf.dispatchFetch(sameFixture, init);
          } else if (path.startsWith("/api/")) {
            // Default export owns auth/current health; no live third-party calls.
            // Only allow passive account/session/health/model reads in this harness.
            if (
              req.method !== "GET" ||
              !/^\/api\/(?:auth\/[^?]*session|health|model-default|studio\/(?:landing|inspiration|photo-inspiration|publishing)-config)$/.test(
                path,
              )
            ) {
              res.statusCode = 404;
              res.end();
              return;
            }
            headers.set("X-Fixture-Default", "1");
            response = await mf.dispatchFetch(sameFixture, init);
          } else {
            if (req.method !== "GET") {
              res.statusCode = 404;
              res.end();
              return;
            }
            counts.static++;
            response = await worker.fetch(new Request(sameFixture, { headers }), staticEnv);
          }
          res.statusCode = response.status;
          for (const [k, v] of response.headers) {
            if (
              ![
                "content-length",
                "transfer-encoding",
                "connection",
                "content-encoding",
                "set-cookie",
              ].includes(k)
            )
              res.setHeader(k, v);
          }
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch {
          res.statusCode = 503;
          res.end("fixture unavailable");
        }
      },
    );
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    listenerOrigin = "https://127.0.0.1:" + server.address().port;
    agent = new Agent({ connect: { rejectUnauthorized: false } });
    const get = (path, headers = {}) =>
      fetch(listenerOrigin + path, { headers, dispatcher: agent });
    const page = await get("/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("Content-Security-Policy"), /script-src 'self'/);
    assert.equal(await page.text(), await readFile(join(publicRoot, "index.html"), "utf8"));
    const cfg = await get("/api/studio/config");
    assert.deepEqual(await cfg.json(), { workspaceMountEnabled: true });
    const manifestRes = await get("/workspace-runtime/manifest.json");
    assert.equal(manifestRes.status, 200);
    const bytes = Buffer.from(await manifestRes.arrayBuffer());
    assert.equal(sha(bytes), manifestSha256);
    const manifest = JSON.parse(bytes);
    for (const [name, expected] of Object.entries(manifest.files)) {
      const response = await get("/workspace-runtime/" + name);
      assert.equal(response.status, 200, name);
      assert.match(response.headers.get("Content-Type"), /javascript/);
      assert.equal(sha(Buffer.from(await response.arrayBuffer())), expected.sha256, name);
    }
    const expectedVersion = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ).version;
    const mockCount = async () =>
      (await mf.dispatchFetch(fixtureOrigin + "/__fixture/mock-calls")).json();
    const beforeSmoke = await mockCount();
    const meteredPaths = new Set([
      "/api/health",
      "/api/studio/config",
      "/workspace-runtime/manifest.json",
      "/api/workspace/account-binding",
    ]);
    const smokeResult = await runSmoke({
      baseUrl: listenerOrigin,
      expectedVersion,
      expectWorkspace: true,
      expectedWorkspaceManifestSha256: manifestSha256,
      readOnly: true,
      fetchImpl: async (url, options) => {
        assert.equal(url.origin, listenerOrigin);
        assert.equal(options.method ?? "GET", "GET");
        const response = await fetch(url, { ...options, dispatcher: agent });
        if (meteredPaths.has(url.pathname)) {
          const meter = JSON.parse(response.headers.get("X-Fixture-D1-Meter"));
          for (const role of ["source", "receipt"])
            assert.deepEqual(
              meter[role],
              { queries: 0, reads: 0, writes: 0, missing: 0 },
              url.pathname,
            );
        }
        return response;
      },
    });
    assert.equal(smokeResult.version, expectedVersion);
    assert.equal(smokeResult.readOnly, true);
    assert.equal(counts.generation, 0);
    assert.equal(await mockCount(), beforeSmoke);
    console.log(
      "PASS actual token-free Workspace read-only smoke against disposable Workerd/D1 and pinned asset manifest",
    );

    const cookie = { Cookie: "__Host-liveward_session=" + account.token };
    const binding = await get("/api/workspace/account-binding", cookie);
    assert.equal(binding.status, 200);
    assert.equal((await binding.json()).accountRef, accountRef);
    const privatePage = await get("/api/projects/" + projectId, {
      ...cookie,
      "X-Liveward-Account-Ref": accountRef,
    });
    assert.equal(privatePage.status, 200);
    const exact = (await privatePage.json()).project?.revision?.html;
    assert.equal(typeof exact, "string");
    assert.match(exact, /Private draft/);
    assert.equal((await get("/api/projects/" + projectId)).status, 401);
    assert.equal(counts.generation, 0);
    console.log(
      "PASS joined Studio bridge Node preflight: actual index/CSP, all 11 manifest-pinned modules, real Workerd/D1 account binding and exact private reopen; no provider request",
    );
    if (!native) return;
    // No sandbox override, browser must be available/permitted on this host.
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_BIN ?? "google-chrome",
    });
    if (metadataOnly) {
      const { runMetadataJourney } = await import("./metadata-journey.mjs");
      for (const width of [1440, 390])
        await runMetadataJourney({
          browser,
          width,
          listenerOrigin,
          get,
          account,
          accountRef,
          projectId,
          counts,
          db,
        });
      return;
    }
    if (rollingOnly) {
      for (const width of [1440, 390]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          ignoreHTTPSErrors: true,
        });
        try {
          await context.route("**/*", (r) =>
            new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
          );
          await context.addCookies([
            {
              name: "__Host-liveward_session",
              value: account.token,
              domain: "127.0.0.1",
              path: "/",
              secure: true,
              httpOnly: true,
              sameSite: "Strict",
            },
          ]);
          const p = await context.newPage();
          const errors = [];
          p.on("pageerror", (err) => errors.push(err.message));
          let puts = 0;
          p.on("request", (r) => {
            if (r.method() === "PUT" && new URL(r.url()).pathname.endsWith("/rolling-draft"))
              puts++;
          });
          const headers = { ...cookie, "X-Liveward-Account-Ref": accountRef };
          const path = "/api/projects/" + projectId;
          const prior = (await (await get(path, headers)).json()).project;
          const before = await mockCount();
          const open = async () => {
            await p.waitForFunction(
              () =>
                globalThis.document.documentElement.dataset.workspaceMount === "on" &&
                globalThis.document.getElementById("projectsButton")?.disabled === false &&
                !globalThis.document.documentElement.dataset.studioFirstPaint,
              {},
              { timeout: 20000 },
            );
            const button = p
              .locator("#workspaceProjectList button[data-project-id='" + projectId + "']")
              .first();
            if (!(await button.isVisible())) await p.locator("#projectsButton").click();
            await button.waitFor({ state: "visible", timeout: 15000 });
            await button.click();
          };
          const responseTrace = [];
          p.on("response", (r) => {
            const u = new URL(r.url());
            if (u.pathname.startsWith("/api/"))
              responseTrace.push([
                r.request().method(),
                u.pathname.replace(/[0-9a-f-]{36}/g, "id"),
                r.status(),
              ]);
          });
          const status = async (text) => {
            try {
              await p.waitForFunction(
                (t) =>
                  globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
                  t,
                text,
                { timeout: 25000 },
              );
            } catch (error) {
              console.error(
                "Rolling native status",
                text,
                await p.evaluate(() => ({
                  status: globalThis.document.getElementById("workspaceSaveStatus")?.textContent,
                  notes: [...globalThis.document.querySelectorAll("[id*='Note'],[role='alert']")]
                    .filter((el) => !el.hidden && el.getClientRects().length)
                    .map((el) => el.textContent)
                    .filter(Boolean)
                    .slice(0, 8),
                  saveDisabled: globalThis.document.getElementById("workspaceSave")?.disabled,
                })),
                responseTrace.slice(-18),
              );
              throw error;
            }
          };
          await p.goto(listenerOrigin);
          await open();
          await status("Saved");
          const edited = prior.revision.html.replace(
            "</body>",
            "<!-- rolling native " + width + " -->\n</body>",
          );
          await p.locator("#showCode").click();
          await p.locator("#code").fill(edited);
          await p.waitForTimeout(400);
          assert.equal(puts, 0, "uncommitted code did not autosave");
          await p.locator("#showPreview").click();
          await status("Autosaved working draft — Save to keep a version");
          assert.equal(puts, 1, "one actual automatic write");
          const working = (await (await get(path + "/rolling-draft", headers)).json()).rolling;
          assert.equal(working.html, edited);
          assert.equal(
            (await (await get(path, headers)).json()).project.revisionId,
            prior.revisionId,
          );
          await p.reload();
          await open();
          await p.getByRole("button", { name: "Recover working draft", exact: true }).click();
          await status("Autosaved working draft — Save to keep a version");
          await p.locator("#workspaceSave").click();
          await status("Saved");
          const saved = (await (await get(path, headers)).json()).project;
          assert.equal(saved.revision.html, edited);
          assert.equal(saved.draftVersion, prior.draftVersion + 1);
          assert.deepEqual(await (await get(path + "/rolling-draft", headers)).json(), {
            rolling: null,
          });
          assert.equal(await mockCount(), before);
          assert.equal(
            await p.evaluate(
              () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
            ),
            false,
          );
          assert.deepEqual(errors, []);
          console.log(
            "PASS " +
              width +
              "px actual production-mode Studio rolling write, reload/recover and explicit Save promotion, exact real D1",
          );
        } finally {
          await context.close();
        }
      }
      return;
    }
    // #310: check the real joined first paint before the person clicks Create.
    // The local fixture founder binding is scoped to this synthetic account.
    if (landingOnly && !inspirationOnly && !geminiOnly) {
      for (const width of [1440, 390]) {
        for (const founder of [false, true]) {
          const usageContext = await browser.newContext({
            viewport: { width, height: 900 },
            ignoreHTTPSErrors: true,
            extraHTTPHeaders: founder ? { "X-Fixture-Founder-Account": account.accountId } : {},
          });
          try {
            await usageContext.route("**/*", (r) =>
              new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
            );
            await usageContext.addCookies([
              {
                name: "__Host-liveward_session",
                value: account.token,
                domain: "127.0.0.1",
                path: "/",
                secure: true,
                httpOnly: true,
                sameSite: "Strict",
              },
            ]);
            const usagePage = await usageContext.newPage();
            const before = counts.generation;
            const assertUsage = async (stage) => {
              const banner = usagePage.locator("#joinQuota .lw-quota");
              const message = banner.locator("p").first();
              const expected = founder
                ? /Founder access:.*shared attempts? left/
                : /generations? left · .*refinements? left/;
              await usagePage.waitForFunction(
                (isFounder) => {
                  const text =
                    globalThis.document.querySelector("#joinQuota .lw-quota > p:first-of-type")
                      ?.textContent ?? "";
                  return isFounder
                    ? /Founder access:.*shared attempts? left/.test(text)
                    : /generations? left · .*refinements? left/.test(text);
                },
                founder,
                { timeout: 15000 },
              );
              assert.match(await message.textContent(), expected, stage);
              assert.equal(await banner.isVisible(), true, stage);
              const r = await banner.boundingBox();
              assert.ok(r && r.y >= 0 && r.y + r.height <= 900, stage + ": allowance in viewport");
              assert.match(
                await banner.locator(".lw-quota-reset").textContent(),
                /Resets .*midnight UTC/,
              );
              assert.equal(await usagePage.locator("#workspaceQuotaNote").isVisible(), false);
              assert.equal(await usagePage.locator("#joinQuota").count(), 1);
              assert.equal(
                await banner.locator(".lw-quota-label").textContent(),
                "Remaining today",
              );
              const visual = await usagePage.evaluate(() => {
                const d = globalThis.document;
                const panel = d.querySelector("#joinQuota .lw-quota");
                const composer = d.querySelector(".lw-landing-card").getBoundingClientRect();
                const hero = d.querySelector(".lw-landing-hero").getBoundingClientRect();
                const rect = panel.getBoundingClientRect();
                const css = globalThis.getComputedStyle(panel);
                return {
                  background: css.backgroundColor,
                  radius: css.borderRadius,
                  marginBottom: css.marginBottom,
                  resetFont: globalThis.getComputedStyle(panel.querySelector(".lw-quota-reset"))
                    .fontSize,
                  beforeComposer: rect.bottom <= composer.top,
                  afterHero: hero.bottom <= rect.top,
                  sameRail:
                    Math.abs(rect.left - composer.left) < 2 &&
                    Math.abs(rect.width - composer.width) < 2,
                };
              });
              assert.equal(visual.background, "rgb(233, 240, 231)", stage + ": approved green");
              assert.equal(visual.radius, "13px");
              assert.equal(visual.marginBottom, "16px");
              assert.equal(visual.resetFont, "11px", stage + ": approved secondary reset type");
              if (stage === "initial Create") {
                assert.equal(
                  visual.beforeComposer && visual.afterHero && visual.sameRail,
                  true,
                  "V8 usage belongs between hero and composer on same rail",
                );
              }
              if (stage === "Editor") {
                assert.equal(await usagePage.locator("#editor #workspaceMount").count(), 1);
                for (const id of [
                  "workspaceMountTitle",
                  "workspaceCreateBox",
                  "workspaceCreate",
                  "workspaceProjectList",
                  "workspaceCheckSave",
                  "workspacePublishNote",
                ]) {
                  assert.equal(
                    await usagePage.locator("#" + id).isVisible(),
                    false,
                    id + " must not duplicate dashboard/normal Save controls in Editor",
                  );
                }
                assert.equal(
                  await usagePage.locator("#editor .editor-head #workspaceHistory").isVisible(),
                  true,
                );
                assert.equal(await usagePage.locator("#editorTabs").isVisible(), true);
                assert.equal(
                  await usagePage.locator("#workspaceSaveStatus").textContent(),
                  "Saved",
                );
              }
              const shots = process.env.LW_V8_LAYOUT_SHOTS;
              if (shots && founder && (stage === "initial Create" || stage === "Editor")) {
                await usagePage.screenshot({
                  path: join(
                    shots,
                    "v8-" + (stage === "Editor" ? "editor" : "create") + "-" + width + ".png",
                  ),
                });
              }
            };
            await usagePage.goto(listenerOrigin + "/");
            await usagePage
              .locator("#lw-landing-root")
              .waitFor({ state: "visible", timeout: 15000 });
            await usagePage
              .locator("#lw-landing-my-websites")
              .waitFor({ state: "visible", timeout: 15000 });
            await assertUsage("initial Create");
            await usagePage.locator("#lw-landing-brief").fill("Synthetic bakery landing page");
            await usagePage.locator("#lw-landing-create").click();
            await usagePage
              .locator("#lw-landing-consent-dialog")
              .waitFor({ state: "visible", timeout: 15000 });
            await usagePage.waitForFunction(
              (isFounder) => {
                const text =
                  globalThis.document.querySelector("#lw-landing-consent-quota")?.textContent ?? "";
                return isFounder
                  ? /Founder access:.*shared attempts? left/.test(text)
                  : /generations? left · .*refinements? left/.test(text);
              },
              founder,
              { timeout: 15000 },
            );
            assert.match(
              await usagePage.locator("#lw-landing-consent-quota").textContent(),
              founder
                ? /Founder access:.*shared attempts? left/
                : /generations? left · .*refinements? left/,
            );
            await usagePage.locator("#lw-landing-consent-cancel").click();
            await usagePage.locator("#lw-landing-my-websites").click();
            const project = usagePage
              .locator("#workspaceProjectList button[data-project-id='" + projectId + "']")
              .first();
            await project.waitFor({ state: "visible", timeout: 15000 });
            await assertUsage("My websites");
            await project.click();
            await usagePage.locator("#editorHeading").waitFor({ state: "visible", timeout: 15000 });
            await assertUsage("Editor");
            await usagePage.locator("#workspaceHistory").click();
            await usagePage.waitForFunction(
              () => globalThis.document.getElementById("workspaceHistoryList")?.children.length > 0,
              {},
              { timeout: 15000 },
            );
            assert.equal(counts.generation, before, "usage display must not dispatch generation");
            console.log(
              "PASS native #310 first-paint compact allowance, consent, dashboard and editor " +
                width +
                "px " +
                (founder ? "founder" : "normal"),
            );
          } finally {
            await usageContext.close();
          }
        }
      }
    }
    for (const width of [1440, 390]) {
      if (geminiOnly) {
        const { runGeminiJourney } = await import("./gemini-journey.mjs");
        await runGeminiJourney({
          browser,
          width,
          listenerOrigin,
          mf,
          fixtureOrigin,
          db,
          counts,
          founder: createAccounts[width === 1440 ? "desktop" : "mobile"].ok,
          customer: createAccounts[width === 1440 ? "desktop" : "mobile"].fail,
        });
        continue;
      }
      if (sectionsOnly) {
        const { runSectionJourney } = await import("./section-journey.mjs");
        await runSectionJourney({
          browser,
          width,
          listenerOrigin,
          get,
          counts,
          account: createAccounts[width === 1440 ? "desktop" : "mobile"].ok,
        });
        continue;
      }
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        ignoreHTTPSErrors: true,
      });
      try {
        await context.route("**/*", (r) =>
          new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
        );
        await context.addCookies([
          {
            name: "__Host-liveward_session",
            value: account.token,
            domain: "127.0.0.1",
            path: "/",
            secure: true,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        const p = await context.newPage(),
          errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        // #278: hold the real server landing flag to prove the legacy UI
        // never flashes, even after the rest of the module graph loads.
        let gateRequests = 0;
        const startupGenerations = counts.generation;
        let releaseGate;
        await p.route("**/api/studio/landing-config", async (route) => {
          gateRequests++;
          await new Promise((resolve) => (releaseGate = resolve));
          return route.continue();
        });
        await p.goto(listenerOrigin + "/");
        await p.waitForFunction(
          () => globalThis.document.documentElement.dataset.studioFirstPaint === "pending",
        );
        for (let i = 0; i < 100 && !releaseGate; i++) await p.waitForTimeout(20);
        assert.ok(releaseGate, "first paint: server flag request is held");
        assert.equal(gateRequests, 1);
        assert.equal(await p.locator("#studioStartup").isVisible(), true);
        assert.equal(await p.locator("#landing").isVisible(), false);
        assert.equal(await p.locator("#lw-landing-root").isVisible(), false);
        assert.equal(await p.locator("#homeButton").isVisible(), false);
        await p.locator("#studioStartupReload").focus();
        await p.keyboard.press("Tab");
        assert.notEqual(
          await p.evaluate(() => globalThis.document.activeElement?.id),
          "homeButton",
        );
        releaseGate();
        await p.waitForFunction(
          () => !globalThis.document.documentElement.dataset.studioFirstPaint,
        );
        assert.equal(await p.locator("#studioStartup").isVisible(), false);
        assert.equal(gateRequests, 1);
        assert.equal(await p.locator("#landing").isVisible(), !landingOnly);
        assert.equal(await p.locator("#lw-landing-root").isVisible(), landingOnly);
        await p.unroute("**/api/studio/landing-config");
        // A temporary server failure or a bounded timeout must not show the old
        // home as if the current design had deliberately been disabled. Exercise
        // all outcomes on the actual module/CSP graph, at both widths.
        for (const failure of [500, 503, "timeout"]) {
          let releaseLate = () => {};
          if (failure === "timeout") {
            const held = new Promise((resolve) => (releaseLate = resolve));
            await p.route("**/api/studio/landing-config", async (route) => {
              await held;
              // A late canonical answer must not revive the expired gate.
              return route.continue().catch(() => {});
            });
          } else {
            await p.route("**/api/studio/landing-config", (route) =>
              route.fulfill({ status: failure, body: "{}" }),
            );
          }
          try {
            await p.reload();
            await p.waitForFunction(
              () => globalThis.document.documentElement.dataset.studioFirstPaint === "unavailable",
              {},
              { timeout: 15000 },
            );
            assert.match(await p.locator("#studioStartupStatus").textContent(), /couldn't load/);
            assert.equal(await p.locator("#studioStartup").isVisible(), true, String(failure));
            for (const id of ["landing", "lw-landing-root", "homeButton", "generate"]) {
              assert.equal(await p.locator("#" + id).isVisible(), false, String(failure));
            }
            assert.equal(await p.locator("#studioStartupReload").isVisible(), true);
            releaseLate();
            if (failure === "timeout") {
              await p.waitForTimeout(250);
              assert.equal(
                await p.evaluate(
                  () => globalThis.document.documentElement.dataset.studioFirstPaint,
                ),
                "unavailable",
                "a late answer does not reopen the gate",
              );
            }
            assert.equal(counts.generation, startupGenerations);
          } finally {
            releaseLate();
          }
          await p.unroute("**/api/studio/landing-config");
          await p.locator("#studioStartupReload").click();
          await p.waitForFunction(
            () => !globalThis.document.documentElement.dataset.studioFirstPaint,
          );
          assert.equal(await p.locator("#landing").isVisible(), !landingOnly);
          assert.equal(await p.locator("#lw-landing-root").isVisible(), landingOnly);
        }
        await p.waitForFunction(
          () => globalThis.document.documentElement.dataset.workspaceMount === "on",
          {},
          { timeout: 15000 },
        );
        // The actual landing route: consent -> Create -> editor -> edit -> Save -> exact reopen.
        // Runs only with --landing-only (the activation flag is on only there), at both widths and
        // before anything else spends the shared fixture pool. The mock reply is held
        // (LW_LANDING_HOLD_MS, default 6 s; the review run uses 140 s) with ordinary focus events
        // meanwhile, and the page it returns carries JSON escapes, like a real generated page.
        if (landingOnly && !inspirationOnly) {
          const hold = Number(process.env.LW_LANDING_HOLD_MS ?? 6000);
          const generate = true;
          const landingAccount = createAccounts.landing[width === 1440 ? "desktop" : "mobile"];
          const lctx = await browser.newContext({
            viewport: { width, height: 900 },
            ignoreHTTPSErrors: true,
          });
          try {
            await lctx.route("**/*", (r) =>
              new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
            );
            await lctx.addCookies([
              {
                name: "__Host-liveward_session",
                value: landingAccount.token,
                domain: "127.0.0.1",
                path: "/",
                secure: true,
                httpOnly: true,
                sameSite: "Strict",
              },
            ]);
            const lck = { Cookie: "__Host-liveward_session=" + landingAccount.token };
            const lref = (await (await get("/api/workspace/account-binding", lck)).json())
              .accountRef;
            const lp = await lctx.newPage();
            const lerrors = [];
            lp.on("pageerror", (e) => lerrors.push(e.message));
            await lp.route("**/api/generate", async (route) => {
              await new Promise((resolve) => setTimeout(resolve, hold));
              return route.continue();
            });
            const generationsBefore = counts.generation;
            // Early presses on the landing's own Create and Continue. Account-check replies are
            // held by the test, so the order never depends on machine speed.
            const held = [];
            let holding = true;
            let failing = false;
            await lp.route("**/api/workspace/account-binding", async (route) => {
              if (failing) return route.fulfill({ status: 503, body: "{}" });
              if (holding) await new Promise((resolve) => held.push(resolve));
              return route.continue().catch(() => {});
            });
            const heldCheck = async () => {
              for (let n = 0; n < 100 && held.length === 0; n++) await lp.waitForTimeout(100);
              assert.ok(held.length > 0, "landing: an account check is held");
            };
            const release = () => {
              holding = false;
              for (const go of held.splice(0)) go();
            };
            // What a real tab switch or Back does: the session is fenced, then checked again.
            const returnToPage = async () => {
              holding = true;
              await lp.evaluate(() => {
                globalThis.dispatchEvent(new globalThis.Event("pagehide"));
                globalThis.dispatchEvent(new globalThis.Event("pageshow"));
              });
              await heldCheck();
            };
            // The sign-in return link to My websites (#248) waits for the same answer.
            const back = await lctx.newPage();
            const backHeld = [];
            await back.route("**/api/workspace/account-binding", async (route) => {
              if (backHeld.length < 2) await new Promise((resolve) => backHeld.push(resolve));
              return route.continue().catch(() => {});
            });
            const backCheck = async (count) => {
              for (let n = 0; n < 100 && backHeld.length < count; n++)
                await back.waitForTimeout(100);
              assert.equal(backHeld.length, count, "landing: return check is held");
            };
            await back.goto(listenerOrigin + "/#my-websites");
            await backCheck(1);
            await back.evaluate(() => {
              globalThis.dispatchEvent(new globalThis.Event("pagehide"));
              globalThis.dispatchEvent(new globalThis.Event("pageshow"));
            });
            backHeld[0]();
            await backCheck(2);
            await back.locator("#lw-landing-brief").waitFor({ state: "visible", timeout: 20000 });
            assert.doesNotMatch(
              await back.locator("#lw-landing-minor-note").textContent(),
              /Sign in to open My websites/,
              "landing: an unanswered check is not signed out",
            );
            backHeld[1]();
            await back
              .locator("#workspaceMountTitle")
              .waitFor({ state: "visible", timeout: 15000 });
            await back.close();
            const createStatus = async () =>
              (await lp.locator("#lw-landing-create-status").textContent())?.trim();
            const consentOpen = () =>
              lp.evaluate(
                () => globalThis.document.getElementById("lw-landing-consent-dialog").open,
              );
            const pressTwice = (id) =>
              lp.evaluate((buttonId) => {
                const b = globalThis.document.getElementById(buttonId);
                b.click();
                b.click();
              }, id);
            await lp.goto(listenerOrigin + "/");
            // The first check is still open when a second one is queued behind it, so the landing
            // mounts while the account is unanswered.
            await heldCheck();
            await lp.evaluate(() => {
              globalThis.dispatchEvent(new globalThis.Event("pagehide"));
              globalThis.dispatchEvent(new globalThis.Event("pageshow"));
            });
            held.shift()();
            await heldCheck();
            await lp.waitForFunction(
              () => !!globalThis.document.getElementById("lw-landing-brief")?.offsetParent,
              {},
              { timeout: 20000 },
            );
            await lp.fill("#lw-landing-brief", "A bakery called Rise & Crumb " + marker);
            // Choose the cheaper fixture model so the shared
            // daily pool still has room for the Studio cases that follow (the default model
            // reserves about 1,100 units a call here, this one about 310).
            await lp.evaluate(() => {
              const model = globalThis.document.getElementById("lw-landing-model");
              model.value = "gemma";
              model.dispatchEvent(new globalThis.Event("change", { bubbles: true }));
            });
            await lp.waitForFunction(
              () => !globalThis.document.getElementById("lw-landing-create").disabled,
              {},
              { timeout: 10000 },
            );
            const typed = await lp.inputValue("#lw-landing-brief");
            await pressTwice("lw-landing-create");
            await lp.waitForTimeout(600);
            assert.equal(await createStatus(), "Checking your account…", "landing: Create waits");
            assert.equal(await consentOpen(), false, "landing: no consent before the answer");
            assert.equal(
              await lp.evaluate(
                () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
              ),
              false,
              "landing checking: no horizontal overflow at " + width,
            );
            release();
            await lp.waitForSelector("#lw-landing-consent-check", {
              state: "visible",
              timeout: 10000,
            });
            assert.equal(await lp.locator("#lw-landing-my-websites").isVisible(), true);
            await lp.click("#lw-landing-consent-cancel");
            // Account settings: actual mounted V8 profile entry, not the hidden legacy button.
            await lp.click("#lw-landing-profile");
            await lp.locator("#lw-account-menu").waitFor({ state: "visible" });
            assert.equal(
              await lp.evaluate(() => globalThis.document.activeElement.id),
              "lw-account-websites",
            );
            await lp.click("#lw-account-signout");
            await lp.locator("#accountSignOutDialog").waitFor({ state: "visible" });
            assert.equal(
              await lp.evaluate(() => globalThis.document.activeElement.id),
              "accountSignOutCancel",
            );
            await lp.click("#accountSignOutCancel");
            assert.equal(await lp.locator("#accountSignOutDialog").isVisible(), false);
            assert.equal(await lp.inputValue("#lw-landing-brief"), typed);
            await lp.click("#profileClose");
            await lp.click("#lw-landing-profile");
            await lp.click("#lw-account-settings");
            await lp.locator("#profileHeading").waitFor({ state: "visible" });
            assert.equal(await lp.locator("#profileHeading").textContent(), "Account settings");
            assert.equal(
              await lp.locator("#lw-landing-profile").getAttribute("aria-expanded"),
              "true",
            );
            assert.equal(
              await lp.evaluate(() => globalThis.document.activeElement.id),
              "profileHeading",
            );
            assert.equal(
              await lp.evaluate(
                () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
              ),
              false,
            );
            assert.ok((await lp.locator("#profileClose").boundingBox()).height >= 44);
            await lp.click("#profileClose");
            assert.equal(await lp.locator("#profilePanel").isVisible(), false);
            assert.equal(
              await lp.locator("#lw-landing-profile").getAttribute("aria-expanded"),
              "false",
            );
            assert.equal(
              await lp.evaluate(() => globalThis.document.activeElement.id),
              "lw-landing-profile",
            );
            await lp.click("#lw-landing-profile");
            await lp.click("#lw-account-settings");
            await lp.keyboard.press("Escape");
            assert.equal(await lp.locator("#profilePanel").isVisible(), false);
            assert.equal(
              await lp.evaluate(() => globalThis.document.activeElement.id),
              "lw-landing-profile",
            );
            assert.equal(await lp.inputValue("#lw-landing-brief"), typed);
            assert.equal(counts.generation, generationsBefore);
            console.log(
              "PASS V8 account settings entry, keyboard focus and unchanged brief at " + width,
            );
            // A check that never answers (desktop) or fails (phone) is reported as such, not as
            // signed out, and pressing Create again checks again.
            await returnToPage();
            if (width === 390) {
              failing = true;
              release();
              await lp.evaluate(() => {
                globalThis.dispatchEvent(new globalThis.Event("pagehide"));
                globalThis.dispatchEvent(new globalThis.Event("pageshow"));
              });
            }
            await lp.click("#lw-landing-create");
            await lp.waitForFunction(
              () =>
                /couldn't check your account yet, so nothing was sent/.test(
                  globalThis.document.getElementById("lw-landing-create-status").textContent,
                ),
              {},
              { timeout: 12000 },
            );
            assert.equal(await consentOpen(), false, "landing: no consent after a failed check");
            failing = false;
            release();
            await lp.click("#lw-landing-create");
            await lp.waitForSelector("#lw-landing-consent-check", {
              state: "visible",
              timeout: 10000,
            });
            await lp.click("#lw-landing-consent-cancel");
            // Another account answers: nothing is sent, before consent or after it.
            const sessionCookie = (token) => ({
              name: "__Host-liveward_session",
              value: token,
              domain: "127.0.0.1",
              path: "/",
              secure: true,
              httpOnly: true,
              sameSite: "Strict",
            });
            const other = createAccounts[width === 1440 ? "desktop" : "mobile"].fail;
            const openConsent = async () => {
              await lp.click("#lw-landing-create");
              await lp.waitForSelector("#lw-landing-consent-check", {
                state: "visible",
                timeout: 10000,
              });
              await lp.waitForFunction(
                () =>
                  !/Checking your remaining/i.test(
                    globalThis.document.getElementById("lw-landing-consent-quota").textContent,
                  ),
                {},
                { timeout: 10000 },
              );
            };
            const changed = async () => {
              await lctx.addCookies([sessionCookie(other.token)]);
              release();
              await lp.waitForFunction(
                () =>
                  /Your account changed, so nothing was created/.test(
                    globalThis.document.getElementById("lw-landing-create-status").textContent,
                  ),
                {},
                { timeout: 10000 },
              );
              assert.equal(await consentOpen(), false);
              assert.equal(counts.generation, generationsBefore, "landing: nothing sent");
              await lctx.addCookies([sessionCookie(landingAccount.token)]);
              await returnToPage();
              release();
              await lp.waitForTimeout(1500);
            };
            await lp.waitForTimeout(1500);
            await returnToPage();
            await lp.click("#lw-landing-create");
            await changed();
            await openConsent();
            await lp.check("#lw-landing-consent-check");
            await returnToPage();
            await lp.click("#lw-landing-consent-continue");
            await changed();
            assert.equal(await lp.inputValue("#lw-landing-brief"), typed, "landing: idea kept");
            // Consent covers the idea as it was: editing it while Continue waits sends nothing.
            await openConsent();
            await lp.check("#lw-landing-consent-check");
            await returnToPage();
            await lp.click("#lw-landing-consent-continue");
            await lp.fill("#lw-landing-brief", typed + " with a garden");
            release();
            await lp.waitForFunction(
              () =>
                /Your idea changed before it was sent, so nothing was created/.test(
                  globalThis.document.getElementById("lw-landing-create-status").textContent,
                ),
              {},
              { timeout: 10000 },
            );
            assert.equal(await consentOpen(), false);
            assert.equal(counts.generation, generationsBefore, "landing: edited idea not sent");
            assert.equal(
              await lp.inputValue("#lw-landing-brief"),
              typed + " with a garden",
              "landing: the edit is kept",
            );
            await lp.fill("#lw-landing-brief", typed);
            console.log(
              "PASS native landing early Create at " +
                width +
                "px: waits for the account check, truthful when the check fails and retryable, account change or edited idea sends nothing, idea kept",
            );
            await lp.click("#lw-landing-create");
            await lp.waitForSelector("#lw-landing-consent-check", {
              state: "visible",
              timeout: 10000,
            });
            // The allowance shown at consent must be the known one, never a guess.
            await lp.waitForFunction(
              () =>
                !/Checking your remaining/i.test(
                  globalThis.document.getElementById("lw-landing-consent-quota")?.textContent ?? "",
                ),
              {},
              { timeout: 10000 },
            );
            const consentQuota =
              (await lp.locator("#lw-landing-consent-quota").textContent())?.trim() ?? "";
            assert.match(
              consentQuota,
              /^(?:[0-2] generations? left|No generations left) · (?:[0-3] refinements? left|No refinements left)/,
              "landing consent shows the known allowance at " + width,
            );
            // #230 Dot 8192370228: exact local reset must render on
            // the actual consent surface, not only in the view model.
            assert.match(
              consentQuota,
              /Resets .*\(midnight UTC\)\./,
              "landing consent shows exact local reset at " + width,
            );
            assert.equal(
              await lp.evaluate(
                () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
              ),
              false,
              "landing consent: no horizontal overflow at " + width,
            );
            if (!generate) {
              await lp.click("#lw-landing-consent-cancel").catch(() => lp.keyboard.press("Escape"));
              assert.equal(
                counts.generation,
                generationsBefore,
                "landing consent only: no generation",
              );
              console.log(
                "PASS native landing consent at " +
                  width +
                  "px: known allowance, no overflow, no generation",
              );
            } else {
              await lp.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              await lp.check("#lw-landing-consent-check");
              // Continue pressed twice during a re-check of the same account: one generation.
              await returnToPage();
              await pressTwice("lw-landing-consent-continue");
              await lp.waitForTimeout(600);
              assert.equal(await createStatus(), "Checking your account…");
              assert.equal(counts.generation, generationsBefore, "landing: Continue waits");
              release();
              const progress = lp.locator("#lw-landing-progress");
              await progress.waitFor({ state: "visible", timeout: 10000 });
              assert.equal(await progress.getAttribute("data-status"), "pending");
              const heading = lp.locator("#lw-landing-progress-heading");
              assert.equal(await heading.innerText(), "Creating your website");
              const startedAt = Date.now();
              for (const at of [800, 3000, 30000, 60000, 100000, 130000]) {
                if (at >= hold) break;
                await lp.waitForTimeout(Math.max(0, at - (Date.now() - startedAt)));
                await lp.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              }
              await lp.waitForSelector("#showCode", { state: "visible", timeout: hold + 30000 });
              assert.equal(await progress.isVisible(), false, "progress closes on handoff");
              assert.equal(await progress.getAttribute("data-status"), "completed");
              const landed = await lp.evaluate(() => ({
                id: globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.() ?? null,
                html: globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? "",
              }));
              assert.ok(landed.id, "landing: a website is open");
              assert.equal(
                landed.html,
                escapedHtml,
                "landing: the editor holds the exact generated page",
              );
              assert.equal(
                counts.generation,
                generationsBefore + 1,
                "landing: exactly one generation",
              );
              // A later ordinary focus leaves the unsaved draft alone.
              await lp.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              await lp.waitForTimeout(1200);
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
                escapedHtml,
                "landing: draft survives a later focus",
              );
              // Edit, Save, and reopen the exact saved bytes.
              const edited = escapedHtml.replace("</body>", "<!-- edited in review -->\n</body>");
              await lp.click("#showCode");
              await lp.fill("#code", edited);
              await lp.click("#workspaceSave");
              await lp.waitForFunction(
                () =>
                  globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
                  "Saved",
                {},
                { timeout: 15000 },
              );
              const saved = await get("/api/projects/" + landed.id, {
                ...lck,
                "X-Liveward-Account-Ref": lref,
              });
              assert.equal(saved.status, 200, "landing: saved project reads back");
              const savedProject = (await saved.json()).project;
              const savedEdited = await prepareNewSavedFavicon(edited, {
                siteName: savedProject.title,
              });
              assert.ok(
                savedEdited.includes("liveward-favicon-v1"),
                "landing: new first save has deterministic marker",
              );
              assert.equal(
                savedProject.revision?.html,
                savedEdited,
                "landing: exact marker-prepared edited page saved",
              );
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
                savedEdited,
                "landing: marker-prepared local buffer matches saved bytes",
              );
              // Actual app Export HTML button (real Chromium downloads when this
              // hosted/local native harness is authorized and available).
              const expectedExport = buildConfirmedV1FaviconExport({
                expectedRevisionId: savedProject.revisionId,
                revision: savedProject.revision,
                repair: repairDocument,
              });
              assert.equal(expectedExport.favicon, "embedded");
              await lp.evaluate(() => {
                const d = globalThis.document.querySelector(".editor-overflow");
                if (d && !d.open) d.querySelector("summary")?.click();
              });
              const savedDownload = lp.waitForEvent("download");
              await lp.click("#download");
              const savedFile = await savedDownload;
              assert.equal(
                await readFile(await savedFile.path(), "utf8"),
                expectedExport.html,
                "landing: actual Download gets exact saved-revision PNG and no internal marker",
              );
              await lp.reload();
              await lp.waitForFunction(
                () => globalThis.document.documentElement.dataset.workspaceMount === "on",
                {},
                { timeout: 15000 },
              );
              const reopen = lp
                .locator("#workspaceProjectList button[data-project-id='" + landed.id + "']")
                .first();
              // Exercise the actual customer-facing My websites card rather
              // than launching a hidden editor button directly after reload.
              await lp.locator("#lw-landing-my-websites").click();
              await reopen.waitFor({ state: "visible", timeout: 15000 });
              // The contextual action cluster adds an intermediate parent;
              // Preview remains a sibling under the actual project card.
              const savedCard = reopen.locator("xpath=ancestor::li[1]");
              // Hold the selected document read while a routine same-owner
              // list refresh completes. It must preserve the pending exact
              // Preview action, rather than replacing the card with a fresh
              // button that silently forgets the user's click.
              const previewPath = "/api/projects/" + landed.id;
              const previewPattern = "**" + previewPath;
              let releasePreview;
              const previewHold = new Promise((resolve) => (releasePreview = resolve));
              const holdPreview = async (route) => {
                if (route.request().method() === "GET") await previewHold;
                return route.continue();
              };
              await lp.route(previewPattern, holdPreview);
              const previewButton = savedCard.getByRole("button", {
                name: /^Preview saved website:/,
              });
              await previewButton.waitFor({ state: "visible", timeout: 15000 });
              const previewStarted = lp.waitForRequest(
                (request) =>
                  request.method() === "GET" && new URL(request.url()).pathname === previewPath,
              );
              try {
                await previewButton.click();
                await previewStarted;
                const refreshed = lp.waitForResponse(
                  (response) =>
                    response.request().method() === "GET" &&
                    new URL(response.url()).pathname === "/api/projects",
                );
                await lp.evaluate(() =>
                  globalThis.document.dispatchEvent(
                    new CustomEvent("liveward:stage", { detail: "projects" }),
                  ),
                );
                const listResponse = await refreshed;
                assert.equal(listResponse.status(), 200);
                await listResponse.finished();
                await lp.evaluate(
                  () =>
                    new Promise((resolve) =>
                      globalThis.requestAnimationFrame(() =>
                        globalThis.requestAnimationFrame(resolve),
                      ),
                    ),
                );
                assert.equal(
                  await previewButton.isDisabled(),
                  true,
                  "equivalent refresh retains overdue Preview",
                );
              } finally {
                releasePreview();
              }
              const thumbnail = savedCard.locator("iframe.lw-v8-project-preview");
              await thumbnail.waitFor({ state: "visible", timeout: 15000 });
              await lp.unroute(previewPattern, holdPreview);
              assert.equal(await thumbnail.getAttribute("sandbox"), "");
              assert.equal(await thumbnail.getAttribute("referrerpolicy"), "no-referrer");
              assert.match(await savedCard.textContent(), /Rise & Crumb.*Simplified site preview/s);
              assert.equal(
                await savedCard
                  .frameLocator("iframe.lw-v8-project-preview")
                  .locator("h1")
                  .textContent(),
                "Rise & Crumb — café 🍞",
              );
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.()),
                null,
              );
              await reopen.click();
              await lp.waitForFunction(
                (expected) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected,
                savedEdited,
                { timeout: 15000 },
              );
              // Native regression: ordinary window focus after opening a confirmed saved site.
              // Hold the actual account-binding response; a focus hint must not clear the editor.
              holding = true;
              await lp.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              await heldCheck();
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.()),
                landed.id,
                "saved project survives ordinary visible focus",
              );
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
                savedEdited,
                "same saved HTML after ordinary focus",
              );
              assert.equal(
                await lp.locator("#editor").isVisible(),
                true,
                "editor stays visible instead of Create",
              );
              const focusRead = lp.waitForResponse(
                (response) => new URL(response.url()).pathname === "/api/workspace/account-binding",
              );
              release();
              await (await focusRead).finished();
              await lp.waitForTimeout(150);
              assert.equal(
                await lp.locator("#editor").isVisible(),
                true,
                "verified same-account focus keeps Editor",
              );
              // A real hidden lifecycle fence must hide private content immediately, then reopen only
              // the matching confirmed revision after a fresh verified return read.
              holding = true;
              await lp.evaluate(() => {
                Object.defineProperty(globalThis.document, "visibilityState", {
                  configurable: true,
                  value: "hidden",
                });
                globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
              });
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.()),
                null,
                "hidden event fences private editor immediately",
              );
              await lp.evaluate(() => {
                Object.defineProperty(globalThis.document, "visibilityState", {
                  configurable: true,
                  value: "visible",
                });
                globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
              });
              await heldCheck();
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.()),
                null,
                "pending hidden return never shows private editor",
              );
              release();
              await lp.waitForFunction(
                (expected) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected,
                savedEdited,
                { timeout: 15000 },
              );
              assert.equal(
                await lp.locator("#editor").isVisible(),
                true,
                "verified hidden return restores Editor",
              );
              await lp.evaluate(() => {
                delete globalThis.document.visibilityState;
              });
              console.log(
                "PASS native saved editor ordinary focus and hidden-return identity fence, exact reopen at " +
                  width,
              );
              // Save includes embedded images, and says Saved only after the exact receipt.
              const withImage = savedEdited.replace(
                "</body>",
                '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">\n</body>',
              );
              await lp.click("#showCode");
              await lp.fill("#code", withImage);
              await lp.evaluate(() => {
                const d = globalThis.document.querySelector(".editor-overflow");
                if (d && !d.open) d.querySelector("summary")?.click();
              });
              const dirtyDownload = lp.waitForEvent("download");
              await lp.click("#download");
              const dirtyFile = await dirtyDownload;
              const dirtyBytes = await readFile(await dirtyFile.path(), "utf8");
              assert.ok(
                !dirtyBytes.includes("liveward-favicon-v1") &&
                  !dirtyBytes.includes('data-liveward-favicon="v1"'),
              );
              // The same verified page must also survive a hidden return with a real unsaved edit.
              holding = true;
              await lp.evaluate(() => {
                Object.defineProperty(globalThis.document, "visibilityState", {
                  configurable: true,
                  value: "hidden",
                });
                globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
              });
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
                "",
                "dirty private document is hidden synchronously",
              );
              await lp.evaluate(() => {
                Object.defineProperty(globalThis.document, "visibilityState", {
                  configurable: true,
                  value: "visible",
                });
                globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
              });
              await heldCheck();
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.()),
                null,
                "dirty return must wait on current binding",
              );
              release();
              await lp.waitForFunction(
                (expected) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected,
                withImage,
                { timeout: 15000 },
              );
              assert.equal(await lp.locator("#editor").isVisible(), true);
              assert.equal(
                await lp.locator("#workspaceSaveStatus").textContent(),
                "Unsaved changes",
              );
              const stillSaved = await get("/api/projects/" + landed.id, {
                ...lck,
                "X-Liveward-Account-Ref": lref,
              });
              assert.equal(
                (await stillSaved.json()).project?.revision?.html,
                savedEdited,
                "dirty return is not an automatic Save",
              );
              await lp.evaluate(() => {
                delete globalThis.document.visibilityState;
              });
              console.log(
                "PASS native dirty editor hidden-return same account, no automatic Save at " +
                  width,
              );
              await lp.click("#workspaceSave");
              await lp.waitForFunction(
                () =>
                  globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
                  "Saved",
                {},
                { timeout: 15000 },
              );
              const withPicture = await get("/api/projects/" + landed.id, {
                ...lck,
                "X-Liveward-Account-Ref": lref,
              });
              assert.equal(
                (await withPicture.json()).project?.revision?.html,
                withImage,
                "landing: the save is the exact page with its image",
              );
              assert.equal(
                await lp.evaluate(
                  () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
                ),
                false,
                "landing: no horizontal overflow after reopen at " + width,
              );
              // A real different-account result still clears the active editor and its private HTML.
              await lctx.addCookies([sessionCookie(other.token)]);
              await lp.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              await lp.waitForFunction(
                () => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.() === null,
                {},
                { timeout: 15000 },
              );
              assert.equal(
                await lp.locator("#editor").isVisible(),
                false,
                "different account cannot see previous editor",
              );
              assert.equal(
                await lp.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
                "",
                "different account clears old draft bytes",
              );
              console.log(
                "PASS native editor focus after verified identity change clears old draft at " +
                  width,
              );
              console.log(
                "PASS native landing consent → Create → editor → edit → Save → exact reopen at " +
                  width +
                  "px, " +
                  hold +
                  " ms held reply with focus, escaped page applied exactly",
              );
            }
            assert.equal(lerrors.length, 0, lerrors.join("; ").slice(0, 300));
          } finally {
            await lctx.close();
          }
        }
        if (landingOnly && inspirationOnly) {
          await runInspirationJourney({
            browser,
            width,
            listenerOrigin,
            account: createAccounts.inspiration[width === 1440 ? "desktop" : "mobile"],
            counts,
            marker,
            escapedHtml,
            providerInput: async () =>
              (await mf.dispatchFetch(fixtureOrigin + "/__fixture/last-provider-input")).json(),
          });
          continue;
        }
        if (landingOnly) {
          await rehearseReloadDuringCreate({
            browser,
            listenerOrigin,
            width,
            db,
            counts,
            accounts: createAccounts.reload[width === 1440 ? "desktop" : "mobile"],
            prompt: "A bakery called Rise & Crumb " + marker,
            expectedHtml: escapedHtml,
          });
          continue;
        }
        // Create with no website open: one action, one new website, one generation.
        const scenarios = [
          {
            label: "fresh account",
            account: createAccounts[width === 1440 ? "desktop" : "mobile"].ok,
            repeat: true,
          },
          {
            label: "refused creation",
            account: createAccounts[width === 1440 ? "desktop" : "mobile"].fail,
            fail: true,
          },
          ...(width === 1440
            ? [{ label: "existing-project account", account, existing: true, slowCheck: true }]
            : []),
        ];
        for (const sc of scenarios) {
          const sctx = await browser.newContext({
            viewport: { width, height: 900 },
            ignoreHTTPSErrors: true,
          });
          try {
            await sctx.route("**/*", (r) =>
              new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
            );
            await sctx.addCookies([
              {
                name: "__Host-liveward_session",
                value: sc.account.token,
                domain: "127.0.0.1",
                path: "/",
                secure: true,
                httpOnly: true,
                sameSite: "Strict",
              },
            ]);
            const ck = { Cookie: "__Host-liveward_session=" + sc.account.token };
            const ref = (await (await get("/api/workspace/account-binding", ck)).json()).accountRef;
            const list = async () => {
              const res = await get("/api/projects", { ...ck, "X-Liveward-Account-Ref": ref });
              assert.equal(res.status, 200, sc.label + " list");
              const body = await res.json();
              return body.projects ?? body.items ?? [];
            };
            const before = (await list()).length;
            const q = await sctx.newPage();
            const qerrors = [];
            q.on("pageerror", (e) => qerrors.push(e.message));
            let creates = 0;
            await q.route("**/api/projects", async (route) => {
              if (route.request().method() === "POST") {
                creates++;
                if (sc.fail) return route.fulfill({ status: 503, body: "{}" });
              }
              return route.continue();
            });
            // A real generation takes a minute or more. Hold the first desktop reply and re-check
            // the session meanwhile with a plain focus (a tab switch): the finished draft must
            // still land in the open website, because the account did not change.
            const holdReply = !sc.existing && !sc.fail && width === 1440 && sc.repeat === true;
            if (holdReply)
              await q.route("**/api/generate", async (route) => {
                await new Promise((resolve) => setTimeout(resolve, 2500));
                return route.continue();
              });
            // First paint now waits for initial verified workspace readiness. A held
            // initial check cannot expose the stale legacy Create action. After the
            // startup check settles, reproduce the same one-click waiting contract
            // on a real visible-focus revalidation (not a hidden startup control).
            const bindingRoute = "**/api/workspace/account-binding";
            let releaseInitial = () => {};
            let initialStarted = false;
            const generationAtStartup = counts.generation;
            if (sc.slowCheck) {
              const initial = new Promise((resolve) => (releaseInitial = resolve));
              await q.route(bindingRoute, async (route) => {
                initialStarted = true;
                await initial;
                return route.continue();
              });
            }
            await q.goto(listenerOrigin + "/");
            if (sc.slowCheck) {
              for (let n = 0; n < 100 && !initialStarted; n++) await q.waitForTimeout(20);
              assert.ok(initialStarted, sc.label + ": initial account check is held");
              assert.equal(await q.locator("#studioStartup").isVisible(), true);
              assert.equal(await q.locator("#prompt").isVisible(), false);
              assert.equal(await q.locator("#generate").isVisible(), false);
              assert.equal(creates, 0, sc.label + ": nothing sent during startup");
              assert.equal(
                counts.generation,
                generationAtStartup,
                sc.label + ": no generation during startup",
              );
              releaseInitial();
            }
            await q.waitForFunction(
              () =>
                globalThis.document.documentElement.dataset.workspaceMount === "on" &&
                !globalThis.document.documentElement.dataset.studioFirstPaint,
              {},
              { timeout: 15000 },
            );
            let releaseCheck = () => {};
            if (sc.slowCheck) {
              await q.unroute(bindingRoute);
              let checkStarted = false;
              const pressed = new Promise((resolve) => (releaseCheck = resolve));
              await q.route(bindingRoute, async (route) => {
                checkStarted = true;
                await pressed;
                return route.continue();
              });
              await q.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
              for (let n = 0; n < 100 && !checkStarted; n++) await q.waitForTimeout(20);
              assert.ok(checkStarted, sc.label + ": visible account recheck is held");
            }
            await q.fill("#prompt", "A bakery in Austin called Rise & Crumb");
            await q.waitForFunction(() => !globalThis.document.getElementById("generate").disabled);
            const requestsBefore = counts.generation;
            if (sc.repeat) {
              await q.evaluate(() => {
                const b = globalThis.document.getElementById("generate");
                b.click();
                b.click();
                b.click();
              });
            } else await q.click("#generate");
            if (sc.slowCheck) {
              await q.waitForTimeout(1500);
              assert.equal(
                (await q.locator("#status").textContent())?.trim(),
                "Checking your account…",
                sc.label + ": Create waits for the account check",
              );
              assert.equal(creates, 0, sc.label + ": nothing sent before the check answers");
              assert.equal(
                counts.generation,
                requestsBefore,
                sc.label + ": no generation before check",
              );
              releaseCheck();
            }
            if (holdReply) {
              await q.waitForTimeout(800);
              await q.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
            }
            if (sc.fail) {
              await q.waitForFunction(
                () =>
                  /couldn't confirm|wasn't created|Creation not confirmed|Website not created/i.test(
                    globalThis.document.body.innerText,
                  ),
                {},
                { timeout: 15000 },
              );
              const shown = q.locator("#status");
              assert.equal(await shown.isVisible(), true, sc.label + ": message is visible");
              assert.match(
                (await shown.textContent()) ?? "",
                /couldn't confirm|wasn't created/i,
                sc.label + ": visible message says why",
              );
              await q.waitForTimeout(1000);
              assert.equal(counts.generation, requestsBefore, sc.label + ": no generation");
              assert.equal((await list()).length, before, sc.label + ": no website created");
              assert.equal(creates, 1, sc.label + ": no implicit retry");
            } else {
              // The one generation request must arrive first. Page content alone proves nothing
              // (a new website can already hold HTML before any provider reply).
              for (let n = 0; n < 80 && counts.generation === requestsBefore; n++)
                await q.waitForTimeout(250);
              // The shared fixture pool is spent by earlier cases (limit reply) for the
              // existing-account and mobile cases, so only the first desktop case waits for HTML.
              if (!sc.existing && width === 1440)
                await q.waitForFunction(
                  () => globalThis.__LW_JOIN_SEAM__?.getHtml?.()?.length > 0,
                  {},
                  { timeout: 20000 },
                );
              if (holdReply) {
                // The reply has settled and nothing is saved yet. A later ordinary focus must
                // leave the same website open with the same unsaved draft.
                const open = () =>
                  q.evaluate(() => ({
                    id: globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.() ?? null,
                    size: globalThis.__LW_JOIN_SEAM__?.getHtml?.()?.length ?? 0,
                  }));
                const landed = await open();
                assert.ok(landed.id && landed.size > 0, sc.label + ": draft landed");
                await q.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
                await q.waitForTimeout(1500);
                await q.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
                await q.waitForTimeout(1500);
                assert.deepEqual(await open(), landed, sc.label + ": unsaved draft survives focus");
              }
              await q.waitForTimeout(1000);
              assert.equal(counts.generation, requestsBefore + 1, sc.label + ": one generation");
              assert.equal(creates, 1, sc.label + ": one creation");
              const after = await list();
              assert.equal(after.length, before + 1, sc.label + ": exactly one new website");
              const newest = after.find(
                (x) => !(sc.existing && (x.id ?? x.projectId) === projectId),
              );
              assert.ok(newest, sc.label + ": new website present");
              const pid =
                after.map((x) => x.id ?? x.projectId).find((id) => id !== projectId) ??
                newest.id ??
                newest.projectId;
              const stored = await get("/api/projects/" + pid, {
                ...ck,
                "X-Liveward-Account-Ref": ref,
              });
              assert.equal(stored.status, 200, sc.label + ": reopen");
            }
            assert.equal(qerrors.length, 0, qerrors.join("; ").slice(0, 300));
            await q.close();
          } finally {
            await sctx.close();
          }
        }
        counts.generation = 0; // the later no-generation checks cover the saved-site flow
        const projectButton = p
          .locator("#workspaceProjectList button[data-project-id='" + projectId + "']")
          .first();
        // The saved list lives on the standalone dashboard: enter it the way a person does,
        // with the visible "Your websites" control, before choosing the saved website.
        const openSavedSite = async () => {
          if (!(await projectButton.isVisible())) await p.locator("#projectsButton").click();
          await projectButton.waitFor({ state: "visible", timeout: 15000 });
          await projectButton.click();
        };
        await openSavedSite();
        await p.waitForFunction(
          (expected) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected,
          exact,
          { timeout: 15000 },
        );
        assert.equal(errors.length, 0, errors.join("; ").slice(0, 500));
        const snapshot = await p.evaluate(() => ({
          overflow: globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
          quota: globalThis.document.body.innerText,
          visibleToken: !!globalThis.document.querySelector("#token")?.getClientRects().length,
        }));
        assert.equal(snapshot.overflow, false, width);
        assert.equal(snapshot.visibleToken, false, width);
        assert.doesNotMatch(snapshot.quota, /enter the founder pilot token/i);
        assert.equal(counts.generation, 0);
        // Actual same-document Back on the already-open, saved synthetic website.
        // A successful initial open alone is not sufficient evidence of this flow.
        await p.waitForFunction(
          () =>
            globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
            "Saved",
        );
        let writesDuringReturn = 0;
        const countReturnWrites = (request) => {
          const url = new URL(request.url());
          if (
            url.origin === listenerOrigin &&
            url.pathname.startsWith("/api/") &&
            !["GET", "HEAD", "OPTIONS"].includes(request.method())
          )
            writesDuringReturn++;
        };
        p.on("request", countReturnWrites);
        // Accessibility geometry is measured from the mounted editor, not
        // inferred from CSS declarations or from the landing stage.
        assert.equal(
          await p.getByRole("heading", { level: 1 }).filter({ visible: true }).count(),
          1,
        );
        assert.equal(await p.locator("h1#editorHeading").isVisible(), true);
        assert.equal(
          await p
            .locator("#workspaceCreateBrief")
            .evaluate((el) => globalThis.getComputedStyle(el).fontSize),
          "16px",
        );
        const skip = p.locator("#studioSkip");
        await skip.focus();
        const skipRect = await skip.boundingBox();
        assert.ok(skipRect && skipRect.width >= 44 && skipRect.height >= 44, "44px skip target");
        for (const direction of ["back", "forward", "synthetic-pageshow"]) {
          await p.evaluate(() => {
            const d = globalThis.document.querySelector(".editor-overflow");
            if (d && !d.open) d.querySelector("summary")?.click();
          });
          const editorTab = p.locator("#download");
          await editorTab.waitFor({ state: "visible" });
          await editorTab.focus();
          assert.equal(
            await editorTab.evaluate((el) => el.ownerDocument.activeElement === el),
            true,
          );
          await p.evaluate((direction) => {
            const doc = globalThis.document;
            const region = doc.getElementById("joinLiveRegion");
            const quotaMessage = doc.querySelector("#joinQuota .lw-quota > p:first-of-type");
            if (!region || !quotaMessage) throw new Error("Joined status controls missing");
            const observed = { announcements: [], quota: [] };
            // Mutation records retain same-task intermediate text that a read
            // of final textContent alone can miss. Record added and prior text.
            const observe = (element, log) => {
              const record = (text) => {
                const message = String(text ?? "").trim();
                if (message && log.at(-1) !== message) log.push(message);
              };
              const watch = new globalThis.MutationObserver((records) => {
                for (const mutation of records) {
                  if (mutation.type === "characterData") record(mutation.oldValue);
                  else if (mutation.type === "childList") {
                    // Added nodes represent each new render, not the
                    // pre-navigation retained value removed by first paint.
                    record(Array.from(mutation.addedNodes, (node) => node.textContent).join(""));
                  }
                }
                record(element.textContent);
              });
              watch.observe(element, {
                childList: true,
                characterData: true,
                characterDataOldValue: true,
                subtree: true,
              });
              return watch;
            };
            const watches = [
              observe(region, observed.announcements),
              observe(quotaMessage, observed.quota),
            ];
            globalThis.__fixtureReturnUi = { observed, watches };
            if (direction === "back") globalThis.history.pushState(null, "", "#fixture-return");
            globalThis.__fixtureBackObserved = false;
            globalThis.addEventListener(
              "popstate",
              () => {
                globalThis.__fixtureBackObserved = true;
              },
              { once: true },
            );
          }, direction);
          if (direction === "back") await p.goBack();
          else if (direction === "forward") await p.goForward();
          else
            await p.evaluate(() => {
              globalThis.dispatchEvent(new globalThis.Event("pagehide"));
              globalThis.dispatchEvent(new globalThis.Event("pageshow"));
              globalThis.__fixtureBackObserved = true;
            });
          await p.waitForFunction(
            (expected) =>
              globalThis.__fixtureBackObserved === true &&
              globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected &&
              globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
                "Saved",
            exact,
            { timeout: 15000 },
          );
          await p.waitForFunction(
            () => {
              const doc = globalThis.document;
              const quota = doc.querySelector("#joinQuota .lw-quota > p:first-of-type");
              const observed = globalThis.__fixtureReturnUi.observed;
              return (
                doc.activeElement?.id === "download" &&
                /generations? left ·/.test(quota?.textContent ?? "") &&
                observed.announcements.some((message) => /^Saved\. Generations:/i.test(message))
              );
            },
            {},
            { timeout: 15000 },
          );
          const returnUi = await p.evaluate(() => {
            const doc = globalThis.document;
            const { observed, watches } = globalThis.__fixtureReturnUi;
            for (const watch of watches) watch.disconnect();
            delete globalThis.__fixtureReturnUi;
            const live = doc.getElementById("joinLiveRegion");
            const rect = live.getBoundingClientRect();
            const style = globalThis.getComputedStyle(live);
            return {
              ...observed,
              liveVisible:
                rect.width > 1 &&
                rect.height > 1 &&
                style.visibility !== "hidden" &&
                style.display !== "none",
              liveText: live.textContent.trim(),
            };
          });
          assert.equal(
            returnUi.quota[0],
            "Checking your remaining usage…",
            "first return presentation is neutral",
          );
          assert.ok(
            returnUi.quota
              .slice(0, -1)
              .every((message) => message === "Checking your remaining usage…"),
            "no old counts before final return quota",
          );
          assert.equal(
            returnUi.quota.some((message) =>
              /session changed|couldn.t verify|usage unavailable/i.test(message),
            ),
            false,
            "neutral return revalidation, not a false error",
          );
          assert.equal(
            returnUi.liveVisible && /generations?.*(used|left|remaining)/i.test(returnUi.liveText),
            false,
            "one visible quota surface",
          );
          // DOM mutation evidence, not a human screen-reader result.
          assert.equal(
            returnUi.announcements.filter((message) => /^Saved\. Generations:/i.test(message))
              .length,
            1,
            "exactly one complete Saved/usage announcement",
          );
          assert.equal(
            returnUi.announcements.some((message) => /^Generations:/i.test(message)),
            false,
            "no intermediate bare quota announcement",
          );
        }
        // A full document reload is manual reopen, not a BFCache claim.
        // Same account, same saved content, no automatic Save/generation.
        await p.reload();
        await p.waitForFunction(
          () => globalThis.document.documentElement.dataset.workspaceMount === "on",
          {},
          { timeout: 15000 },
        );
        await openSavedSite();
        await p.waitForFunction(
          (expected) =>
            globalThis.__LW_JOIN_SEAM__?.getHtml?.() === expected &&
            globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
              "Saved",
          exact,
          { timeout: 15000 },
        );
        await p.waitForFunction(
          () =>
            /generations? left ·/.test(
              globalThis.document.querySelector("#joinQuota .lw-quota > p:first-of-type")
                ?.textContent ?? "",
            ),
          {},
          { timeout: 15000 },
        );
        assert.equal(
          await p.evaluate(() => {
            const live = globalThis.document.getElementById("joinLiveRegion");
            const rect = live.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1 && /Generations:/.test(live.textContent);
          }),
          false,
          "one visible quota source after full reload/manual reopen",
        );
        assert.equal(
          await p.locator("#workspaceQuotaNote").isVisible(),
          false,
          "legacy quota remains hidden after full reload",
        );

        p.off("request", countReturnWrites);
        assert.equal(writesDuringReturn, 0, "return must not replay any API write");
        assert.equal(counts.generation, 0);
        console.log(
          "PASS native Back/Forward and full reload/manual reopen restore saved synthetic editor without API writes at " +
            width +
            "px",
        );
        console.log(
          "PASS native actual Studio boot " +
            width +
            "px, exact private editor reopen, token hidden, no overflow, no generation",
        );
      } finally {
        await context.close();
      }
      for (const status of [500, 503]) {
        const failureContext = await browser.newContext({
          viewport: { width, height: 900 },
          ignoreHTTPSErrors: true,
        });
        try {
          await failureContext.route("**/*", (r) =>
            new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
          );
          await failureContext.route(listenerOrigin + "/api/studio/config", (r) =>
            r.fulfill({ status, contentType: "application/json", body: "{}" }),
          );
          const page = await failureContext.newPage();
          await page.goto(listenerOrigin + "/");
          await page.waitForFunction(
            () =>
              globalThis.document.documentElement.dataset.workspaceMount === "off" &&
              !globalThis.document.documentElement.dataset.studioFirstPaint,
            {},
            { timeout: 15000 },
          );
          // This suite explicitly returns canonical false for the independent
          // landing gate. Only after that verified result may the intended
          // legacy maintenance surface be visible; workspaceMount=off alone
          // is not proof the first-paint shell has released.
          assert.equal(await page.locator("#studioStartup").isVisible(), false);
          assert.equal(await page.locator("#lw-landing-root").isVisible(), false);
          const banner = page.locator("#workspaceAvailability");
          assert.equal(await banner.isVisible(), true, width + "px / " + status);
          assert.match(await banner.textContent(), /temporarily unavailable/i);
          assert.equal(await page.locator("#generate").isDisabled(), true);
          assert.doesNotMatch(await page.locator("#health").textContent(), /Cloud setup required/);
          assert.equal(counts.generation, 0);
          console.log("PASS native visible maintenance fence " + width + "px / HTTP " + status);
        } finally {
          await failureContext.close();
        }
      }
    }
  } finally {
    if (browser) await browser.close();
    if (agent) await agent.close();
    if (server) await new Promise((r) => server.close(r));
    await rm(temp, { recursive: true, force: true });
  }
}

// Inspiration in signed-in Create (#229) through the real route, page and generation, against
// the fixture's synthetic web: off, permission, three links with one failure, remove, retry,
// exact brief kept, and one generation carrying the checked evidence into the editor.
async function runInspirationJourney({
  browser,
  width,
  listenerOrigin,
  account,
  counts,
  marker,
  escapedHtml,
  providerInput,
}) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    ignoreHTTPSErrors: true,
  });
  try {
    await context.route("**/*", (r) =>
      new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
    );
    const signIn = () =>
      context.addCookies([
        {
          name: "__Host-liveward_session",
          value: account.token,
          domain: "127.0.0.1",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
    await signIn();
    const p = await context.newPage();
    const errors = [];
    const reads = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/references") reads.push(r.postDataJSON().url);
    });
    const shots = process.env.LW_INSPIRATION_SHOTS;
    const shot = async (name) => {
      if (shots) await p.screenshot({ path: join(shots, name + "-" + width + ".png") });
    };
    const toggle = p.locator("#lw-landing-inspiration-toggle");
    const open = async () => {
      await p.goto(listenerOrigin + "/");
      await toggle.waitFor({ state: "visible", timeout: 20000 });
    };
    const chips = p.locator(".lw-landing-inspire-chip");
    const notes = () => chips.locator("small").allTextContents();
    // Stage a website on the Inspiration page. Only Use inspiration adds it to the idea.
    const stage = async (url, trait) => {
      if (await toggle.isVisible()) await toggle.click();
      await p.fill("#lw-landing-ref", url);
      await p.fill("#lw-landing-trait", trait);
      await p.check("#lw-landing-rights");
      await p.click("#lw-landing-analyze");
    };
    const use = () =>
      p.click((width < 700 ? "#lw-inspiration-bar" : "#lw-inspiration") + " [data-apply]");
    const settled = () =>
      p.waitForFunction(
        () =>
          !globalThis.document.querySelector('.lw-landing-inspire-chip[data-state="checking"]') &&
          !globalThis.document.getElementById("lw-landing-create").hasAttribute("aria-busy"),
        {},
        { timeout: 20000 },
      );
    const generated = counts.generation;

    // Switch off: the control says so, is disabled, and nothing is read.
    const off = "**/api/studio/inspiration-config";
    await p.route(off, (r) =>
      r.fulfill({
        contentType: "application/json",
        headers: { "Cache-Control": "no-store" },
        body: '{"inspirationEnabled":false}',
      }),
    );
    await open();
    assert.equal(await toggle.isDisabled(), true, "inspiration off: control disabled");
    assert.match(await toggle.textContent(), /isn't available yet/);
    await p.unroute(off);

    // Signed out first: choices are staged without a read, then kept through sign-in.
    await context.clearCookies();
    await open();
    const brief = "A bakery called Rise & Crumb " + marker;
    await p.fill("#lw-landing-brief", brief);
    // No permission, no link.
    await toggle.click();
    await p.fill("#lw-landing-ref", "https://ready.example.com/");
    await p.click("#lw-landing-analyze");
    assert.match(await p.locator("#lw-landing-inspire-error").textContent(), /Confirm permission/);
    await p.click("#lw-route-create");
    assert.equal(await chips.count(), 0);

    // Library selections and notes must survive a failed URL, retry and
    // a canceled consent before reaching the local model fixture exactly once.
    await p.click("#lw-route-inspiration");
    await p.click("#lw-route-library");
    await p.check('#lw-library input[value="faq-accordion"]');
    await p.click("#lw-library .card-note");
    await p.fill("#lw-note-text", "Group questions by topic");
    await p.click("#lw-note [data-save]");
    await p.click("#lw-route-analyze");
    assert.equal(await p.locator("#lw-landing-analyze").textContent(), "Add website");
    await stage("https://large.example.com/", "the warm menu layout");
    await stage("https://flaky.example.com/", "the opening hours block");
    await stage(
      "https://blocked.example.com/a/long/address/that/does/not/fit/on/a/phone",
      "colours",
    );
    await shot("signed-out-staged");
    await use();
    await signIn();
    await open();
    await p.locator("#lw-landing-my-websites").waitFor({ state: "visible" });
    assert.equal(await p.inputValue("#lw-landing-brief"), brief, "the brief survives sign-in");
    assert.equal(await chips.count(), 3, "the websites survive sign-in");
    await p.evaluate(() => {
      const model = globalThis.document.getElementById("lw-landing-model");
      model.value = "gemma";
      model.dispatchEvent(new globalThis.Event("change", { bubbles: true }));
    });
    assert.deepEqual(reads, [], "adding a link reads nothing");
    await p.click("#lw-landing-create");
    await settled();
    assert.equal(reads.length, 3);
    const [large, flaky, blocked] = await notes();
    assert.match(large, /^Ready\. .*only part of its structure was read/);
    assert.match(flaky, /blocks automated readers/);
    assert.match(blocked, /blocks automated readers/);
    assert.equal(await p.locator("#lw-landing-consent-dialog").isVisible(), false);
    assert.equal(
      await p.evaluate(() => globalThis.document.activeElement.getAttribute("aria-label")),
      "Retry checking inspiration website https://flaky.example.com/",
      "focus lands on the first failed link",
    );
    for (const note of await chips.locator("small").all())
      assert.equal(
        await note.evaluate((el) => el.scrollWidth <= el.clientWidth && el.offsetHeight > 0),
        true,
        "the reason is fully visible at " + width,
      );
    assert.equal(
      await p.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
      ),
      false,
      "inspiration: no horizontal overflow at " + width,
    );
    await shot("partial-failure");

    // Remove one, retry the other: only the failed link is read again.
    await chips
      .nth(2)
      .getByRole("button", { name: /^Remove/ })
      .click();
    await chips
      .nth(1)
      .getByRole("button", { name: /^Retry/ })
      .click();
    await settled();
    assert.deepEqual(reads.slice(3), ["https://flaky.example.com/"]);
    assert.equal((await notes())[1], "Ready");
    assert.equal(await p.inputValue("#lw-landing-brief"), brief, "the brief is kept");
    assert.equal(counts.generation, generated, "no generation before consent");
    await shot("ready");

    const readyUrl = "https://ready.example.com/";
    const removeSecond = () =>
      chips
        .nth(1)
        .getByRole("button", { name: /^Remove/ })
        .click();
    const consent = async () => {
      await p.click("#lw-landing-create");
      await p.waitForSelector("#lw-landing-consent-check", { state: "visible", timeout: 10000 });
      await p.waitForFunction(
        () =>
          /^2 generations left ·/.test(
            globalThis.document.getElementById("lw-landing-consent-quota").textContent.trim(),
          ),
        {},
        { timeout: 10000 },
      );
      await p.check("#lw-landing-consent-check");
    };

    // Removed and added again with other notes while its check runs: that check no longer
    // applies, so it is not Ready and consent does not open.
    await removeSecond();
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await p.route("**/api/references", async (r) => {
      await held;
      return r.continue();
    });
    await stage(readyUrl, "the old notes");
    await p.waitForSelector('.lw-landing-inspire-chip[data-state="checking"]');
    await removeSecond();
    await stage(readyUrl, "the opening hours block");
    assert.equal(await p.locator("#lw-landing-create").isDisabled(), true, "still checking");
    release();
    await settled();
    await p.unroute("**/api/references");
    assert.equal((await notes())[1], "Will be checked before Create");
    assert.deepEqual(reads.slice(4), [readyUrl]);
    await use();

    // Create checks it as it stands now. A change behind the open consent sends nothing.
    await consent();
    assert.deepEqual(reads.slice(5), [readyUrl]);
    await p.evaluate(() =>
      globalThis.document
        .querySelectorAll(".lw-landing-inspire-chip")[1]
        .querySelector('[aria-label^="Remove"]')
        .click(),
    );
    await p.click("#lw-landing-consent-continue");
    await p.waitForSelector("#lw-landing-consent-dialog", { state: "hidden" });
    await p.getByText("Your idea changed before it was sent").first().waitFor();
    assert.equal(counts.generation, generated, "a changed idea generates nothing");
    await stage(readyUrl, "the opening hours block");
    await settled();
    await use();

    // A screenshot as the third source (#176): checked once through the real route and
    // D1 limits, with a synthetic answer. Only its style goes on to Create.
    await p.click("#lw-route-inspiration");
    await p.setInputFiles("#lw-photo-file", {
      name: "screenshot.png",
      mimeType: "image/png",
      buffer: await p.locator("#lw-inspiration-heading").screenshot(),
    });
    await p.locator("#lw-photo-preview").waitFor({ state: "visible" });
    await p.fill("#lw-photo-trait", "the cozy feel");
    await p.check("#lw-photo-rights");
    await p.click("#lw-photo-analyze");
    await settled();
    assert.equal((await notes())[2], "Ready");
    assert.match(await providerInput(), /image_url/);
    await chips.nth(2).locator(".lw-detected button").first().click();
    await p.click("#lw-sample [data-pick]");
    await shot("photo");
    await use();

    // A choice left behind in Inspiration is not part of the idea.
    await p.click("#lw-route-inspiration");
    await p.click("#lw-route-library");
    await p.check('#lw-library input[value="newsletter-signup"]');
    await p.click("#lw-route-create");

    await consent();
    await p.click("#lw-landing-consent-continue");
    await p.waitForSelector("#showCode", { state: "visible", timeout: 30000 });
    assert.equal(counts.generation, generated + 1, "exactly one generation");
    assert.equal(reads.length, 6, "the websites are not read again after consent");
    assert.equal(
      await p.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
      escapedHtml,
      "the generated page is in the editor",
    );
    const sent = await providerInput();
    assert.match(sent, /the warm menu layout/);
    assert.match(sent, /Group questions by topic/);
    assert.match(sent, /pattern\W+faq\W+variant\W+accordion/);
    assert.doesNotMatch(sent, /pattern\W+newsletter/, "staged choices are not sent");
    assert.match(sent, /a1b2c3[^]*cozy/, "the photo's colors and mood are sent");
    assert.match(sent, /pattern\W+gallery\W+variant\W+masonry/);
    assert.match(sent, /the cozy feel/);
    assert.doesNotMatch(sent, /base64|image_url/, "the photo itself is not sent again");
    assert.match(sent, /Feature Library \/ Common questions/);
    assert.match(sent, /the opening hours block/);
    assert.doesNotMatch(
      sent,
      /old notes|colours|example\.com/,
      "removed links and addresses are not sent",
    );
    // Fresh brief (#228): the accepted, project-associated outcome
    // consumes the home draft, so home is empty again — brief and
    // links cleared, session draft deleted, Create back to its
    // fresh label and disabled until a new idea is typed. Wait for
    // that committed state instead of sampling the button while
    // association is still settling; the old "Draft created" label
    // belonged to the retained-composer behaviour this replaces.
    await p.waitForFunction(
      () => {
        const create = globalThis.document.getElementById("lw-landing-create");
        return (
          create.textContent === "Create website ↑" &&
          create.disabled &&
          globalThis.document.getElementById("lw-landing-brief").value === "" &&
          !globalThis.document.querySelector(".lw-landing-inspire-chip") &&
          globalThis.sessionStorage.getItem("lw-home-session-draft-v1") === null
        );
      },
      {},
      { timeout: 20000 },
    );
    assert.equal(counts.generation, generated + 1, "consumption sends nothing again");
    // The staged-but-unsent pick was part of the consumed draft and
    // is discarded with it, never sent (asserted above) and not
    // revived by opening the editor. Publishing isn't available here.
    const staged = '#lw-library input[value="newsletter-signup"]';
    await p.click("#lw-route-inspiration");
    await p.click("#lw-route-library");
    assert.equal(await p.isChecked(staged), false, "staged pick discarded with the draft");
    assert.ok(await p.isDisabled("#lw-route-publish"));
    await p.click("#lw-route-editor");
    assert.ok(await p.isHidden("#lw-inspiration"));
    await p.click("#lw-route-inspiration");
    await p.click("#lw-route-library");
    assert.equal(await p.isChecked(staged), false, "staged pick stays discarded");
    assert.deepEqual(errors, []);
    console.log(
      "PASS native inspiration at " +
        width +
        "px: off, permission, 3 links with partial failure, remove, retry, re-added link and changed idea send nothing, brief kept, one generation with the checked evidence",
    );
  } finally {
    await context.close();
  }
}
