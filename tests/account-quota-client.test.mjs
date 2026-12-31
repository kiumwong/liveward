import assert from "node:assert/strict";
import test from "node:test";
import { createAccountQuotaClient } from "../public/account-quota-client.mjs";

const NOW = Date.parse("2026-12-21T20:00:00.000Z");
const RESET = "2026-12-22T00:00:00.000Z";
const A = "w1_" + "a".repeat(43),
  B = "w1_" + "b".repeat(43);
const known = {
  status: "known",
  known: true,
  observedAtMs: NOW,
  resetAtUtc: RESET,
  generateCap: 2,
  generateRemaining: 1,
  refineCap: 3,
  refineRemaining: 2,
  sharedAttemptCap: 25,
  sharedAttemptsRemaining: 23,
  sharedComputeExhausted: false,
  inFlight: false,
  guestGenerationEnabled: false,
};
const UNKNOWN = { status: "unknown", known: false };
const json = (data, status = 200) => Response.json(data, { status });
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function fixture(fetch = () => json(known), options = {}) {
  let clock = NOW,
    identity = { status: "active", epoch: 1, accountRef: A, expiresAt: NOW + 5 * 3600000 };
  const calls = [];
  const client = createAccountQuotaClient({
    fetchFn: async (path, init) => {
      calls.push({ path, init });
      const response = await fetch(path, init);
      if (options.proof !== false && response.status === 200) {
        response.headers.set("X-Liveward-Quota-Request", init.headers["X-Liveward-Quota-Request"]);
        response.headers.set(
          "X-Liveward-Quota-Server-Time",
          String(options.serverClock?.() ?? clock),
        );
        response.headers.set("Cache-Control", "no-store, private");
      }
      return response;
    },
    getIdentity: () => identity,
    clock: () => clock,
    elapsedClock: options.elapsedClock ?? (() => clock),
  });
  return {
    client,
    calls,
    time: (t) => {
      clock = t;
    },
    identity: (i) => {
      identity = i;
    },
  };
}
test("read-only exact canonical request and verified separate counters", async () => {
  const f = fixture();
  assert.deepEqual(f.client.readView(), UNKNOWN);
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  assert.deepEqual(f.client.readView(), known);
  const { path, init } = f.calls[0];
  assert.equal(path, "/api/workspace/quota");
  assert.deepEqual(
    [init.method, init.credentials, init.cache, init.redirect, init.referrerPolicy],
    ["GET", "same-origin", "no-store", "error", "no-referrer"],
  );
  assert.deepEqual(Object.keys(init.headers).sort(), [
    "Accept",
    "X-Liveward-Account-Ref",
    "X-Liveward-Quota-Request",
  ]);
  assert.equal(init.headers["X-Liveward-Account-Ref"], A);
  assert.equal(init.headers.Accept, "application/json");
  assert.match(init.headers["X-Liveward-Quota-Request"], /^[0-9a-f-]{36}$/);
  assert.equal(Object.hasOwn(init, "body"), false);
  assert.equal(Object.hasOwn(f.client.readView(), "canGenerate"), false);
  assert.equal(Object.hasOwn(f.client.readView(), "guestRemaining"), false);
});
for (const [name, patch] of [
  ["legacy 5 generations", { generateCap: 5 }],
  ["legacy one guest", { guestGenerationEnabled: true }],
  ["wrong refine cap", { refineCap: 5 }],
  ["fractional", { generateRemaining: 1.5 }],
  ["negative", { refineRemaining: -1 }],
  ["over personal cap", { generateRemaining: 3 }],
  ["over refine cap", { refineRemaining: 4 }],
  ["over shared cap", { sharedAttemptsRemaining: 26 }],
  ["wrong shared cap", { sharedAttemptCap: 30 }],
  ["string count", { sharedAttemptsRemaining: "23" }],
  ["noninteger timestamp", { observedAtMs: NOW - 0.5 }],
  ["stale observation", { observedAtMs: NOW - 60_001 }],
  ["future observation", { observedAtMs: NOW + 1 }],
  ["invalid reset", { resetAtUtc: "tomorrow" }],
  ["elapsed reset", { resetAtUtc: "2026-12-21T00:00:00.000Z" }],
  ["wrong midnight", { resetAtUtc: "2026-12-23T00:00:00.000Z" }],
  ["noncanonical reset", { resetAtUtc: "2026-12-22T00:00:00Z" }],
  ["bad compute", { sharedComputeExhausted: "false" }],
  ["bad active", { inFlight: 0 }],
  ["unknown carrying counts", { known: false }],
  ["raw internal account", { accountId: "internal" }],
  ["synthetic permission", { canGenerate: true }],
  ["extra guest quota", { guestRemaining: 1 }],
]) {
  test(name + " fails unknown without exposing counts", async () => {
    const f = fixture(() => json({ ...known, ...patch }));
    assert.deepEqual(await f.client.refresh(), { status: "unknown" });
    assert.deepEqual(f.client.readView(), UNKNOWN);
  });
}
for (const data of [
  { ...known, generateRemaining: 0, refineRemaining: 3 },
  { ...known, generateRemaining: 2, refineRemaining: 0 },
  { ...known, sharedAttemptsRemaining: 0 },
  { ...known, sharedComputeExhausted: true },
  { ...known, inFlight: true },
]) {
  test("preserves independent authoritative zero/active/exhausted states", async () => {
    const f = fixture(() => json(data));
    assert.deepEqual(await f.client.refresh(), { status: "updated" });
    assert.deepEqual(f.client.readView(), data);
  });
}

for (const [name, status, data, expected] of [
  ["anonymous", 401, { status: "sign_in_required", known: false }, "sign_in_required"],
  ["changed", 409, { status: "session_changed", known: false }, "session_changed"],
  ["unknown", 503, UNKNOWN, "unknown"],
  [
    "malformed 401",
    401,
    { status: "sign_in_required", known: false, accountId: "private" },
    "unknown",
  ],
  ["wrong status", 503, known, "unknown"],
  [
    "missing field",
    200,
    Object.fromEntries(Object.entries(known).filter(([k]) => k !== "inFlight")),
    "unknown",
  ],
]) {
  test(name + " typed result; no retained quota", async () => {
    const f = fixture(() => json(data, status));
    assert.deepEqual(await f.client.refresh(), { status: expected });
    assert.deepEqual(f.client.readView(), UNKNOWN);
    assert.equal(f.calls.length, 1);
  });
}
test("malformed, oversized, non-JSON and lost replies remain unknown", async () => {
  for (const response of [
    () => new Response("{", { headers: { "Content-Type": "application/json" } }),
    () => new Response("x".repeat(4097), { headers: { "Content-Type": "application/json" } }),
    () => new Response(JSON.stringify(known), { headers: { "Content-Type": "text/html" } }),
    () => {
      throw Error("offline");
    },
  ]) {
    const f = fixture(response);
    assert.deepEqual(await f.client.refresh(), { status: "unknown" });
    assert.deepEqual(f.client.readView(), UNKNOWN);
    assert.equal(f.calls.length, 1);
  }
});
test("signed-out or expired account sends no network request", async () => {
  const f = fixture();
  f.identity({ status: "anonymous" });
  assert.deepEqual(await f.client.refresh(), { status: "sign_in_required" });
  assert.equal(f.calls.length, 0);
});
test("stale view disappears dynamically on clock, account, or lease change", async () => {
  const f = fixture();
  await f.client.refresh();
  assert.deepEqual(f.client.readView(), known);
  f.time(NOW + 60_001);
  assert.deepEqual(f.client.readView(), UNKNOWN);
  f.time(NOW);
  await f.client.refresh();
  f.identity({ status: "active", epoch: 2, accountRef: B, expiresAt: NOW + 1000 });
  assert.deepEqual(f.client.readView(), UNKNOWN);
});
test("UTC rollover invalidates a fresh earlier-day observation", async () => {
  const t = Date.parse(RESET) - 1;
  const f = fixture(() => json({ ...known, observedAtMs: t }));
  f.time(t);
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  f.time(t + 1);
  assert.deepEqual(f.client.readView(), UNKNOWN);
});
test("new refresh hides prior numbers; late prior response cannot overwrite latest", async () => {
  const slow = deferred();
  let n = 0;
  const current = { ...known, generateRemaining: 0 };
  const f = fixture(() => (++n === 1 ? json(known) : n === 2 ? slow.promise : json(current)));
  await f.client.refresh();
  assert.deepEqual(f.client.readView(), known);
  const old = f.client.refresh();
  assert.deepEqual(f.client.readView(), UNKNOWN);
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  slow.resolve(json(known));
  assert.deepEqual(await old, { status: "superseded" });
  assert.deepEqual(f.client.readView(), current);
});
test("account changed mid-read discards the prior owner's counts", async () => {
  const slow = deferred();
  const f = fixture(() => slow.promise);
  const pending = f.client.refresh();
  f.identity({ status: "active", epoch: 2, accountRef: B, expiresAt: NOW + 1000 });
  slow.resolve(json(known));
  assert.deepEqual(await pending, { status: "session_changed" });
  assert.deepEqual(f.client.readView(), UNKNOWN);
  assert.equal(f.calls.length, 1);
});
test("clear invalidates the held read and visible snapshot after mutation", async () => {
  const slow = deferred();
  let n = 0;
  const f = fixture(() => (++n === 1 ? json(known) : slow.promise));
  await f.client.refresh();
  const pending = f.client.refresh();
  f.client.clear();
  slow.resolve(json(known));
  assert.deepEqual(await pending, { status: "superseded" });
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

for (const skew of [-500, 61000, -5000]) {
  test(
    "stable device offset " + skew + "ms preserves fresh server-authoritative quota",
    async () => {
      let elapsed = 0;
      const f = fixture(() => json(known), { serverClock: () => NOW, elapsedClock: () => elapsed });
      f.time(NOW + skew);
      assert.deepEqual(await f.client.refresh(), { status: "updated" });
      assert.deepEqual(f.client.readView(), known);
      elapsed = 60001;
      f.time(NOW + skew + elapsed);
      assert.deepEqual(f.client.readView(), UNKNOWN);
    },
  );
}

test("midnight upper bound hides prior-day quota even when device clock is slow", async () => {
  const t = Date.parse(RESET) - 50;
  let elapsed = 0;
  const f = fixture(() => json({ ...known, observedAtMs: t }), {
    serverClock: () => t,
    elapsedClock: () => elapsed,
  });
  f.time(t - 5000);
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  elapsed = 50;
  f.time(t - 5000 + elapsed);
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("full observed round trip is counted conservatively at midnight", async () => {
  const t = Date.parse(RESET) - 10;
  let elapsed = 0;
  const held = deferred();
  const f = fixture(() => held.promise, { serverClock: () => t, elapsedClock: () => elapsed });
  f.time(t - 500);
  const pending = f.client.refresh();
  elapsed = 20;
  f.time(t - 500 + 20);
  held.resolve(json({ ...known, observedAtMs: t }));
  assert.deepEqual(await pending, { status: "unknown" });
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("absent, mismatched or cached observation proof stays unknown", async () => {
  for (const headers of [
    {},
    {
      "X-Liveward-Quota-Request": "12345678-1234-4234-8234-123456789abc",
      "X-Liveward-Quota-Server-Time": String(NOW),
      "Cache-Control": "no-store, private",
    },
    { "Cache-Control": "public,max-age=600" },
  ]) {
    const f = fixture(() => Response.json(known, { headers }), { proof: false });
    assert.deepEqual(await f.client.refresh(), { status: "unknown" });
    assert.deepEqual(f.client.readView(), UNKNOWN);
  }
});

test("wall jump or reversed elapsed clock invalidates and cannot revive a view", async () => {
  let elapsed = 10;
  const f = fixture(() => json(known), { serverClock: () => NOW, elapsedClock: () => elapsed });
  await f.client.refresh();
  f.time(NOW + 3000);
  assert.deepEqual(f.client.readView(), UNKNOWN);
  f.time(NOW);
  assert.deepEqual(f.client.readView(), UNKNOWN);
  await f.client.refresh();
  elapsed = 9;
  assert.deepEqual(f.client.readView(), UNKNOWN);
  elapsed = 10;
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("wall jump while read pending settles unknown without conflating identity", async () => {
  let elapsed = 0;
  const held = deferred();
  const f = fixture(() => held.promise, { serverClock: () => NOW, elapsedClock: () => elapsed });
  const pending = f.client.refresh();
  elapsed = 10;
  f.time(NOW + 5000);
  held.resolve(json(known));
  assert.deepEqual(await pending, { status: "unknown" });
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("prior response proof is not transferable to the next intentional read", async () => {
  let proof;
  const f = fixture(
    (path, init) => {
      proof ??= init.headers["X-Liveward-Quota-Request"];
      return Response.json(known, {
        headers: {
          "X-Liveward-Quota-Request": proof,
          "X-Liveward-Quota-Server-Time": String(NOW),
          "Cache-Control": "no-store, private",
        },
      });
    },
    { proof: false },
  );
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  assert.deepEqual(await f.client.refresh(), { status: "unknown" });
  assert.notEqual(
    f.calls[0].init.headers["X-Liveward-Quota-Request"],
    f.calls[1].init.headers["X-Liveward-Quota-Request"],
  );
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("quota timeout aborts held headers and late response cannot revive counts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const held = deferred();
  const f = fixture(() => held.promise);
  const pending = f.client.refresh();
  t.mock.timers.tick(10000);
  assert.deepEqual(await pending, { status: "unknown" });
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.calls.length, 1);
  held.resolve(json(known));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("quota deadline cancels a stalled body without awaiting cancel acknowledgment", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ready;
  let canceled = 0;
  const reading = new Promise((resolve) => {
    ready = resolve;
  });
  const f = fixture(
    () =>
      new Response(
        new ReadableStream({
          pull() {
            ready();
            return new Promise(() => {});
          },
          cancel() {
            canceled++;
            return new Promise(() => {});
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  );
  const pending = f.client.refresh();
  await reading;
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10000);
  assert.deepEqual(await pending, { status: "unknown" });
  assert.equal(canceled, 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.client.readView(), UNKNOWN);
});

test("a JSON escape in a key is decoded, so an escaped spelling is neither refused nor a way to hide a duplicate", async () => {
  const escaped = JSON.stringify(known).replace('"status"', '"\\u0073tatus"');
  const ok = fixture(
    () => new Response(escaped, { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  assert.deepEqual(await ok.client.refresh(), { status: "updated" });
  assert.deepEqual(ok.client.readView(), known);
  const dup = JSON.stringify(known).replace("{", '{"\\u0073tatus":"known",');
  const refused = fixture(
    () => new Response(dup, { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  assert.deepEqual(await refused.client.refresh(), { status: "unknown" });
});

test("shared-only verified quota is accepted but cannot survive identity change", async () => {
  const founder = {
    ...known,
    generateCap: null,
    refineCap: null,
    generateRemaining: 23,
    refineRemaining: 23,
  };
  const f = fixture(() => json(founder));
  assert.deepEqual(await f.client.refresh(), { status: "updated" });
  assert.deepEqual(f.client.readView(), founder);
  f.identity({ status: "active", epoch: 2, accountRef: B, expiresAt: NOW + 3600000 });
  assert.deepEqual(f.client.readView(), UNKNOWN);
  for (const corrupt of [
    { ...founder, refineCap: 3 },
    { ...founder, generateRemaining: 22 },
  ]) {
    const c = fixture(() => json(corrupt));
    await c.client.refresh();
    assert.deepEqual(c.client.readView(), UNKNOWN);
  }
});
