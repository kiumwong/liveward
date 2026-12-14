// Public Google sign-in browser acceptance. Real Studio assets and headers,
// real auth dispatcher and local Workerd D1; synthetic providers only.
// Never use production credentials, remote D1 or inference.
import assert from "node:assert/strict";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare } from "miniflare";
import worker from "../src/worker.mjs";
import { createAuthDispatcher } from "../src/auth/public-google-runtime.mjs";
import { createGoogleRuntime } from "../src/auth/google-runtime.mjs";
import { createGoogleCallback } from "../src/auth/google-callback.mjs";
import { createGoogleIntent } from "../src/auth/google-identity.mjs";
import { digestToken, issueSession } from "../src/auth/session.mjs";
import { createAccountClosureRoute } from "../src/auth/public-account-closure-route.mjs";
import { closePublicAccountResult } from "../src/auth/public-account-closure.mjs";
import { createPublicReconfirmationStore } from "../src/auth/public-account-reconfirmation.mjs";
import { dispatchClosure, isClosurePath } from "../src/auth/closure-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "lw-public-browser-"));
const mf = new Miniflare({
  resourcePersistencePath: join(root, "db"),
  workers: [
    {
      config: {
        name: "auth-browser-local",
        compatibilityDate: "2025-05-05",
        env: {
          DB: { type: "d1", id: "auth-browser-local" },
          LEDGER: { type: "d1", id: "closure-browser-ledger" },
        },
        manifest: {
          mainModule: "m.mjs",
          modules: {
            "m.mjs": { type: "esm", contents: "export default{fetch(){return new Response()}}" },
          },
        },
      },
    },
  ],
  cf: false,
});
const clientId = "123456789-fixture.apps.googleusercontent.com";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig" };
const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const assets = new Map();
const unexpected = [];
const sockets = [];
let server, chrome, origin, intent, lastCallback;
let exchanges = 0;
let challengeLoads = 0;
let mode = "public";
let closureScenario = null;
let closureCalls = 0;
const closureSourceId = "92345678-1234-4234-8234-123456789abc";
const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const ddl = (path) =>
  source(path)
    .replace(/^--.*$/gm, "")
    .trim()
    .split(/;\s*(?=CREATE (?:TABLE|INDEX|TRIGGER)\b)/i)
    .map((s) => s.trim().replace(/;$/, ""))
    .filter(Boolean);
const pause = (ms) => delay(ms);
async function until(check, label) {
  for (let i = 0; i < 240; i++) {
    try {
      if (await check()) return;
    } catch {
      // Navigation may temporarily destroy the evaluation context.
    }
    await pause(50);
  }
  throw Error("Timed out: " + label);
}
try {
  const db = await mf.getD1Database("DB");
  const ledger = await mf.getD1Database("LEDGER");
  await ledger.batch(
    ddl("ledger-migrations/0001_closure_ledger.sql").map((sql) => ledger.prepare(sql)),
  );
  await ledger
    .prepare("INSERT INTO closure_lifecycle_control(singleton,source_id,frozen) VALUES (1,?,0)")
    .bind(closureSourceId)
    .run();
  for (const path of [
    "migrations/0007_google_auth_test.sql",
    "migrations/0012_public_google_oauth.sql",
  ]) {
    await db.batch(ddl(path).map((sql) => db.prepare(sql)));
  }
  const keyPath = join(root, "key.pem");
  const certPath = join(root, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,DNS:challenges.cloudflare.com,DNS:accounts.google.com",
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(certPath);
  const spki = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  const pin = createHash("sha256").update(spki).digest("base64");
  const files = [
    "index.html",
    "style.css",
    "app.js",
    "design.js",
    "reference-visual.js",
    "starter-previews.js",
    "curated-photos.js",
    "curated-photos-data.js",
    "content-csp.js",
    "studio-public-auth.js",
    "sign-in.html",
    "sign-in.js",
    "privacy.html",
    "account-closure.js",
    "account-closure-client.js",
    "reconfirm.html",
    "reconfirm.js",
  ];
  for (const file of files) assets.set("/" + file, source("public/" + file));
  assets.set("/", assets.get("/index.html"));
  const env = {
    DB: db,
    GOOGLE_CLIENT_ID: clientId,
    GOOGLE_CLIENT_SECRET: "synthetic-secret",
    TURNSTILE_SECRET_KEY: "synthetic-secret",
    TURNSTILE_SITE_KEY: "synthetic_key",
    PUBLIC_OAUTH_WINDOW_MS: "600000",
    PUBLIC_OAUTH_PER_BROWSER: "4",
    PUBLIC_OAUTH_GLOBAL_STARTS: "10",
    PUBLIC_OAUTH_ACTIVE_GLOBAL: "4",
    PUBLIC_OAUTH_CHALLENGE_PER_BROWSER: "4",
    PUBLIC_OAUTH_CHALLENGE_GLOBAL: "10",
    ASSETS: {
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (!assets.has(path)) return new Response(null, { status: 404 });
        const type = path.endsWith(".js")
          ? "text/javascript"
          : path.endsWith(".css")
            ? "text/css"
            : "text/html";
        return new Response(assets.get(path), { headers: { "Content-Type": type } });
      },
    },
  };
  const provider = (clock) => async (url, init) => {
    assert.equal(init.redirect, "manual");
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const body = JSON.parse(init.body);
      return Response.json({
        success: true,
        hostname: "localhost",
        action: "google_signin",
        cdata: body.response,
        challenge_ts: new Date(clock() - 1000).toISOString(),
      });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "max-age=300" } });
    }
    assert.equal(url, "https://oauth2.googleapis.com/token");
    assert.equal(init.body.get("code"), "browser-fixture-code");
    const reconfirm = intent.searchParams.get("scope") === "openid";
    const callbackPath = reconfirm
      ? "/api/auth/google/reconfirm/callback"
      : "/api/auth/google/callback";
    assert.equal(init.body.get("redirect_uri"), origin + callbackPath);
    const verifier = init.body.get("code_verifier");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    assert.equal(challenge, intent.searchParams.get("code_challenge"));
    exchanges++;
    const now = Math.floor(clock() / 1000);
    const claims = {
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: reconfirm ? "closure-browser-fixture-4" : "browser-fixture-account",
      email: "alex@example.invalid",
      email_verified: true,
      name: "Alex Example",
      given_name: "Alex",
      family_name: "Example",
      picture: "https://lh3.googleusercontent.com/fixture",
      hd: "example.invalid",
      locale: "en-US",
      nonce: intent.searchParams.get("nonce"),
      iat: reconfirm ? now : now - 1,
      ...(reconfirm ? { auth_time: now } : {}),
      exp: now + 300,
    };
    const token = enc({ alg: "RS256", kid: jwk.kid, typ: "JWT" }) + "." + enc(claims);
    const bytes = sign("RSA-SHA256", Buffer.from(token), pair.privateKey);
    const signature = bytes.toString("base64url");
    return Response.json({ id_token: token + "." + signature });
  };
  server = https.createServer({ key: readFileSync(keyPath), cert }, async (req, res) => {
    try {
      // Chromium maps only these two provider hosts to this local TLS server.
      // No real provider requests, even if a browser interception would fail.
      const host = req.headers.host;
      if (host === "challenges.cloudflare.com") {
        if (req.method !== "GET" || req.url !== "/turnstile/v0/api.js?render=explicit") {
          unexpected.push("Unexpected synthetic challenge request");
          res.writeHead(404).end();
          return;
        }
        challengeLoads++;
        const script =
          "window.turnstile={render(_el,options){window.completeFixtureChallenge=()=>options.callback(options.cData);return 1},remove(){delete window.completeFixtureChallenge}};";
        res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
        res.end(script);
        return;
      }
      if (host === "accounts.google.com") {
        // Chromium may request the navigation origin's favicon independently.
        // Answer only the exact harmless GET locally; keep other routes strict.
        if (req.method === "GET" && req.url === "/favicon.ico") {
          res.writeHead(404, { "Cache-Control": "no-store" }).end();
          return;
        }
        const url = new URL(req.url, "https://accounts.google.com");
        // Chrome itself probes Google's account-consistency endpoint after navigation.
        // Reject that exact housekeeping route locally, without reading its payload.
        if (req.method === "POST" && url.pathname === "/ListAccounts") {
          req.resume();
          res.writeHead(403, { "Cache-Control": "no-store" }).end();
          return;
        }
        if (req.method !== "GET" || url.pathname !== "/o/oauth2/v2/auth") {
          unexpected.push(
            "Unexpected synthetic Google request: " + req.method + " " + url.pathname,
          );
          res.writeHead(404).end();
          return;
        }
        intent = url;
        const callbackPath =
          url.searchParams.get("scope") === "openid"
            ? "/api/auth/google/reconfirm/callback"
            : "/api/auth/google/callback";
        lastCallback =
          origin +
          callbackPath +
          "?code=browser-fixture-code&state=" +
          url.searchParams.get("state");
        res.writeHead(302, { Location: lastCallback, "Cache-Control": "no-store" }).end();
        return;
      }
      if (host !== new URL(origin).host) {
        unexpected.push("Unexpected browser host");
        res.writeHead(421).end();
        return;
      }
      const path = new URL(req.url, origin).pathname;
      if (path === "/favicon.ico") {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request(origin + req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const config = {
        ...env,
        STUDIO_ORIGIN: origin,
        GOOGLE_AUTH_MODE: mode,
        PUBLIC_GOOGLE_AUTH_ENABLED: mode === "public" ? "true" : "false",
      };
      const fixed = Math.floor(Date.now() / 1000) * 1000 - 1000;
      const clock = () => fixed;
      const auth = createAuthDispatcher(config, {
        createGoogleRuntime,
        createGoogleCallback,
        createGoogleIntent,
        digestToken,
        issueSession,
        clock,
        fetchImpl: provider(clock),
      });
      // Test-only route mount: real D1 closure with an injected receipt outage
      // or lost write acknowledgment. Never mounted in the deployed Worker.
      const closure =
        closureScenario && closureScenario !== "signed"
          ? createAccountClosureRoute({
              enabled: true,
              approved: true,
              origin,
              protectedSubject: "protected-fixture",
              store: createPublicReconfirmationStore(db),
              close: async (context) => {
                closureCalls++;
                const source =
                  closureScenario === "unknown"
                    ? {
                        prepare(query) {
                          return {
                            bind(...args) {
                              return {
                                async all() {
                                  await db
                                    .prepare(query)
                                    .bind(...args)
                                    .all();
                                  throw Error("Fixture lost source acknowledgment");
                                },
                              };
                            },
                          };
                        },
                      }
                    : db;
                return closePublicAccountResult(source, context, {
                  expectedSourceId: closureSourceId,
                  isEnabled: async () => closureScenario !== "refused",
                  recordClosed: async () => closureScenario === "confirmed",
                });
              },
            })
          : null;
      const signedClosure =
        closureScenario === "signed" && isClosurePath(path)
          ? await dispatchClosure(
              request,
              {
                ...config,
                CLOSURE_LEDGER: ledger,
                CLOSURE_SOURCE_ID: closureSourceId,
                GOOGLE_TEST_SUBJECT: "protected-fixture",
                PUBLIC_ACCOUNT_CLOSURE_ENABLED: "true",
                PUBLIC_AUTH_CLEANUP_ENABLED: "true",
                ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
                PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "24",
                PUBLIC_AUTH_SESSION_RETENTION_HOURS: "168",
              },
              { fetchImpl: provider(Date.now), clock: Date.now },
            )
          : null;
      const authResponse = signedClosure ?? (await closure?.(request)) ?? (await auth(request));
      const allowed =
        assets.has(path) ||
        ["/api/health", "/api/model-default", "/api/auth/account/closure/status"].includes(path);
      if (!authResponse && (req.method !== "GET" || !allowed)) {
        unexpected.push(req.method + " " + path);
        res.writeHead(404).end();
        return;
      }
      const response = authResponse ?? (await worker.fetch(request, config));
      if (path.startsWith("/api/auth/")) {
        console.log("Auth fixture response:", req.method, path, response.status);
      }
      res.statusCode = response.status;
      for (const [name, value] of response.headers) {
        if (name !== "set-cookie") res.setHeader(name, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length) res.setHeader("Set-Cookie", cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      unexpected.push(error.message);
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "https://localhost:" + server.address().port;
  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--no-proxy-server",
    "--host-resolver-rules=" +
      "MAP challenges.cloudflare.com 127.0.0.1:" +
      server.address().port +
      ", MAP accounts.google.com 127.0.0.1:" +
      server.address().port +
      ", MAP * ~NOTFOUND, EXCLUDE localhost",
    "--ignore-certificate-errors-spki-list=" + pin,
    "--remote-debugging-port=0",
    "--user-data-dir=" + join(root, "chrome"),
    "about:blank",
  ]);
  chrome.stdout.resume();
  let endpoint;
  let stderr = "";
  chrome.stderr.on("data", (chunk) => {
    stderr += chunk;
    const match = stderr.match(/DevTools listening on ws:\/\/([^/]+)/);
    if (match) endpoint = "http://" + match[1];
  });
  await until(() => endpoint, "Chromium start");
  async function attach(target) {
    const ws = new globalThis.WebSocket(target.webSocketDebuggerUrl);
    sockets.push(ws);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    let serial = 0;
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
      const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
      return result.result.value;
    };
    return { ws, send, evaluate };
  }
  const targets = () => fetch(endpoint + "/json/list").then((res) => res.json());
  const studio = await attach((await targets()).find((t) => t.type === "page"));
  await studio.send("Page.navigate", { url: origin + "/" });
  await until(
    () =>
      studio.evaluate(
        "document.getElementById('publicAccountState')?.textContent.includes('separate tab')",
      ),
    "Studio anonymous",
  );
  const draft = "Keep my original Studio brief through Google sign-in.";
  await studio.evaluate("document.getElementById('profileButton').click()");
  assert.equal(
    await studio.evaluate("document.getElementById('publicAccountPrivacy').getAttribute('href')"),
    "/privacy.html",
  );
  assert.equal(
    await studio.evaluate("document.getElementById('publicAccountPrivacy').target"),
    "_blank",
  );
  await studio.evaluate(
    "document.getElementById('prompt').value=" +
      JSON.stringify(draft) +
      ";document.getElementById('prompt').dispatchEvent(new Event('input',{bubbles:true}));",
  );
  await studio.evaluate("document.getElementById('publicAccountPrivacy').click()");
  let privacyTab;
  await until(async () => {
    privacyTab = (await targets()).find(
      (t) => t.type === "page" && t.url.includes("/privacy.html"),
    );
    return privacyTab;
  }, "Studio privacy notice tab");
  const privacyPage = await attach(privacyTab);
  await until(
    () => privacyPage.evaluate("document.getElementById('privacyHeading')?.textContent"),
    "Studio privacy notice content",
  );
  assert.equal(
    await privacyPage.evaluate(
      "document.querySelector('a[href^=\"mailto:\"]').getAttribute('href')",
    ),
    "mailto:job1000@muse.ai",
  );
  assert.equal(await studio.evaluate("document.getElementById('prompt').value"), draft);
  await privacyPage.send("Page.navigate", { url: "about:blank" });
  assert.equal(
    await studio.evaluate("document.getElementById('publicAccountSignIn').target"),
    "_blank",
  );
  await studio.evaluate("document.getElementById('publicAccountSignIn').click()");
  let tab;
  await until(async () => {
    tab = (await targets()).find((t) => t.type === "page" && t.url.includes("/sign-in.html"));
    return tab;
  }, "separate sign-in tab");
  const login = await attach(tab);
  const networkFailures = [];
  await login.send("Network.enable");
  await login.send("Network.setCacheDisabled", { cacheDisabled: true });
  login.ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Network.loadingFailed") {
      const { type, errorText, blockedReason } = message.params;
      networkFailures.push({ type, errorText, blockedReason });
    }
  });
  const loginStatus = () => {
    return login.evaluate("document.getElementById('accountStatus')?.textContent");
  };
  const waitStatus = async (value) => {
    try {
      await until(async () => (await loginStatus())?.includes(value), value);
    } catch (error) {
      const diagnostics = JSON.stringify({ challengeLoads, networkFailures });
      throw Error(
        error.message + "; actual UI status: " + (await loginStatus()) + "; " + diagnostics,
      );
    }
  };
  await waitStatus("Ready to sign in");
  await login.evaluate("document.querySelector('a[href=\"/privacy.html\"]').click()");
  await until(
    () =>
      login.evaluate(
        "document.getElementById('privacyHeading')?.textContent === 'Account privacy'",
      ),
    "privacy notice before Google sign-in",
  );
  assert.equal(
    await login.evaluate("document.querySelector('a[href^=\"mailto:\"]').getAttribute('href')"),
    "mailto:job1000@muse.ai",
  );
  await login.evaluate("document.querySelector('a[href=\"/sign-in.html\"]').click()");
  await waitStatus("Ready to sign in");
  const click = (id) => {
    const expression = "document.getElementById(" + JSON.stringify(id) + ").click()";
    return login.evaluate(expression);
  };
  const openLogin = async () => {
    await login.send("Page.navigate", { url: "about:blank" });
    await until(() => login.evaluate("location.href === 'about:blank'"), "blank tab");
    await login.send("Page.navigate", { url: origin + "/sign-in.html" });
    await waitStatus("Ready to sign in");
  };
  const begin = async () => {
    await click("beginSignIn");
    await waitStatus("Complete the security check");
    await until(
      () => login.evaluate("typeof window.completeFixtureChallenge === 'function'"),
      "fixture challenge rendered",
    );
    await login.evaluate("window.completeFixtureChallenge()");
    await waitStatus("Security check complete");
  };
  const studioStatus = (value) => {
    const prefix = "document.getElementById('publicAccountState').textContent.includes(";
    const expression = prefix + JSON.stringify(value) + ")";
    return until(() => studio.evaluate(expression), value);
  };
  const refresh = () => {
    return studio.evaluate("document.getElementById('publicAccountRefresh').click()");
  };
  const checkDraft = async () => {
    assert.equal(await studio.evaluate("document.getElementById('prompt').value"), draft);
  };
  await waitStatus("Ready to sign in");
  for (let round = 0; round < 2; round++) {
    if (round) await openLogin();
    await begin();
    await click("googleContinue");
    await waitStatus("You are signed in");
    await refresh();
    await studioStatus("Signed in with Google");
    const details = "document.getElementById('publicAccountDetails')";
    assert.ok((await studio.evaluate(details + ".textContent")).includes("Alex Example"));
    assert.ok((await studio.evaluate(details + ".textContent")).includes("alex@example.invalid"));
    await checkDraft();
    assert.equal(await login.evaluate("document.cookie"), "");
    const count = await db.prepare("SELECT COUNT(*) AS n FROM auth_accounts").first();
    assert.equal(count.n, 1);
    const profile = await db.prepare("SELECT profile_json FROM auth_google_profiles").first();
    assert.deepEqual(JSON.parse(profile.profile_json), {
      email: "alex@example.invalid",
      email_verified: true,
      name: "Alex Example",
      given_name: "Alex",
      family_name: "Example",
      picture: "https://lh3.googleusercontent.com/fixture",
      hd: "example.invalid",
      locale: "en-US",
    });
    await studio.evaluate("document.getElementById('publicAccountLogout').click()");
    await studioStatus("Signed out");
    assert.equal(await studio.evaluate(details + ".textContent"), "");
    await checkDraft();
    const active = await db
      .prepare("SELECT COUNT(*) AS n FROM auth_account_sessions WHERE revoked=0")
      .first();
    assert.equal(active.n, 0);
    await login.send("Page.navigate", { url: lastCallback });
    await waitStatus("Google sign-in could not be completed");
  }
  await click("cancelSignIn");
  await waitStatus("Sign-in cancelled");
  await begin();
  const abandoned = new URL(await login.evaluate("document.getElementById('googleContinue').href"));
  await click("cancelSignIn");
  await waitStatus("Sign-in cancelled");
  await login.send("Page.navigate", {
    url:
      origin +
      "/api/auth/google/callback?code=browser-fixture-code&state=" +
      abandoned.searchParams.get("state"),
  });
  await waitStatus("Google sign-in could not be completed");
  assert.equal(exchanges, 2);
  for (const disabled of ["off", "test"]) {
    mode = disabled;
    await login.send("Page.navigate", { url: origin + "/sign-in.html" });
    await waitStatus("Public sign-in is not available");
    assert.equal(await login.evaluate("document.getElementById('beginSignIn').hidden"), true);
    await refresh();
    await until(
      () => studio.evaluate("document.getElementById('publicAccount').hidden"),
      "public profile hidden",
    );
    await checkDraft();
  }
  // Four injected fault/receipt outcomes plus a real closure dispatcher with
  // signed synthetic Google reconfirmation and an independent local D1 ledger.
  mode = "public";
  await db.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").bind(closureSourceId).run();
  const fixtureToken = (n) => Buffer.alloc(32, n).toString("base64url");
  const closureState = (id) =>
    studio.evaluate("document.getElementById(" + JSON.stringify(id) + ").textContent");
  for (const [index, scenario] of [
    "pending",
    "unknown",
    "confirmed",
    "refused",
    "signed",
  ].entries()) {
    closureScenario = scenario;
    const accountId = `1234567${index}-1234-4234-8234-123456789abc`;
    const subject = "closure-browser-fixture-" + index;
    const raw = fixtureToken(180 + index);
    const session = await digestToken(raw);
    const stamp = Date.now();
    await db
      .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
      .bind(accountId, "https://accounts.google.com", subject)
      .run();
    await db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(session, accountId, stamp + 3600000)
      .run();
    await db
      .prepare("INSERT INTO auth_google_profiles VALUES (?,?,?,?)")
      .bind(accountId, JSON.stringify({ name: "Closure Fixture" }), stamp, stamp)
      .run();
    const flow = fixtureToken(190 + index);
    await db
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
      .bind(
        flow,
        "closure-challenge-" + index,
        fixtureToken(200 + index),
        fixtureToken(210 + index),
        "",
        "",
        stamp - 1000,
        stamp + 590000,
      )
      .run();
    await db
      .prepare("INSERT INTO public_oauth_session_links VALUES (?,?)")
      .bind(flow, session)
      .run();
    if (scenario !== "signed") {
      await db
        .prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)")
        .bind(
          session,
          fixtureToken(220 + index),
          subject,
          "",
          "",
          Math.floor(stamp / 1000),
          Math.floor(stamp / 1000) + 300,
        )
        .run();
    }
    const cookie = await studio.send("Network.setCookie", {
      name: "__Host-liveward_session",
      value: raw,
      url: origin,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    });
    assert.equal(cookie.success, true);
    // A blank navigation guarantees the previous controller is gone.
    await studio.send("Page.navigate", { url: "about:blank" });
    await until(() => studio.evaluate("location.href === 'about:blank'"), "closure blank tab");
    await studio.send("Page.navigate", { url: origin + "/" });
    await studioStatus("Signed in with Google");
    assert.equal(await studio.evaluate("document.getElementById('publicAccount').hidden"), false);
    assert.equal(
      await studio.evaluate("document.getElementById('publicAccountDetails').textContent"),
      "Closure Fixture",
    );
    await studio.evaluate("document.getElementById('profileButton').click()");
    if (scenario === "signed") {
      await until(
        () => studio.evaluate("!document.getElementById('accountClosure').hidden"),
        "closure available without proof",
      );
      assert.equal(
        await studio.evaluate("document.getElementById('accountClosureConfirm').hidden"),
        true,
      );
      await studio.evaluate(
        "document.getElementById('prompt').value=" +
          JSON.stringify(draft) +
          ";document.getElementById('prompt').dispatchEvent(new Event('input',{bubbles:true}));",
      );
      const previousExchanges = exchanges;
      await studio.evaluate("document.getElementById('accountClosureBegin').click()");
      let verificationTarget;
      await until(async () => {
        verificationTarget = (await targets()).find(
          (target) => target.type === "page" && target.url.includes("/reconfirm.html"),
        );
        return verificationTarget;
      }, "separate verification tab");
      const verification = await attach(verificationTarget);
      await until(
        () => verification.evaluate("!document.getElementById('beginVerification').hidden"),
        "verification available",
      );
      await verification.evaluate("document.getElementById('beginVerification').click()");
      await until(
        () =>
          verification.evaluate(
            "location.hash === '#complete' && document.getElementById('verificationStatus').textContent.includes('Identity verified')",
          ),
        "signed verification return",
      );
      assert.equal(exchanges, previousExchanges + 1);
      await checkDraft();
      await studio.evaluate("window.dispatchEvent(new Event('focus'))");
      assert.equal(
        (await db.prepare("SELECT active FROM auth_accounts WHERE id=?").bind(accountId).first())
          .active,
        1,
      );
    }
    await until(
      () => studio.evaluate("!document.getElementById('accountClosureConfirm').hidden"),
      "verified closure controls",
    );
    const consequences = [
      "Save any work you need to keep before closing your account.",
      "Closing your account signs you out everywhere and cannot be undone.",
      "Permanent data erasure is separate; our target is within 30 days.",
      "You can register again only after permanent erasure is complete.",
    ];
    assert.deepEqual(
      await studio.evaluate(
        "Array.from(document.querySelectorAll('#accountClosureConsequences li'), el => el.innerText)",
      ),
      consequences,
    );
    assert.equal(
      await studio.evaluate(
        "document.getElementById('accountClosureConsequences').getClientRects().length > 0",
      ),
      true,
    );
    await studio.evaluate(`document.getElementById("accountClosurePhrase").value="DELETE";
      document.getElementById("accountClosurePhrase").dispatchEvent(new Event("input",{bubbles:true}));
      document.getElementById("accountClosureSubmit").click()`);
    const expected = {
      pending: "Your account is closed. Closure confirmation is pending",
      unknown: "We could not confirm the outcome",
      confirmed: "Your account is closed. Permanent data erasure is pending",
      refused: "Your account was not closed",
      signed: "Your account is closed. Permanent data erasure is pending",
    }[scenario];
    await until(
      async () => (await closureState("accountClosureStatus")).includes(expected),
      "terminal closure outcome",
    );
    assert.equal(await studio.evaluate("document.activeElement.id"), "accountClosureStatus");
    if (scenario !== "refused") {
      await studio.evaluate(`window.dispatchEvent(new Event("focus"));
        document.getElementById("publicAccountRefresh").click();
        document.getElementById("publicAccountLogout").click();`);
      assert.equal(
        await studio.evaluate(`(() => {
          const $ = (id) => document.getElementById(id);
          return $("publicAccountDetails").hidden && !$("publicAccountDetails").textContent
            && $("publicAccountSignIn").hidden && $("publicAccountLogout").hidden
            && $("publicAccountRefresh").hidden;
        })()`),
        true,
      );
    }
    if (scenario !== "refused") await studio.evaluate("window.dispatchEvent(new Event('focus'))");
    assert.equal(
      await studio.evaluate(`(() => {
        const $ = (id) => document.getElementById(id);
        return !$("accountClosure").hidden && $("accountClosureStatus").getClientRects().length > 0
          && $("accountClosureBegin").hidden && $("accountClosureCancel").hidden
          && $("accountClosureSubmit").disabled;
      })()`),
      true,
    );
    await studio.evaluate(`document.getElementById("accountClosureSubmit").click();
      document.getElementById("accountClosureBegin").click();
      document.getElementById("accountClosureCancel").click()`);
    await pause(100);
    assert.equal(closureCalls, scenario === "signed" ? index : index + 1);
    const account = await db
      .prepare("SELECT active FROM auth_accounts WHERE id=?")
      .bind(accountId)
      .first();
    assert.equal(account.active, scenario === "refused" ? 1 : 0);
    const revoked = await db
      .prepare("SELECT revoked FROM auth_account_sessions WHERE digest=?")
      .bind(session)
      .first();
    assert.equal(revoked.revoked, scenario === "refused" ? 0 : 1);
    const queued = await db
      .prepare("SELECT 1 FROM public_account_erasure_queue WHERE account_id=?")
      .bind(accountId)
      .first();
    assert.equal(Boolean(queued), scenario !== "refused");
    if (scenario === "signed") {
      await checkDraft();
      assert.ok(
        await ledger
          .prepare("SELECT 1 FROM closure_restore_ledger WHERE account_id=?")
          .bind(accountId)
          .first(),
      );
      console.log(
        "PASS: separate signed verification tab, authoritative proof, preserved draft and independent closure receipt",
      );
    }
    if (scenario === "refused") {
      assert.equal(
        await studio.evaluate("document.getElementById('accountClosureRefresh').hidden"),
        false,
      );
      await studio.evaluate("document.getElementById('accountClosureRefresh').click()");
      await until(
        () => studio.evaluate("!document.getElementById('accountClosureConfirm').hidden"),
        "fresh closure status after refusal",
      );
      assert.equal(
        await studio.evaluate("document.getElementById('accountClosureSubmit').disabled"),
        true,
      );
    }
  }
  console.log(
    "PASS: mounted closure browser confirmed/pending/unknown/refused, focus and status recheck, actual local D1",
  );
  closureScenario = null;
  assert.ok(challengeLoads > 0, "synthetic provider must reach the loopback fixture");
  assert.deepEqual(unexpected, []);
  console.log(
    "PASS: public Google sign-in Chromium, signed provider stubs, local D1 account reuse/logout/cancel/replay, mode isolation and preserved Studio brief",
  );
} finally {
  for (const ws of sockets) ws.close();
  if (chrome) {
    const closed = new Promise((resolve) => chrome.once("close", resolve));
    chrome.kill();
    await closed;
  }
  server?.close();
  await mf.dispose();
  rmSync(root, { recursive: true, force: true });
}
