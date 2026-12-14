import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createAuthDispatcher } from "../src/auth/public-google-runtime.mjs";
import { createGoogleIntent } from "../src/auth/google-identity.mjs";
import { createGoogleCallback } from "../src/auth/google-callback.mjs";
import { digestToken, issueSession } from "../src/auth/session.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
const origin = "https://studio.example";
const challengePath = "/api/auth/google/public/challenge";
const startPath = "/api/auth/google/public/start";
const callback = "/api/auth/google/callback";
const session = "/api/auth/session";
const logout = "/api/auth/logout";
const cancel = "/api/auth/google/cancel";
function fixture({ googleProvider = null } = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT; CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;",
  );
  for (const ddl of [...publicOAuthSchema, ...publicCallbackSchema]) sql.exec(ddl);
  let calls = 0,
    provider = 0,
    controlled = 0,
    loseCommit = false;
  const db = {
    prepare(q) {
      calls++;
      const s = sql.prepare(q);
      return {
        bind(...args) {
          const v = Object.fromEntries(args.map((x, i) => [String(i + 1), x]));
          return {
            async all() {
              const results = s.all(v);
              if (loseCommit && q.includes("INSERT INTO public_oauth_login_write"))
                throw Error("lost ack");
              return { success: true, results };
            },
            async first() {
              return s.get(v) ?? null;
            },
            run() {
              s.run(v);
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const result = stmts.map((s) => s.run());
        sql.exec("COMMIT");
        return result;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const env = {
    DB: db,
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    STUDIO_ORIGIN: origin,
    GOOGLE_CLIENT_ID: "123-test.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "fixture",
    TURNSTILE_SECRET_KEY: "fixture",
    TURNSTILE_SITE_KEY: "test_key",
    PUBLIC_OAUTH_WINDOW_MS: "600000",
    PUBLIC_OAUTH_PER_BROWSER: "4",
    PUBLIC_OAUTH_GLOBAL_STARTS: "10",
    PUBLIC_OAUTH_ACTIVE_GLOBAL: "4",
    PUBLIC_OAUTH_CHALLENGE_PER_BROWSER: "4",
    PUBLIC_OAUTH_CHALLENGE_GLOBAL: "10",
  };
  const fixedClock = Math.floor(Date.now() / 1000) * 1000 - 1000;
  const clock = () => (googleProvider ? fixedClock : Math.floor(Date.now() / 1000) * 1000 - 1000);
  const deps = {
    clock,
    digestToken,
    issueSession,
    createGoogleIntent,
    createGoogleRuntime: () => async () => {
      controlled++;
      return Response.json({ status: "controlled" });
    },
    createGoogleCallback:
      ({ consumeIntent }) =>
      async ({ state, code, sessionDigest, handoffId }) => {
        const intent = await consumeIntent({
          state,
          sessionDigest,
          handoffId,
          now: clock() / 1000,
        });
        return intent && code === "fixture-code"
          ? {
              status: "identity_verified",
              identity: { issuer: "https://accounts.google.com", subject: "fixture-account" },
              sessionDigest,
              handoffId,
            }
          : { status: "restart_required" };
      },
    fetchImpl: async (url, init) => {
      provider++;
      if (googleProvider && url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
        return googleProvider(url, init, clock() / 1000);
      }
      assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
      const body = JSON.parse(init.body);
      return Response.json({
        success: true,
        hostname: "studio.example",
        action: "google_signin",
        cdata: body.response,
        challenge_ts: new Date(clock() - 1000).toISOString(),
      });
    },
  };
  if (googleProvider) deps.createGoogleCallback = createGoogleCallback;
  const call = (path, { cookie, method = "GET", body = {}, headers = {}, over = {} } = {}) =>
    createAuthDispatcher(
      { ...env, ...over },
      deps,
    )(
      new Request(origin + path, {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(method === "POST"
            ? { Origin: origin, "Content-Type": "application/json", "X-Liveward-Mutation": "1" }
            : {}),
          ...headers,
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      }),
    );
  return {
    sql,
    call,
    calls: () => calls,
    provider: () => provider,
    controlled: () => controlled,
    loseCommit: () => {
      loseCommit = true;
    },
  };
}
const run = (name, fn) =>
  test(name, async () => {
    const f = fixture();
    try {
      await fn(f);
    } finally {
      f.sql.close();
    }
  });
const cookieOf = (r) => r.headers.getSetCookie()[0]?.split(";")[0];
async function start(f) {
  const c = await f.call(challengePath, { method: "POST" });
  assert.equal(c.status, 200);
  const challenge = await c.json();
  const cookie = cookieOf(c);
  const r = await f.call(startPath, {
    method: "POST",
    cookie,
    body: { intent: challenge.intent, token: challenge.intent },
  });
  assert.equal(r.status, 200, await r.clone().text());
  const url = new URL((await r.json()).authorizationUrl);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("redirect_uri"), origin + callback);
  return {
    cookie,
    url,
    path: callback + "?code=fixture-code&state=" + url.searchParams.get("state"),
  };
}
run("default off and exclusive test dispatch", async (f) => {
  assert.equal(
    (await f.call(challengePath, { method: "POST", over: { GOOGLE_AUTH_MODE: "test" } })).status,
    404,
  );
  assert.equal((await f.call(session, { over: { GOOGLE_AUTH_MODE: "test" } })).status, 200);
  assert.equal(f.controlled(), 1);
  assert.equal(
    (await f.call(startPath, { method: "POST", over: { PUBLIC_GOOGLE_AUTH_ENABLED: "false" } }))
      .status,
    404,
  );
  assert.equal(await f.call("/unrelated"), null);
  assert.equal(f.calls(), 0);
});
run("missing policy or provider config fails before DB writes", async (f) => {
  assert.equal(
    (
      await f.call(challengePath, {
        method: "POST",
        over: { PUBLIC_OAUTH_GLOBAL_STARTS: undefined },
      })
    ).status,
    503,
  );
  assert.equal(
    (await f.call(challengePath, { method: "POST", over: { TURNSTILE_SECRET_KEY: undefined } }))
      .status,
    503,
  );
  assert.equal(f.calls(), 0);
});
run("public mode cannot access controlled login or tester", async (f) => {
  assert.equal((await f.call("/auth/test")).status, 404);
  assert.equal((await f.call("/api/auth/google/start", { method: "POST" })).status, 404);
  assert.equal(f.controlled(), 0);
});
run("start denies missing cookie and cross-origin before provider", async (f) => {
  assert.equal((await f.call(startPath, { method: "POST" })).status, 409);
  assert.equal(
    (await f.call(startPath, { method: "POST", headers: { Origin: "https://other.example" } }))
      .status,
    403,
  );
  assert.equal(f.provider(), 0);
  assert.equal(f.calls(), 0);
});
run("challenge to start to callback to session and logout", async (f) => {
  const a = await start(f);
  const r = await f.call(a.path, { cookie: a.cookie });
  assert.equal(r.headers.get("Location"), "/sign-in.html#complete");
  const cookie = cookieOf(r);
  assert.match(cookie, /^__Host-liveward_session=/);
  const status = await (await f.call(session, { cookie })).json();
  assert.equal(status.status, "authenticated");
  assert.ok(Object.values(status.capabilities).every((x) => !x));
  assert.equal((await f.call(logout, { method: "POST", cookie })).status, 200);
  assert.equal((await (await f.call(session, { cookie })).json()).status, "anonymous");
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
});
run("returning login reuses account; callback replay denied", async (f) => {
  let a = await start(f);
  let r = await f.call(a.path, { cookie: a.cookie });
  assert.equal(r.headers.get("Location"), "/sign-in.html#complete");
  assert.equal(
    (await f.call(a.path, { cookie: a.cookie })).headers.get("Location"),
    "/sign-in.html#signin-failed",
  );
  await f.call(logout, { method: "POST", cookie: cookieOf(r) });
  a = await start(f);
  r = await f.call(a.path, { cookie: a.cookie });
  assert.equal(r.headers.get("Location"), "/sign-in.html#complete");
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
});
run("cancel blocks callback", async (f) => {
  const a = await start(f);
  assert.equal((await f.call(cancel, { method: "POST", cookie: a.cookie })).status, 200);
  const r = await f.call(a.path, { cookie: a.cookie });
  assert.equal(r.headers.get("Location"), "/sign-in.html#signin-failed");
  assert.equal(r.headers.getSetCookie().length, 0);
});
run("lost commit acknowledgement does not issue session cookie", async (f) => {
  const a = await start(f);
  f.loseCommit();
  const r = await f.call(a.path, { cookie: a.cookie });
  assert.equal(r.headers.get("Location"), "/sign-in.html#signin-failed");
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_account_sessions").get().n, 1);
  assert.equal((await f.call(cancel, { method: "POST", cookie: a.cookie })).status, 200);
  assert.equal(f.sql.prepare("SELECT revoked FROM auth_account_sessions").get().revoked, 1);
});

const publicPrefix = "/api/auth/google/public/";
run("public status and aliases never fall through to controlled mode", async (f) => {
  for (const mode of ["test", "off", "public"]) {
    const over = { GOOGLE_AUTH_MODE: mode, PUBLIC_GOOGLE_AUTH_ENABLED: "false" };
    for (const [name, method] of [
      ["status", "GET"],
      ["session", "GET"],
      ["logout", "POST"],
      ["cancel", "POST"],
    ]) {
      assert.equal((await f.call(publicPrefix + name, { method, over })).status, 404);
    }
  }
  assert.equal(f.controlled(), 0);
  assert.equal(f.calls(), 0);
});
run("public status rejects cross-origin, query, bearer and missing configuration", async (f) => {
  const path = publicPrefix + "status";
  assert.deepEqual(await (await f.call(path)).json(), { status: "available" });
  assert.equal(
    (await f.call(path, { headers: { Origin: "https://foreign.example" } })).status,
    403,
  );
  assert.equal((await f.call(path, { headers: { Authorization: "Bearer fixture" } })).status, 403);
  assert.equal((await f.call(path + "?x=1")).status, 403);
  assert.equal((await f.call(path, { method: "POST" })).status, 405);
  assert.equal((await f.call(path, { over: { TURNSTILE_SECRET_KEY: undefined } })).status, 503);
  assert.equal(f.calls(), 0);
  assert.equal(f.provider(), 0);
});
run(
  "Studio public-only session and logout endpoints work and remain fenced after switch",
  async (f) => {
    const a = await start(f);
    const r = await f.call(a.path, { cookie: a.cookie });
    const cookie = cookieOf(r);
    assert.equal(r.headers.get("Location"), "/sign-in.html#complete");
    assert.equal(
      (await (await f.call(publicPrefix + "session", { cookie })).json()).status,
      "authenticated",
    );
    assert.equal(
      (await f.call(publicPrefix + "session", { cookie, over: { GOOGLE_AUTH_MODE: "test" } }))
        .status,
      404,
    );
    assert.equal((await f.call(publicPrefix + "logout", { method: "POST", cookie })).status, 200);
    assert.equal(
      (await (await f.call(publicPrefix + "session", { cookie })).json()).status,
      "anonymous",
    );
  },
);
run("Studio public cancellation alias fences the callback", async (f) => {
  const a = await start(f);
  assert.equal(
    (await f.call(publicPrefix + "cancel", { method: "POST", cookie: a.cookie })).status,
    200,
  );
  assert.equal(
    (await f.call(a.path, { cookie: a.cookie })).headers.get("Location"),
    "/sign-in.html#signin-failed",
  );
});

run("malformed cookie names cannot bypass public auth boundaries", async (f) => {
  const accountName = "__Host-liveward_session";
  const flowName = "__Host-liveward_public_oauth";
  const malformedChallenge = await f.call(challengePath, { method: "POST", cookie: accountName });
  assert.equal(malformedChallenge.status, 409);
  const a = await start(f);
  const malformedStart = await f.call(startPath, {
    method: "POST",
    cookie: a.cookie + "; " + flowName,
  });
  assert.equal(malformedStart.status, 409);
  const denied = await f.call(a.path, { cookie: a.cookie + "; " + accountName });
  assert.equal(denied.headers.get("Location"), "/sign-in.html#signin-failed");
  assert.equal(denied.headers.getSetCookie().length, 0);
  const accepted = await f.call(a.path, { cookie: a.cookie });
  const cookie = cookieOf(accepted);
  assert.match(cookie, /^__Host-liveward_session=/);
  assert.equal((await f.call(session, { cookie: cookie + "; " + accountName })).status, 503);
  const malformedLogout = await f.call(logout, {
    method: "POST",
    cookie: cookie + "; " + accountName,
  });
  assert.equal(malformedLogout.status, 503);
  assert.equal((await (await f.call(session, { cookie })).json()).status, "authenticated");
});

test("public callback verifies signed identity and PKCE before login", async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const key = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    kid: "public-fixture-key",
    use: "sig",
  };
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let intent, invalid;
  let exchanges = 0;
  const googleProvider = async (url, init, now) => {
    assert.equal(init.redirect, "manual");
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [key] }, { headers: { "Cache-Control": "max-age=300" } });
    }
    assert.equal(url, "https://oauth2.googleapis.com/token");
    exchanges++;
    assert.equal(init.body.get("code"), "fixture-code");
    assert.equal(init.body.get("redirect_uri"), origin + callback);
    const verifier = init.body.get("code_verifier");
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    assert.equal(
      Buffer.from(hash).toString("base64url"),
      intent.searchParams.get("code_challenge"),
    );
    const claims = {
      iss: "https://accounts.google.com",
      aud: "123-test.apps.googleusercontent.com",
      sub: "signed-public-fixture",
      email: "alex@example.invalid",
      email_verified: true,
      name: "Alex Example",
      given_name: "Alex",
      family_name: "Example",
      picture: "https://lh3.googleusercontent.com/fixture",
      hd: "example.invalid",
      locale: "en-US",
      nonce: invalid === "nonce" ? "wrong-nonce" : intent.searchParams.get("nonce"),
      iat: now - 1,
      exp: now + 300,
    };
    if (invalid === "audience") claims.aud = "wrong-client";
    const payload = enc({ alg: "RS256", kid: key.kid, typ: "JWT" }) + "." + enc(claims);
    const bytes = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(payload),
    );
    const signature = new Uint8Array(bytes);
    if (invalid === "signature") signature[0] ^= 1;
    const idToken = payload + "." + Buffer.from(signature).toString("base64url");
    return Response.json({ id_token: idToken, access_token: "never-return-or-store" });
  };
  const f = fixture({ googleProvider });
  try {
    for (const fault of ["nonce", "audience", "signature", null, null]) {
      invalid = fault;
      const attempt = await start(f);
      intent = attempt.url;
      assert.equal(intent.searchParams.get("scope"), "openid email profile");
      const r = await f.call(attempt.path, { cookie: attempt.cookie });
      if (fault) {
        assert.equal(r.headers.get("Location"), "/sign-in.html#signin-failed");
        assert.equal(r.headers.getSetCookie().length, 0);
        assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 0);
        assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 0);
        await f.call(cancel, { method: "POST", cookie: attempt.cookie });
        continue;
      }
      assert.equal(r.headers.get("Location"), "/sign-in.html#complete");
      const cookie = cookieOf(r);
      const state = await (await f.call(session, { cookie })).json();
      assert.equal(state.status, "authenticated");
      assert.ok(Object.values(state.capabilities).every((value) => !value));
      assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
      const row = f.sql.prepare("SELECT profile_json FROM auth_google_profiles").get();
      assert.deepEqual(JSON.parse(row.profile_json), {
        email: "alex@example.invalid",
        email_verified: true,
        name: "Alex Example",
        given_name: "Alex",
        family_name: "Example",
        picture: "https://lh3.googleusercontent.com/fixture",
        hd: "example.invalid",
        locale: "en-US",
      });
      assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 1);
      const replay = await f.call(attempt.path, { cookie: attempt.cookie });
      assert.equal(replay.headers.getSetCookie().length, 0);
      assert.equal((await f.call(logout, { method: "POST", cookie })).status, 200);
      assert.equal((await (await f.call(session, { cookie })).json()).status, "anonymous");
    }
    assert.equal(exchanges, 5);
    assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_account_sessions").get().n, 2);
  } finally {
    f.sql.close();
  }
});
