import test from "node:test";
import assert from "node:assert/strict";
import { createPublicGoogleStart } from "../src/auth/public-google-start.mjs";

const origin = "https://studio.example.invalid";
const intent = "fixture-challenge-0001";
const browserDigest = "A".repeat(43);
const tokenDigest = "B".repeat(43);
const now = 1800000000000;
const token = "synthetic-challenge-token";
function request(options = {}) {
  return new Request(options.url ?? origin + "/api/auth/google/public/start", {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      ...options.headers,
    },
    body: options.body ?? JSON.stringify({ intent, token }),
  });
}
function fixture(options = {}) {
  const calls = [];
  const run = createPublicGoogleStart({
    enabled: true,
    origin,
    clock: () => now,
    lookupChallenge: async (value) => {
      calls.push(["lookup", value]);
      return { mode: "public", intent, browserDigest, expiresAt: now + 1000 };
    },
    verifyChallenge: async (value) => {
      calls.push(["verify", value]);
      return { status: "verified", intent, tokenDigest, expiresAt: now + 2000 };
    },
    allocateFlow: async (value) => {
      calls.push(["allocate", value]);
      return true;
    },
    ...options,
  });
  return { run, calls };
}

test("default-off gate makes no provider or storage calls", async () => {
  const { run, calls } = fixture({ enabled: false });
  assert.deepEqual(await run(request(), browserDigest), { status: "disabled" });
  assert.deepEqual(calls, []);
});
test("rejects cross-origin, bearer, wrong path and absent browser binding before access", async () => {
  const { run, calls } = fixture();
  for (const input of [
    request({ headers: { Origin: "https://evil.invalid" } }),
    request({ headers: { "Sec-Fetch-Site": "cross-site" } }),
    request({ headers: { Authorization: "Bearer synthetic" } }),
    request({ url: origin + "/api/auth/google/public/start?next=evil" }),
    request({ url: origin + "/api/auth/google/start" }),
    request({ headers: { "X-Liveward-Mutation": "0" } }),
  ])
    assert.deepEqual(await run(input, browserDigest), { status: "denied" });
  assert.deepEqual(await run(request(), null), { status: "denied" });
  assert.deepEqual(calls, []);
});
test("rejects malformed, oversized and extra-field request bodies before access", async () => {
  const { run, calls } = fixture();
  for (const body of [
    "{",
    "x".repeat(4097),
    JSON.stringify({ intent, token, role: "founder" }),
    JSON.stringify({ intent, token: "x".repeat(2049) }),
  ])
    assert.deepEqual(await run(request({ body }), browserDigest), { status: "denied" });
  assert.deepEqual(calls, []);
});
test("requires current public challenge bound to this browser before verification", async () => {
  for (const invalid of [
    { mode: "test" },
    { browserDigest: "C".repeat(43) },
    { expiresAt: now },
    { intent: "another-challenge" },
  ]) {
    const { run, calls } = fixture({
      lookupChallenge: async () => ({
        mode: "public",
        browserDigest,
        intent,
        expiresAt: now + 1000,
        ...invalid,
      }),
    });
    assert.deepEqual(await run(request(), browserDigest), { status: "denied" });
    assert.deepEqual(calls, []);
  }
});
test("verified token passes only fixed mode, digest and bounded expiry to allocation", async () => {
  const { run, calls } = fixture();
  assert.deepEqual(await run(request(), browserDigest), { status: "allocated" });
  assert.deepEqual(
    calls.map(([name]) => name),
    ["lookup", "verify", "allocate"],
  );
  assert.deepEqual(calls[2][1], {
    mode: "public",
    browserDigest,
    challengeIntent: intent,
    tokenDigest,
    expiresAt: now + 1000,
    now,
  });
  assert.equal(JSON.stringify(calls[2]).includes(token), false);
});
test("denies wrong intent, invalid digest, expired proof and provider refusal", async () => {
  for (const invalid of [
    { status: "denied" },
    { intent: "another-challenge" },
    { tokenDigest: token },
    { expiresAt: now },
  ]) {
    const { run, calls } = fixture({
      verifyChallenge: async () => ({
        status: "verified",
        intent,
        tokenDigest,
        expiresAt: now + 1000,
        ...invalid,
      }),
    });
    assert.deepEqual(await run(request(), browserDigest), { status: "denied" });
    assert.deepEqual(
      calls.map(([name]) => name),
      ["lookup"],
    );
  }
});
test("provider delay past challenge expiry denies without allocating", async () => {
  let t = now;
  const { run, calls } = fixture({
    clock: () => t,
    verifyChallenge: async () => {
      t += 1000;
      return { status: "verified", intent, tokenDigest, expiresAt: t + 1000 };
    },
  });
  assert.deepEqual(await run(request(), browserDigest), { status: "denied" });
  assert.deepEqual(
    calls.map(([name]) => name),
    ["lookup"],
  );
});
test("ambiguous allocation never reports success or retries", async () => {
  let allocations = 0;
  const { run } = fixture({
    allocateFlow: async () => {
      allocations++;
      throw Error("synthetic lost acknowledgement");
    },
  });
  assert.deepEqual(await run(request(), browserDigest), { status: "unavailable" });
  assert.equal(allocations, 1);
  const unconfirmed = fixture({ allocateFlow: async () => ({ success: true }) });
  assert.deepEqual(await unconfirmed.run(request(), browserDigest), { status: "unavailable" });
});
