import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  createPublicGoogleChallenge,
  createGoogleChallengeVerifier,
} from "../src/auth/public-google-challenge.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
const origin = "https://studio.example";
const digestToken = async (t) => createHash("sha256").update(t).digest("base64url");
function fixture(options = {}) {
  const sql = new DatabaseSync(":memory:");
  for (const ddl of publicOAuthSchema) sql.exec(ddl);
  let lose = false;
  let calls = 0;
  const db = {
    prepare(q) {
      calls++;
      const s = sql.prepare(q);
      return {
        bind(...v) {
          return {
            async all() {
              const results = s.all(Object.fromEntries(v.map((x, i) => [String(i + 1), x])));
              if (lose) throw Error("ack");
              return { success: true, results };
            },
            async first() {
              return s.get(Object.fromEntries(v.map((x, i) => [String(i + 1), x]))) ?? null;
            },
          };
        },
      };
    },
  };
  const gate = createPublicGoogleChallenge({
    mode: "public",
    origin,
    siteKey: "dummy_test",
    db,
    policy: { windowMs: 600000, perBrowser: 2, globalStarts: 3 },
    digestToken,
    ...options,
  });
  const req = (cookie, extra = {}) =>
    new Request(origin + "/api/auth/google/public/challenge", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        ...(cookie ? { Cookie: cookie } : {}),
        ...extra,
      },
      body: "{}",
    });
  return { sql, gate, req, calls: () => calls, lose: () => (lose = true) };
}
const cookieOf = (r) => r.headers.get("set-cookie")?.split(";")[0];
test("disabled does not access database", async () => {
  const f = fixture({ mode: "test" });
  assert.equal((await f.gate.issue(f.req())).status, 404);
  assert.equal(f.calls(), 0);
});
test("cross-origin and bearer denied before database", async () => {
  const f = fixture();
  assert.equal(
    (await f.gate.issue(f.req(null, { Origin: "https://foreign.example" }))).status,
    403,
  );
  assert.equal((await f.gate.issue(f.req(null, { Authorization: "Bearer dummy" }))).status, 403);
  assert.equal(f.calls(), 0);
});
test("challenge is bound to server cookie and only public data is returned", async () => {
  const f = fixture();
  const r = await f.gate.issue(f.req());
  assert.equal(r.status, 200);
  const body = await r.json();
  const cookie = cookieOf(r);
  assert.match(r.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Lax/);
  assert.deepEqual(Object.keys(body).sort(), [
    "action",
    "expiresAt",
    "intent",
    "siteKey",
    "status",
  ]);
  const digest = await digestToken(cookie.split("=")[1]);
  assert.equal(
    (await f.gate.lookupChallenge({ intent: body.intent, browserDigest: digest, now: Date.now() }))
      .intent,
    body.intent,
  );
  assert.equal(
    await f.gate.lookupChallenge({
      intent: body.intent,
      browserDigest: await digestToken("other"),
      now: Date.now(),
    }),
    null,
  );
});
test("rolling per browser cap and same cookie retained", async () => {
  const f = fixture();
  const a = await f.gate.issue(f.req());
  const cookie = cookieOf(a);
  const b = await f.gate.issue(f.req(cookie));
  assert.equal(b.status, 200);
  assert.equal(cookieOf(b), cookie);
  assert.equal((await f.gate.issue(f.req(cookie))).status, 503);
});
test("global cap applies across new cookies", async () => {
  const f = fixture();
  for (let i = 0; i < 3; i++) assert.equal((await f.gate.issue(f.req())).status, 200);
  assert.equal((await f.gate.issue(f.req())).status, 503);
});
test("ambiguous write never returns cookie or challenge", async () => {
  const f = fixture();
  f.lose();
  const r = await f.gate.issue(f.req());
  assert.equal(r.status, 503);
  assert.equal(cookieOf(r), undefined);
  assert.deepEqual(await r.json(), { status: "unavailable" });
  assert.equal(f.sql.prepare("select count(*) n from public_oauth_challenges").get().n, 1);
});
test("malformed and existing account cookies refused", async () => {
  const f = fixture();
  assert.equal((await f.gate.issue(f.req("__Host-liveward_session=x"))).status, 409);
  assert.equal((await f.gate.issue(f.req("__Host-liveward_public_oauth=x"))).status, 409);
  assert.equal(f.calls(), 0);
});
test("expired challenges cannot be looked up", async () => {
  const f = fixture();
  const r = await f.gate.issue(f.req());
  const b = await r.json();
  const d = await digestToken(cookieOf(r).split("=")[1]);
  assert.equal(
    await f.gate.lookupChallenge({ intent: b.intent, browserDigest: d, now: b.expiresAt }),
    null,
  );
});

test("real verifier adapter binds action and intent and normalizes token digest", async () => {
  const token = "synthetic-token";
  const intent = "server-generated-intent-123456789";
  const now = Date.now();
  let calls = 0;
  const verify = createGoogleChallengeVerifier({
    mode: "public",
    origin,
    secret: "synthetic-secret",
    clock: () => now,
    fetchImpl: async (url, init) => {
      calls++;
      assert.equal(init.redirect, "manual");
      assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
      return Response.json({
        success: true,
        hostname: "studio.example",
        action: "google_signin",
        cdata: intent,
        challenge_ts: new Date(now - 1000).toISOString(),
      });
    },
  });
  assert.deepEqual(await verify({ token, intent }), {
    status: "verified",
    intent,
    tokenDigest: await digestToken(token),
    expiresAt: now + 299000,
  });
  assert.equal(calls, 1);
});
test("verifier rejects action mismatch and never calls provider outside public mode", async () => {
  const intent = "server-generated-intent-123456789";
  const now = Date.now();
  let calls = 0;
  const options = {
    origin,
    secret: "synthetic-secret",
    clock: () => now,
    fetchImpl: async () => {
      calls++;
      return Response.json({
        success: true,
        hostname: "studio.example",
        action: "publish",
        cdata: intent,
        challenge_ts: new Date(now).toISOString(),
      });
    },
  };
  assert.deepEqual(
    await createGoogleChallengeVerifier({ ...options, mode: "test" })({ token: "dummy", intent }),
    { status: "unavailable" },
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await createGoogleChallengeVerifier({ ...options, mode: "public" })({ token: "dummy", intent }),
    { status: "refused" },
  );
  assert.equal(calls, 1);
});
test("an active flow prevents challenge reissuance and lookup", async () => {
  const f = fixture();
  const r = await f.gate.issue(f.req());
  const b = await r.json();
  const cookie = cookieOf(r);
  const browser = await digestToken(cookie.split("=")[1]);
  const now = Date.now();
  f.sql
    .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,0)")
    .run(
      await digestToken("state"),
      b.intent,
      await digestToken("token"),
      browser,
      await digestToken("verifier"),
      await digestToken("nonce"),
      now,
      now + 599000,
    );
  assert.equal((await f.gate.issue(f.req(cookie))).status, 503);
  assert.equal(
    await f.gate.lookupChallenge({ intent: b.intent, browserDigest: browser, now }),
    null,
  );
});
