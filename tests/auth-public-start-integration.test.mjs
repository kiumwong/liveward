import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { createPublicGoogleStartIntegration } from "../src/auth/public-google-start-integration.mjs";
const origin = "https://studio.example.invalid";
const now = Math.floor(Date.now() / 1000) * 1000;
const tok = (n) => Buffer.alloc(32, n).toString("base64url");
const digestState = async (state) => createHash("sha256").update(state).digest("base64url");
const browserDigest = tok(1);
const challenge = "fixture-challenge-0001";
const clientId = "12345-fixture.apps.googleusercontent.com";
const context = { browserDigest, hasAccountCookie: false };
const req = (headers = {}) =>
  new Request(origin + "/api/auth/google/public/start", {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      ...headers,
    },
    body: JSON.stringify({ intent: challenge, token: "synthetic-proof" }),
  });
function fixture(options = {}) {
  const sql = new DatabaseSync(":memory:");
  for (const statement of publicOAuthSchema) sql.exec(statement);
  sql
    .prepare(
      "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
    )
    .run(challenge, browserDigest, now - 1, now + 100000);
  const db = {
    prepare(statement) {
      return {
        bind(...values) {
          return {
            async all() {
              const results = sql
                .prepare(statement)
                .all(Object.fromEntries(values.map((v, i) => [String(i + 1), v])));
              if (options.lost) throw Error("lost acknowledgement");
              return { success: true, results };
            },
          };
        },
      };
    },
  };
  let verified = 0;
  let generated = 0;
  const run = createPublicGoogleStartIntegration({
    enabled: true,
    origin,
    clientId,
    clock: () => now,
    db,
    policy: { windowMs: 600000, perBrowser: 2, globalStarts: 3, activeGlobal: 2 },
    lookupChallenge: async () => ({
      mode: "public",
      intent: challenge,
      browserDigest,
      expiresAt: now + 100000,
    }),
    verifyChallenge: async () => {
      verified++;
      return { status: "verified", intent: challenge, tokenDigest: tok(2), expiresAt: now + 50000 };
    },
    createIntent: async () => {
      generated++;
      const verifier = tok(4);
      return {
        state: tok(3),
        nonce: tok(5),
        verifier,
        challenge: await digestState(verifier),
        challengeMethod: "S256",
        expiresAt: now / 1000 + 600,
      };
    },
    digestState,
    ...options.config,
  });
  return {
    run,
    sql,
    count: () => sql.prepare("SELECT COUNT(*) AS n FROM public_oauth_flows").get().n,
    verified: () => verified,
    generated: () => generated,
  };
}
const run = (name, fn, options) =>
  test(name, async () => {
    const f = fixture(options);
    try {
      await fn(f);
    } finally {
      f.sql.close();
    }
  });
run(
  "authorization URL matches committed flow and excludes verifier and raw bot token",
  async (f) => {
    const response = await f.run(req(), context);
    assert.equal(response.status, "allocated");
    const u = new URL(response.authorizationUrl);
    assert.equal(u.origin, "https://accounts.google.com");
    assert.equal(u.pathname, "/o/oauth2/v2/auth");
    const row = f.sql.prepare("SELECT * FROM public_oauth_flows").get();
    assert.equal(row.state_digest, await digestState(u.searchParams.get("state")));
    assert.equal(row.nonce, u.searchParams.get("nonce"));
    assert.equal(await digestState(row.verifier), u.searchParams.get("code_challenge"));
    assert.equal(u.searchParams.get("redirect_uri"), origin + "/api/auth/google/callback");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("scope"), "openid email profile");
    assert.equal(u.href.includes(row.verifier), false);
    assert.equal(u.href.includes("synthetic-proof"), false);
    assert.equal(f.count(), 1);
  },
);
run("replay gives no URL and no second flow", async (f) => {
  assert.equal((await f.run(req(), context)).status, "allocated");
  assert.deepEqual(await f.run(req(), context), { status: "unavailable" });
  assert.equal(f.count(), 1);
});
run(
  "unknown committed acknowledgement gives no URL",
  async (f) => {
    assert.deepEqual(await f.run(req(), context), { status: "unavailable" });
    assert.equal(f.count(), 1);
  },
  { lost: true },
);
run(
  "disabled gate does not verify or allocate",
  async (f) => {
    assert.deepEqual(await f.run(req(), context), { status: "disabled" });
    assert.equal(f.verified(), 0);
    assert.equal(f.count(), 0);
  },
  { config: { enabled: false } },
);
run("existing or unknown account-cookie context is denied before verification", async (f) => {
  for (const c of [{ browserDigest, hasAccountCookie: true }, { browserDigest }, null])
    assert.deepEqual(await f.run(req(), c), { status: "denied" });
  assert.equal(f.verified(), 0);
  assert.equal(f.generated(), 0);
  assert.equal(f.count(), 0);
});
run("foreign origin denied before verification or intent generation", async (f) => {
  assert.deepEqual(await f.run(req({ Origin: "https://foreign.invalid" }), context), {
    status: "denied",
  });
  assert.equal(f.verified(), 0);
  assert.equal(f.generated(), 0);
  assert.equal(f.count(), 0);
});
run(
  "invalid client ID fails closed",
  async (f) => {
    assert.deepEqual(await f.run(req(), context), { status: "unavailable" });
    assert.equal(f.verified(), 0);
    assert.equal(f.count(), 0);
  },
  { config: { clientId: "bad" } },
);
