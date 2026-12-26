// Local-only bridge for actual public/index.html + exact staged browser modules
// + actual production composition on disposable Workerd/D1. No public
// listener, live OAuth, provider call or production deployment.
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
  accountRef,
  projectId,
  manifestSha256,
  native = false,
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
            !["GET", "POST", "DELETE", "PUT"].includes(req.method)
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
            path === "/api/health" ||
            path.startsWith("/api/projects") ||
            path.startsWith("/api/workspace/") ||
            path === "/api/generate" ||
            path === "/api/references" ||
            path === "/api/publish" ||
            path === "/api/unpublish" ||
            path === "/api/metrics"
          ) {
            headers.set("X-Fixture-Production", "1");
            counts.workspace++;
            if (path === "/api/generate") counts.generation++;
            response = await mf.dispatchFetch(sameFixture, init);
          } else if (path.startsWith("/api/")) {
            // Default export owns auth/current health; no live third-party calls.
            // Only allow passive account/session/health/model reads in this harness.
            if (
              req.method !== "GET" ||
              !/^\/api\/(?:auth\/[^?]*session|health|model-default)$/.test(path)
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
        const p = await context.newPage(),
          errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        await p.goto(listenerOrigin + "/");
        await p.waitForFunction(
          () => globalThis.document.documentElement.dataset.workspaceMount === "on",
          {},
          { timeout: 15000 },
        );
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
            ? [{ label: "existing-project account", account, existing: true }]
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
            await q.goto(listenerOrigin + "/");
            await q.waitForFunction(
              () => globalThis.document.documentElement.dataset.workspaceMount === "on",
              {},
              { timeout: 15000 },
            );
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
        await projectButton.waitFor({ state: "visible", timeout: 15000 });
        await projectButton.click();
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
          const editorTab = p.locator("#tabDesign");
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
                doc.activeElement?.id === "tabDesign" &&
                /of 2 generations/.test(quota?.textContent ?? "") &&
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
        await projectButton.waitFor({ state: "visible", timeout: 15000 });
        await projectButton.click();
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
            /of 2 generations/.test(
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
            () => globalThis.document.documentElement.dataset.workspaceMount === "off",
            {},
            { timeout: 15000 },
          );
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
