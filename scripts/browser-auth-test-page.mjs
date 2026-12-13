// Real Chromium check of the controlled Google sign-in tester page (#108,
// LW108-REVIEW-10 / LW108-TEST-11). The HTML and its nonce Content-Security-
// Policy come from the real createGoogleRuntime handler; every API response
// is mocked by a local server. Navigation to accounts.google.com is caught by
// CDP Fetch interception and answered locally, and the host resolver maps all
// other hosts to NOTFOUND, so no external request is possible. The Google
// callback is simulated by loading /auth/test (#signin-failed on failure) with
// the session mock switched, which is how the real callback redirect lands.
// No credentials, real Google, inference or D1 writes.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createGoogleRuntime } from "../src/auth/google-runtime.mjs";

const STUDIO = "https://studio.example.invalid";
const runtime = createGoogleRuntime({
  GOOGLE_AUTH_MODE: "test",
  STUDIO_ORIGIN: STUDIO,
  DB: {
    prepare() {
      throw Error("the tester page must not touch storage");
    },
  },
  GOOGLE_CLIENT_ID: "123456789-fixture.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
  GOOGLE_TEST_SUBJECT: "fixture-subject",
  PILOT_TOKEN: "p".repeat(32),
});
const AUTH_URL =
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=123456789-fixture.apps.googleusercontent.com&state=s&nonce=n";

// Each endpoint answers from a queue; the last entry repeats.
const mock = {};
const reset = () => {
  mock["GET /api/auth/session"] = [[200, { status: "anonymous" }]];
  mock["POST /api/auth/google/start"] = [[200, { authorizationUrl: AUTH_URL }]];
  mock["POST /api/auth/google/cancel"] = [[200, { status: "cancelled" }]];
  mock["POST /api/auth/logout"] = [[200, { status: "signed_out" }]];
};
let seen = [];
const profile = mkdtempSync(join(tmpdir(), "lw-auth-page-"));
let server, chrome, ws;
try {
  reset();
  server = http.createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    const key = req.method + " " + path;
    seen.push({ key, authorization: Boolean(req.headers.authorization) });
    if (key === "GET /auth/test") {
      const response = await runtime(new Request(STUDIO + "/auth/test"));
      res.statusCode = response.status;
      for (const [k, v] of response.headers) res.setHeader(k, v);
      res.end(await response.text());
      return;
    }
    const queue = mock[key];
    if (!queue) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const [status, body] = queue.length > 1 ? queue.shift() : queue[0];
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;

  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "about:blank",
  ]);
  let stderr = "";
  let endpoint = "";
  chrome.stdout.resume();
  chrome.stderr.on("data", (chunk) => {
    stderr += chunk;
    const match = stderr.match(/DevTools listening on ws:\/\/([^/]+)/);
    if (match) endpoint = "http://" + match[1];
  });
  for (let i = 0; !endpoint; i++) {
    if (i > 200) throw Error("Chromium debugging endpoint did not start: " + stderr.slice(-500));
    await delay(50);
  }
  const target = (await fetch(endpoint + "/json/list").then((r) => r.json())).find(
    (t) => t.type === "page",
  );
  ws = new globalThis.WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(Error("WebSocket failed")), { once: true });
  });
  let serial = 0;
  const providerHits = [];
  ws.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    if (data.method !== "Fetch.requestPaused") return;
    providerHits.push(data.params.request.url);
    const html = "<!doctype html><title>provider stub</title><p id=stub>provider stub</p>";
    ws.send(
      JSON.stringify({
        id: ++serial,
        method: "Fetch.fulfillRequest",
        params: {
          requestId: data.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html" }],
          body: Buffer.from(html).toString("base64"),
        },
      }),
    );
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => reject(Error("CDP timeout: " + method)), 10000);
      const receive = (event) => {
        const data = JSON.parse(event.data);
        if (data.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener("message", receive);
        if (data.error) reject(Error(data.error.message));
        else resolve(data.result);
      };
      ws.addEventListener("message", receive);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://accounts.google.com/*" }] });
  const status = () => evaluate("document.getElementById('status').textContent");
  const until = async (check, label) => {
    for (let i = 0; i < 200; i++) {
      try {
        if (await check()) return;
      } catch {
        // page may be mid-navigation
      }
      await delay(25);
    }
    throw Error(
      "Timed out waiting for " +
        label +
        " at " +
        (await evaluate("location.href").catch(() => "?")) +
        "; status: " +
        (await status().catch(() => "?")),
    );
  };
  const idle = () => until(() => evaluate("!document.getElementById('retry').disabled"), "idle");
  // Leave the page first so a hash-only change is a full load, like the
  // real callback redirect.
  const load = async (hash = "") => {
    await send("Page.navigate", { url: "about:blank" });
    await until(() => evaluate("location.href==='about:blank'"), "blank");
    await send("Page.navigate", { url: origin + "/auth/test" + hash });
    await until(() => evaluate("document.readyState==='complete'"), "load");
    await idle();
  };
  // Clear the status line first so a wait can never match the text left by
  // an earlier step while this step's request is still in flight (the cause
  // of an intermittent CI timeout: the bad-URL wait matched the previous
  // start-failure text, and the in-flight request then received the next
  // step's success mock and navigated away).
  const click = async (id) => {
    await idle();
    await evaluate(
      `document.getElementById('status').textContent='';document.getElementById(${JSON.stringify(id)}).click()`,
    );
  };
  const posts = () => seen.filter((s) => s.key.startsWith("POST")).map((s) => s.key);
  const noStorage = async () =>
    assert.deepEqual(
      await evaluate(
        "(async()=>({local:localStorage.length,session:sessionStorage.length,cookie:document.cookie,idb:(await indexedDB.databases()).length}))()",
      ),
      { local: 0, session: 0, cookie: "", idb: 0 },
    );

  // The real page loads under its nonce CSP and checks the session.
  await load();
  const headers = await fetch(origin + "/auth/test").then((r) => r.headers);
  assert.match(headers.get("content-security-policy"), /script-src 'nonce-[^']+'/);
  assert.equal(await status(), "Not signed in.");
  assert.equal(await evaluate("document.getElementById('signin').hidden"), false);

  // Start failure clears the token and reports a retryable error.
  mock["POST /api/auth/google/start"] = [[503, { error: "unavailable" }]];
  seen = [];
  await evaluate("document.getElementById('access').value='fixture-pilot-token'");
  await click("start");
  await until(async () => (await status()).startsWith("Could not start sign-in"), "start failure");
  assert.equal(await evaluate("document.getElementById('access').value"), "");
  assert.deepEqual(
    seen.filter((s) => s.key === "POST /api/auth/google/start"),
    [{ key: "POST /api/auth/google/start", authorization: true }],
  );
  await noStorage();

  // A start reply pointing anywhere but Google's authorize endpoint is refused.
  mock["POST /api/auth/google/start"] = [
    [200, { authorizationUrl: "https://evil.example.invalid/o/oauth2/v2/auth" }],
  ];
  await evaluate("document.getElementById('access').value='fixture-pilot-token'");
  await click("start");
  await until(async () => (await status()).startsWith("Could not start sign-in"), "bad url");
  assert.equal(seen.filter((r) => r.key === "POST /api/auth/google/start").length, 2);
  assert.equal(providerHits.length, 0);

  // Successful start navigates to Google, intercepted locally.
  reset();
  await evaluate("document.getElementById('access').value='fixture-pilot-token'");
  await click("start");
  await until(() => providerHits.length === 1, "provider navigation");
  assert.equal(providerHits[0], AUTH_URL);
  await until(() => evaluate("location.origin==='https://accounts.google.com'"), "stub page");

  // Simulated callback success: the redirect lands on /auth/test signed in.
  mock["GET /api/auth/session"] = [[200, { status: "authenticated" }]];
  await load();
  assert.equal(await status(), "Signed in successfully.");
  assert.equal(await evaluate("document.getElementById('signin').hidden"), true);
  await noStorage();

  // Unconfirmed logout says so; a confirmed retry signs out.
  mock["POST /api/auth/logout"] = [
    [503, { error: "unavailable" }],
    [200, { status: "ok" }],
  ];
  mock["GET /api/auth/session"] = [[200, { status: "anonymous" }]];
  await click("cancel");
  await until(async () => (await status()) === "Sign-out could not be confirmed. Retry.", "logout");
  await click("cancel");
  await until(async () => (await status()) === "Not signed in.", "logout retry");

  // Generic callback failure, then cancel failure and a successful retry.
  reset();
  await load("#signin-failed");
  assert.equal(
    await status(),
    "Sign-in did not complete. Cancel the attempt to retry without signing out.",
  );
  mock["POST /api/auth/google/cancel"] = [
    [503, { error: "unavailable" }],
    [200, { status: "ok" }],
  ];
  await click("cancelFlow");
  await until(
    async () => (await status()) === "Cancellation could not be confirmed. Retry.",
    "cancel failure",
  );
  assert.equal(await evaluate("location.hash"), "#signin-failed");
  await click("cancelFlow");
  await until(async () => (await status()) === "Not signed in.", "cancel retry");
  assert.equal(await evaluate("location.pathname + location.hash"), "/auth/test");

  // Session 503 hides the form; "check again" only issues GETs.
  mock["GET /api/auth/session"] = [
    [503, { error: "unavailable" }],
    [200, { status: "anonymous" }],
  ];
  await load();
  assert.equal(await status(), "Session unavailable. Check session again.");
  assert.equal(await evaluate("document.getElementById('signin').hidden"), true);
  seen = [];
  await click("retry");
  await until(async () => (await status()) === "Not signed in.", "recheck");
  assert.deepEqual(posts(), []);
  assert.ok(seen.every((s) => s.key === "GET /api/auth/session"));
  await noStorage();

  // Desktop and mobile layouts: no horizontal overflow, controls on screen.
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600,
    });
    await load();
    const layout = await evaluate(
      "({overflow:document.documentElement.scrollWidth>innerWidth,controls:['access','start','cancel','cancelFlow','retry'].every(id=>{const r=document.getElementById(id).getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth})})",
    );
    assert.deepEqual(layout, { overflow: false, controls: true }, width + "x" + height);
  }

  console.log(
    "PASS: Google sign-in tester page in Chromium — nonce CSP, start failure clears token, foreign URL refused, intercepted provider navigation, signed-in landing, logout and cancel failure/retry, session 503 GET-only recheck, no browser storage, 1440x900 and 390x844 layouts",
  );
} finally {
  ws?.close();
  if (chrome) {
    const closed = new Promise((resolve) => chrome.once("close", resolve));
    chrome.kill();
    await closed;
  }
  server?.close();
  rmSync(profile, { recursive: true, force: true });
}
