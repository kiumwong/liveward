import { test } from "node:test";
import assert from "node:assert/strict";
import { createCreationContract, createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

const view = {
  status: "known",
  known: true,
  generateCap: 2,
  generateRemaining: 2,
  refineCap: 3,
  refineRemaining: 3,
  sharedAttemptCap: 25,
  sharedAttemptsRemaining: 23,
  sharedComputeExhausted: false,
  inFlight: false,
  guestGenerationEnabled: false,
  resetAtUtc: "2026-12-27T00:00:00.000Z",
  observedAtMs: Date.parse("2026-12-26T13:00:00Z"),
};

function adapterWithGatedReads() {
  const gates = [];
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => view,
      clear() {},
      refresh() {
        return new Promise((resolve) => gates.push(() => resolve({ status: "updated" })));
      },
    },
    presentation: { render() {} },
  });
  return { adapter, gates };
}

const contractFor = (quotaAdapter, identityHolder) =>
  createCreationContract({
    submit: async () => ({ status: "ok" }),
    quotaAdapter,
    appSeam: {},
    doc: {},
    identityHolder,
  });

test("a refresh superseded by an overlapping one is reported as superseded, a session change as identity", async () => {
  const { adapter, gates } = adapterWithGatedReads();
  const first = adapter.refresh();
  const second = adapter.refresh();
  gates[0]();
  gates[1]();
  assert.deepEqual({ ...(await first) }, { stale: true, reason: "superseded" });
  assert.equal((await second).known, true);
  const third = adapter.refresh();
  adapter.identitySwitch();
  gates[2]();
  assert.deepEqual({ ...(await third) }, { stale: true, reason: "identity" });
});

test("consent keeps the known allowance when an overlapping refresh supersedes it and the session is unchanged", async () => {
  const { adapter, gates } = adapterWithGatedReads();
  const contract = contractFor(adapter, { get: () => ({ accountRef: "a", epoch: 1 }) });
  const consent = contract.quota();
  const overlap = adapter.refresh(); // focus / bootstrap refresh supersedes the consent read
  gates[0]();
  gates[1]();
  await overlap;
  // the consent read retries once; release that read as well
  await new Promise((r) => setImmediate(r));
  gates[2]();
  const q = await consent;
  assert.equal(q.known, true);
  assert.equal(q.view.generateRemaining, 2);
  assert.equal(gates.length, 3, "one overlapped read, one retry, no more");
});

test("consent stays unavailable when the session changes during the read", async () => {
  const { adapter, gates } = adapterWithGatedReads();
  let identity = { accountRef: "a", epoch: 1 };
  const contract = contractFor(adapter, { get: () => identity });
  const consent = contract.quota();
  identity = { accountRef: "b", epoch: 2 };
  adapter.identitySwitch();
  gates[0]();
  const q = await consent;
  assert.deepEqual([q.known, q.view, q.stale], [false, null, true]);
  assert.equal(gates.length, 1, "no retry across a session change");
});

test("consent stays unavailable after a second overlap: one retry only", async () => {
  const { adapter, gates } = adapterWithGatedReads();
  const contract = contractFor(adapter, { get: () => ({ accountRef: "a", epoch: 1 }) });
  const consent = contract.quota();
  const o1 = adapter.refresh();
  gates[0]();
  await new Promise((r) => setImmediate(r));
  const o2 = adapter.refresh(); // supersedes the retry too
  gates[1]();
  gates[2]();
  gates[3]?.();
  await Promise.all([o1, o2]);
  const q = await consent;
  assert.deepEqual([q.known, q.view], [false, null]);
  assert.ok(gates.length <= 4);
});
