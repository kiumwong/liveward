import assert from "node:assert/strict";
import test from "node:test";
import { createAccountQuotaHttp } from "../src/account-quota-http.mjs";
import { digestToken } from "../src/auth/session.mjs";

const origin = "https://studio.example.invalid";
const accountId = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const token = Buffer.alloc(32, 7).toString("base64url");
const sessionDigest = await digestToken(token);
const ref = "w1_" + "A".repeat(43);
const now = Date.parse("2026-12-21T14:00:00Z");
const snapshot = {
  status: "known",
  accountId,
  sessionDigest,
  observedAtMs: now,
  resetAtUtc: "2026-12-22T00:00:00.000Z",
  generateRemaining: 1,
  refineRemaining: 3,
  sharedAttemptsRemaining: 23,
  sharedComputeExhausted: false,
  inFlight: false,
};
const request = (headers = {}, method = "GET", path = "/api/workspace/quota") =>
  new Request(origin + path, {
    method,
    headers: {
      Cookie: "__Host-liveward_session=" + token,
      "X-Liveward-Account-Ref": ref,
      ...headers,
    },
  });
function fixture({
  result = snapshot,
  identity = "authenticated",
  delivery = true,
  mode = "test",
  clock = () => now,
  read,
} = {}) {
  let reads = 0,
    auths = 0,
    primary = 0;
  const handler = createAccountQuotaHttp({
    mode,
    studioOrigin: origin,
    clock,
    accountBinding: {
      async authorize(cookie, expected) {
        auths++;
        assert.equal(cookie, "__Host-liveward_session=" + token);
        assert.equal(expected, ref);
        return {
          status: identity,
          accountId,
          accountRef: ref,
          expiresAt: new Date(clock() + 3600000).toISOString(),
        };
      },
    },
    db: {
      withSession(mode) {
        assert.equal(mode, "first-primary");
        primary++;
        return {
          prepare: () => ({
            bind: (digest, id) => ({
              all: async () => ({
                success: true,
                results: delivery
                  ? [{ session_digest: digest, account_id: id, expires_at: clock() + 3600000 }]
                  : [],
              }),
            }),
          }),
        };
      },
    },
    readQuota: async (ctx) => {
      reads++;
      assert.deepEqual(ctx, { accountId, sessionDigest });
      assert(Object.isFrozen(ctx));
      return read ? read(ctx) : result;
    },
  });
  return { handler, counters: () => [reads, auths, primary] };
}
test("full authoritative quota snapshot exposes no actor ids or dispatch permission", async () => {
  const f = fixture(),
    r = await f.handler(request()),
    body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(body, {
    status: "known",
    known: true,
    observedAtMs: now,
    resetAtUtc: snapshot.resetAtUtc,
    generateCap: 2,
    generateRemaining: 1,
    refineCap: 3,
    refineRemaining: 3,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: 23,
    sharedComputeExhausted: false,
    inFlight: false,
    guestGenerationEnabled: false,
  });
  assert.deepEqual(f.counters(), [1, 1, 1]);
});
test("exhaustion and active state remain separate and no admission flag is invented", async () => {
  for (const change of [
    { generateRemaining: 0 },
    { refineRemaining: 0 },
    { sharedAttemptsRemaining: 0 },
    { sharedComputeExhausted: true },
    { inFlight: true },
  ]) {
    const body = await (
      await fixture({ result: { ...snapshot, ...change } }).handler(request())
    ).json();
    assert.equal(body.status, "known");
    for (const [key, value] of Object.entries(change)) assert.equal(body[key], value);
    assert(!Object.hasOwn(body, "canGenerate"));
    assert(!Object.hasOwn(body, "canRefine"));
  }
});
test("invalid, stale, wrong actor, inconsistent UTC or missing evidence never exposes counts", async () => {
  const invalid = [
    null,
    { status: "unknown" },
    { ...snapshot, accountId: other },
    { ...snapshot, sessionDigest: "another" },
    { ...snapshot, observedAtMs: now - 60001 },
    { ...snapshot, observedAtMs: now + 1 },
    { ...snapshot, resetAtUtc: "bad" },
    { ...snapshot, resetAtUtc: "2026-12-23T00:00:00.000Z" },
    { ...snapshot, generateRemaining: 3 },
    { ...snapshot, refineRemaining: -1 },
    { ...snapshot, refineRemaining: 1.5 },
    { ...snapshot, sharedAttemptsRemaining: 26 },
    { ...snapshot, generateRemaining: "1" },
    { ...snapshot, inFlight: null },
    { ...snapshot, sharedComputeExhausted: 0 },
  ];
  for (const result of invalid) {
    const r = await fixture({ result }).handler(request());
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { status: "unknown", known: false });
  }
  const beforeMidnight = Date.parse("2026-12-21T23:59:59Z"),
    after = beforeMidnight + 2000;
  const r = await fixture({
    result: { ...snapshot, observedAtMs: beforeMidnight },
    clock: () => after,
  }).handler(request());
  assert.equal(r.status, 503);
});
test("unauthenticated/malformed/cross-origin/ref mismatch cannot call quota projection", async () => {
  const inputs = [
    [request({ Cookie: "" }), 401],
    [
      request({
        Cookie: "__Host-liveward_session=" + token + "; __Host-liveward_session = " + token,
      }),
      401,
    ],
    [request({ "X-Liveward-Account-Ref": "" }), 409],
    [request({ Origin: "https://evil.example" }), 403],
    [request({ "Sec-Fetch-Site": "cross-site" }), 403],
    [request({ Authorization: "Bearer fake" }), 403],
    [request({}, "POST"), 405],
    [request({}, "GET", "/api/workspace/quota?account=x"), 403],
  ];
  for (const [req, status] of inputs) {
    const f = fixture(),
      r = await f.handler(req);
    assert.equal(r.status, status);
    assert.equal(f.counters()[0], 0);
    assert.equal((await r.json()).known, false);
  }
  const mismatch = fixture({ identity: "session_changed" }),
    r = await mismatch.handler(request());
  assert.equal(r.status, 409);
  assert.equal(mismatch.counters()[0], 0);
  const off = fixture({ mode: "production" });
  assert.equal((await off.handler(request())).status, 404);
});
test("post-read revocation and mutable displayed account context withhold snapshot", async () => {
  const revoked = fixture({ delivery: false });
  let r = await revoked.handler(request());
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { status: "session_changed", known: false });
  const req = request();
  const changed = fixture({
    read: async () => {
      req.headers.set("X-Liveward-Account-Ref", "w1_" + "B".repeat(43));
      return snapshot;
    },
  });
  r = await changed.handler(req);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).known, false);
});
test("projection exceptions/missing port fail without any balance", async () => {
  const broken = fixture({
    read: async () => {
      throw Error("unavailable");
    },
  });
  assert.deepEqual(await (await broken.handler(request())).json(), {
    status: "unknown",
    known: false,
  });
  const noPort = createAccountQuotaHttp({ mode: "test", studioOrigin: origin });
  assert.equal((await noPort(request())).status, 503);
});

const observationHeader = "X-Liveward-Quota-Request";
const serverTimeHeader = "X-Liveward-Quota-Server-Time";
const correlation = "12345678-1234-4234-8234-123456789abc";

test("correlated known snapshot proves a current request observation and server UTC; no body change", async () => {
  const f = fixture();
  const response = await f.handler(request({ [observationHeader]: correlation }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(observationHeader), correlation);
  assert.equal(response.headers.get(serverTimeHeader), String(now));
  assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  const body = await response.json();
  assert.equal(body.observedAtMs, now);
  assert.equal(Object.hasOwn(body, "correlation"), false);
  assert.deepEqual(f.counters(), [1, 1, 1]);
  const uncorrelated = await f.handler(request());
  assert.equal(uncorrelated.status, 200);
  assert.equal(uncorrelated.headers.has(observationHeader), false);
  assert.equal(uncorrelated.headers.has(serverTimeHeader), false);
});

test("old projection within usual freshness window cannot be stamped as a current request", async () => {
  const f = fixture({ result: { ...snapshot, observedAtMs: now - 1 } });
  const response = await f.handler(request({ [observationHeader]: correlation }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.has(observationHeader), false);
  assert.equal(response.headers.has(serverTimeHeader), false);
  assert.deepEqual(await response.json(), { status: "unknown", known: false });
});

test("malformed, duplicate or modified observation identifier never proves freshness", async () => {
  for (const value of ["", "not-a-uuid", correlation + ", " + correlation]) {
    const f = fixture();
    const response = await f.handler(request({ [observationHeader]: value }));
    assert.equal(response.status, 400);
    assert.equal(response.headers.has(observationHeader), false);
    assert.equal(f.counters()[0], 0);
  }
  const req = request({ [observationHeader]: correlation });
  const f = fixture({
    read: async () => {
      req.headers.set(observationHeader, "87654321-1234-4234-8234-123456789abc");
      return snapshot;
    },
  });
  const response = await f.handler(req);
  assert.equal(response.status, 409);
  assert.equal(response.headers.has(observationHeader), false);
  assert.equal(response.headers.has(serverTimeHeader), false);
});

test("non-authorized or failed response does not echo server observation proof", async () => {
  for (const f of [fixture({ delivery: false }), fixture({ result: null })]) {
    const response = await f.handler(request({ [observationHeader]: correlation }));
    assert.notEqual(response.status, 200);
    assert.equal(response.headers.has(observationHeader), false);
    assert.equal(response.headers.has(serverTimeHeader), false);
  }
});

test("founder projection exposes shared-only allowance without identifying account", async () => {
  const result = {
    ...snapshot,
    personalUnlimited: true,
    generateRemaining: 23,
    refineRemaining: 23,
  };
  const r = await fixture({ result }).handler(request());
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.generateCap, null);
  assert.equal(body.refineCap, null);
  assert.equal(body.generateRemaining, 23);
  assert.equal(body.refineRemaining, 23);
  assert.equal(body.sharedAttemptCap, 25);
  assert.equal(body.guestGenerationEnabled, false);
  assert.equal(Object.hasOwn(body, "accountId"), false);
  assert.equal(Object.hasOwn(body, "personalUnlimited"), false);
  assert.equal(
    (await fixture({ result: { ...result, generateRemaining: 24 } }).handler(request())).status,
    503,
  );
});
