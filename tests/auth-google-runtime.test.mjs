import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { createGoogleRuntime } from "../src/auth/google-runtime.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import worker from "../src/worker.mjs";

const origin = "https://studio.example.invalid";
const now = 1800000000000;
const clientId = "123456789-fixture.apps.googleusercontent.com";
const secret = "fixture-secret";
const pilot = "p".repeat(40);
const subject = "synthetic-user";
const keys = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const jwk = {
  ...(await crypto.subtle.exportKey("jwk", keys.publicKey)),
  kid: "fixture",
  use: "sig",
};
const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
async function token(nonce, sub = subject) {
  const body =
    enc({ alg: "RS256", kid: jwk.kid, typ: "JWT" }) +
    "." +
    enc({
      iss: "https://accounts.google.com",
      aud: clientId,
      sub,
      nonce,
      iat: now / 1000 - 1,
      exp: now / 1000 + 300,
    });
  return (
    body +
    "." +
    Buffer.from(
      await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        keys.privateKey,
        new TextEncoder().encode(body),
      ),
    ).toString("base64url")
  );
}
const json = (value, extra = {}) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json", ...extra },
  });
const req = (path, options = {}) => new Request(origin + path, options);
const cookie = (response, name) =>
  response.headers
    .getSetCookie()
    .find((x) => x.startsWith(name + "="))
    ?.split(";")[0];
const post = (path, cookies = "", authorized = false) =>
  req(path, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      Cookie: cookies,
      ...(authorized ? { Authorization: "Bearer " + pilot } : {}),
    },
    body: "{}",
  });
test("controlled Google HTTP flow with real local D1 and synthetic signed Google tokens", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liveward-google-runtime-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "google-runtime",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "google-runtime" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  const sql = await readFile(
    new URL("../migrations/0007_google_auth_test.sql", import.meta.url),
    "utf8",
  );
  assert.equal(sql.trim(), googleAccountSchema.map((statement) => statement + ";").join("\n\n"));
  await db.batch(googleAccountSchema.map((statement) => db.prepare(statement)));
  const env = {
    DB: db,
    GOOGLE_AUTH_MODE: "test",
    GOOGLE_CLIENT_ID: clientId,
    GOOGLE_CLIENT_SECRET: secret,
    STUDIO_ORIGIN: origin,
    GOOGLE_TEST_SUBJECT: subject,
    PILOT_TOKEN: pilot,
  };
  let signedToken;
  let calls = 0;
  let duringExchange = null;
  let loseLoginAck = false;
  let droppedLoginDigest = null;
  const faultDb = {
    batch: (...args) => db.batch(...args),
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!sql.includes("INSERT INTO auth_login_write")) return statement;
      return {
        bind(...args) {
          const bound = statement.bind(...args);
          return {
            async all() {
              const result = await bound.all();
              if (loseLoginAck) {
                loseLoginAck = false;
                assert.equal(result.success, true);
                assert.equal(result.results?.length, 1);
                droppedLoginDigest = result.results[0].digest;
                throw Error("synthetic lost D1 acknowledgement after commit");
              }
              return result;
            },
          };
        },
      };
    },
  };
  const run = createGoogleRuntime(
    { ...env, DB: faultDb },
    {
      clock: () => now,
      fetchImpl: async (url) => {
        if (url === "https://oauth2.googleapis.com/token") {
          calls++;
          if (duringExchange) await duringExchange();
          return json({ id_token: signedToken, access_token: "not-persisted" });
        }
        assert.equal(url, "https://www.googleapis.com/oauth2/v3/certs");
        return json({ keys: [jwk] }, { "Cache-Control": "max-age=300" });
      },
    },
  );
  async function begin(session = "", sub = subject) {
    const response = await run(post("/api/auth/google/start", session, true));
    assert.equal(response.status, 200);
    const flow = cookie(response, "__Host-liveward_oauth");
    const url = new URL((await response.json()).authorizationUrl);
    assert.equal(url.origin, "https://accounts.google.com");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("redirect_uri"), origin + "/api/auth/google/callback");
    signedToken = await token(url.searchParams.get("nonce"), sub);
    const path =
      "/api/auth/google/callback?code=fixture-code&state=" + url.searchParams.get("state");
    return { path, flow, cookies: [session, flow].filter(Boolean).join("; ") };
  }
  const status = async (session) =>
    (await run(req("/api/auth/session", { headers: { Cookie: session } }))).json();
  await t.test("default off Worker routes never touch storage; public mode denied", async () => {
    for (const mode of [undefined, "off", "public"])
      assert.equal((await worker.fetch(req("/auth/test"), { GOOGLE_AUTH_MODE: mode })).status, 404);
    assert.equal((await run(post("/api/auth/google/start"))).status, 403);
    const page = await run(req("/auth/test"));
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Continue with Google/);
    assert.match(page.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  });
  await t.test(
    "tester tracking query is discarded; API and configuration checks stay strict",
    async () => {
      let d1 = 0;
      const noAccess = {
        prepare() {
          d1++;
          assert.fail("unexpected D1 read or write");
        },
        batch() {
          d1++;
          assert.fail("unexpected D1 write");
        },
      };
      let accesses = 0;
      const forbiddenFetch = async () => {
        accesses++;
        throw Error("unexpected provider call");
      };
      const checked = createGoogleRuntime({ ...env, DB: noAccess }, { fetchImpl: forbiddenFetch });
      const tracked = "/auth/test?utm_source=chatgpt&next=https%3A%2F%2Fevil.example";
      const landing = await checked(req(tracked));
      assert.equal(landing.status, 303);
      assert.equal(landing.headers.get("Location"), "/auth/test");
      assert.equal(landing.headers.get("Set-Cookie"), null);
      assert.equal(landing.headers.get("Referrer-Policy"), "no-referrer");
      assert.equal(await landing.text(), "");
      assert.equal((await checked(req(tracked, { method: "POST" }))).status, 400);
      assert.equal((await checked(req("/api/auth/session?utm_source=x"))).status, 400);
      assert.equal((await checked(post("/api/auth/google/start?x=1", "", true))).status, 400);
      assert.equal(
        (await checked(new Request("https://other.example.invalid" + tracked))).status,
        503,
      );
      for (const mode of [undefined, "off", "public"])
        assert.equal((await worker.fetch(req(tracked), { GOOGLE_AUTH_MODE: mode })).status, 404);
      for (const dup of [
        "/api/auth/google/callback?code=a&code=b&state=s",
        "/api/auth/google/callback?code=a&state=s&state=t",
      ]) {
        const denied = await checked(req(dup));
        assert.equal(denied.status, 303, dup);
        assert.equal(denied.headers.get("Location"), "/auth/test#signin-failed", dup);
      }
      for (const id of [
        "123456789-fix ture.apps.googleusercontent.com",
        " 123456789-fixture.apps.googleusercontent.com",
        "123456789-fixture.apps.googleusercontent.com ",
        "fixture-client",
        "123456789-fixture.apps.googleusercontent.com.evil.example",
      ]) {
        const malformed = createGoogleRuntime(
          { ...env, DB: noAccess, GOOGLE_CLIENT_ID: id },
          { fetchImpl: forbiddenFetch },
        );
        const denied = await malformed(post("/api/auth/google/start", "", true));
        assert.equal(denied.status, 503, JSON.stringify(id));
        assert.deepEqual(await denied.json(), { error: "unavailable" });
        assert.equal(denied.headers.get("Set-Cookie"), null);
      }
      assert.equal(accesses, 0, "no provider call");
      assert.equal(d1, 0, "no D1 access");
    },
  );
  let session;
  await t.test("first login, replay denied, no product capabilities", async () => {
    const flow = await begin();
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Location"), "/auth/test");
    session = cookie(response, "__Host-liveward_session");
    assert.ok(session);
    const value = await status(session);
    assert.equal(value.status, "authenticated");
    assert.equal(value.actor, "member");
    assert.ok(Object.values(value.capabilities).every((x) => x === false));
    const before = calls;
    const replay = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    assert.equal(cookie(replay, "__Host-liveward_session"), undefined);
    assert.equal(calls, before);
  });
  await t.test("returning account rotates session, logout revokes", async () => {
    const flow = await begin(session);
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    const next = cookie(response, "__Host-liveward_session");
    assert.ok(next);
    assert.notEqual(next, session);
    assert.equal((await status(session)).status, "anonymous");
    assert.equal((await status(next)).status, "authenticated");
    assert.equal((await run(post("/api/auth/logout", next))).status, 200);
    assert.equal((await status(next)).status, "anonymous");
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS count FROM auth_accounts").first()).count,
      1,
    );
  });
  await t.test("logout during token exchange prevents session resurrection", async () => {
    const flow = await begin();
    duringExchange = async () => {
      assert.equal((await run(post("/api/auth/logout", flow.cookies))).status, 200);
    };
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    duringExchange = null;
    assert.equal(cookie(response, "__Host-liveward_session"), undefined);
  });
  await t.test("prior session alone cancels a pending rotation", async () => {
    const first = await begin();
    const initial = await run(req(first.path, { headers: { Cookie: first.cookies } }));
    const prior = cookie(initial, "__Host-liveward_session");
    assert.ok(prior);
    const flow = await begin(prior);
    duringExchange = async () => {
      assert.equal((await run(post("/api/auth/logout", prior))).status, 200);
    };
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    duringExchange = null;
    assert.equal(cookie(response, "__Host-liveward_session"), undefined);
    assert.equal((await status(prior)).status, "anonymous");
  });
  await t.test("prior session alone revokes an already committed successor", async () => {
    const first = await begin();
    const initial = await run(req(first.path, { headers: { Cookie: first.cookies } }));
    const prior = cookie(initial, "__Host-liveward_session");
    assert.ok(prior);
    const flow = await begin(prior);
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    const successor = cookie(response, "__Host-liveward_session");
    assert.ok(successor);
    assert.equal((await status(successor)).status, "authenticated");
    assert.equal((await run(post("/api/auth/logout", prior))).status, 200);
    assert.equal((await status(successor)).status, "anonymous");
  });
  await t.test("failed rotation can be cancelled without revoking the prior session", async () => {
    const first = await begin();
    const initial = await run(req(first.path, { headers: { Cookie: first.cookies } }));
    const prior = cookie(initial, "__Host-liveward_session");
    assert.ok(prior);
    const flow = await begin(prior, "unapproved-subject");
    const failed = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    assert.equal(failed.headers.get("Location"), "/auth/test#signin-failed");
    assert.equal((await status(prior)).status, "authenticated");
    const cancelled = await run(post("/api/auth/google/cancel", flow.cookies));
    assert.equal(cancelled.status, 200);
    assert.equal(cookie(cancelled, "__Host-liveward_oauth"), "__Host-liveward_oauth=");
    assert.equal(cookie(cancelled, "__Host-liveward_session"), undefined);
    assert.equal((await status(prior)).status, "authenticated");
    const next = await begin(prior);
    assert.ok(next.flow);
    await run(post("/api/auth/google/cancel", next.cookies));
  });
  await t.test("cancel during exchange fences the attempted login", async () => {
    const flow = await begin();
    duringExchange = async () => {
      assert.equal((await run(post("/api/auth/google/cancel", flow.cookies))).status, 200);
    };
    const response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    duringExchange = null;
    assert.equal(cookie(response, "__Host-liveward_session"), undefined);
  });
  await t.test("cancel revokes a committed login with unknown acknowledgement", async () => {
    const flow = await begin();
    droppedLoginDigest = null;
    loseLoginAck = true;
    const logged = [];
    const warn = console.warn;
    console.warn = (...args) => logged.push(args);
    let response;
    try {
      response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    } finally {
      console.warn = warn;
    }
    // A failed session write logs the commit stage only.
    assert.deepEqual(logged, [["Liveward auth callback", "commit"]]);
    assert.equal(loseLoginAck, false);
    assert.ok(droppedLoginDigest);
    assert.equal(response.headers.get("Location"), "/auth/test#signin-failed");
    assert.equal(cookie(response, "__Host-liveward_session"), undefined);
    assert.equal(cookie(response, "__Host-liveward_oauth"), undefined);
    const linked = await db
      .prepare("SELECT phase,next_digest FROM auth_google_flows WHERE next_digest=?")
      .bind(droppedLoginDigest)
      .first();
    assert.equal(linked?.phase, 2);
    assert.equal(linked?.next_digest, droppedLoginDigest);
    const sessionRow = () =>
      db
        .prepare("SELECT revoked FROM auth_account_sessions WHERE digest=?")
        .bind(droppedLoginDigest)
        .first();
    assert.equal((await sessionRow()).revoked, 0);
    const cancelled = await run(post("/api/auth/google/cancel", flow.cookies));
    assert.equal(cancelled.status, 200);
    assert.equal(cookie(cancelled, "__Host-liveward_oauth"), "__Host-liveward_oauth=");
    assert.equal((await sessionRow()).revoked, 1);
    assert.equal(
      await db
        .prepare("SELECT phase FROM auth_google_flows WHERE next_digest=?")
        .bind(droppedLoginDigest)
        .first(),
      null,
    );
    const fresh = await begin();
    const freshResponse = await run(req(fresh.path, { headers: { Cookie: fresh.cookies } }));
    const next = cookie(freshResponse, "__Host-liveward_session");
    assert.ok(next);
    assert.equal((await status(next)).status, "authenticated");
    assert.equal((await run(post("/api/auth/logout", next))).status, 200);
  });
  await t.test("non-allowlisted subject and wrong browser never get a session", async () => {
    const flow = await begin("", "unapproved-subject");
    const wrong = await run(req(flow.path));
    assert.equal(cookie(wrong, "__Host-liveward_session"), undefined);
    // Controlled-mode diagnostics log one fixed stage word, nothing else.
    const logged = [];
    const warn = console.warn;
    console.warn = (...args) => logged.push(args);
    let response;
    try {
      response = await run(req(flow.path, { headers: { Cookie: flow.cookies } }));
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(logged, [["Liveward auth callback", "allowlist"]]);
    assert.equal(cookie(response, "__Host-liveward_session"), undefined);
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS count FROM auth_accounts").first()).count,
      1,
    );
  });
});
