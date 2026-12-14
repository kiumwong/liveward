import test from "node:test";
import assert from "node:assert/strict";
import { verifyTurnstile } from "../src/auth/turnstile.mjs";

const now = Date.parse("2026-12-09T16:15:00Z");
const secret = "synthetic-secret";
const intent = "server-owned-intent-1234567890";
const token = "synthetic-challenge-token";
const context = {
  secret,
  intent,
  now,
  studioOrigin: "https://studio.example",
  action: "admission",
};
const good = {
  success: true,
  hostname: "studio.example",
  action: "admission",
  cdata: intent,
  challenge_ts: new Date(now - 1000).toISOString(),
};
const withResponse = (value) => ({ ...context, fetch: async () => Response.json(value) });

test("fixed HTTPS endpoint, bound intent, bounded transport, digest-only evidence", async () => {
  let calls = 0;
  const result = await verifyTurnstile(token, {
    ...context,
    fetch: async (url, init) => {
      calls++;
      assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      assert.deepEqual(JSON.parse(init.body), { secret, response: token });
      return Response.json(good);
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "verified");
  assert.equal(result.intent, intent);
  assert.match(result.digest, /^[0-9a-f]{64}$/);
  assert.equal(result.expiresAt, now + 299000);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|synthetic-challenge-token/);
});

test("invalid token and untrusted/missing server config refuse without network", async () => {
  let calls = 0;
  const fetch = async () => {
    calls++;
    throw Error("unexpected");
  };
  for (const bad of [null, "", "a b", "a".repeat(2049)]) {
    assert.deepEqual(await verifyTurnstile(bad, { ...context, fetch }), { status: "refused" });
  }
  for (const bad of [
    { secret: "" },
    { studioOrigin: "http://studio.example" },
    { studioOrigin: "https://studio.example/path" },
    { intent: "short" },
    { action: "bad action" },
    { now: NaN },
  ]) {
    assert.deepEqual(await verifyTurnstile(token, { ...context, ...bad, fetch }), {
      status: "unavailable",
    });
  }
  assert.equal(calls, 0);
});

test("provider refusals, host/action/intent mismatches and stale/future timestamps fail closed", async () => {
  for (const changed of [
    { success: false },
    { hostname: "other.example" },
    { action: "publish" },
    { cdata: "another-intent" },
    { challenge_ts: new Date(now - 300000).toISOString() },
    { challenge_ts: new Date(now + 10001).toISOString() },
    { challenge_ts: "bad" },
  ]) {
    assert.deepEqual(await verifyTurnstile(token, withResponse({ ...good, ...changed })), {
      status: "refused",
    });
  }
  assert.deepEqual(await verifyTurnstile(token, withResponse({ ...good, success: "true" })), {
    status: "unavailable",
  });
});

test("provider failure, invalid JSON and oversized streaming body are unavailable, not permits", async () => {
  for (const reply of [
    () => new Response("bad", { status: 429 }),
    () => new Response("{bad"),
    () => new Response("x".repeat(8193)),
    () => new Response("x", { headers: { "content-length": "99999" } }),
    () => {
      throw Error(secret + token);
    },
  ]) {
    let calls = 0;
    const result = await verifyTurnstile(token, {
      ...context,
      fetch: async () => {
        calls++;
        return reply();
      },
    });
    assert.deepEqual(result, { status: "unavailable" });
    assert.equal(calls, 1);
  }
});

test("two positive responses for same token return same digest, never an operation permit", async () => {
  const a = await verifyTurnstile(token, withResponse(good));
  const b = await verifyTurnstile(token, withResponse(good));
  assert.equal(a.status, "verified");
  assert.deepEqual(a, b);
  // Canonical D1 must consume this digest/intent once even if the provider
  // returns duplicate successes. This stateless module grants no permit.
});

test("redirects and provider configuration failures are unavailable", async () => {
  assert.deepEqual(
    await verifyTurnstile(token, {
      ...context,
      fetch: async () => Response.redirect("https://other.example", 302),
    }),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await verifyTurnstile(
      token,
      withResponse({ success: false, "error-codes": ["internal-error"] }),
    ),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await verifyTurnstile(
      token,
      withResponse({ success: false, "error-codes": ["timeout-or-duplicate"] }),
    ),
    { status: "refused" },
  );
});
