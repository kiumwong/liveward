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
