import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

const known = {
  status: "known",
  known: true,
  generateCap: 2,
  generateRemaining: 1,
  refineCap: 3,
  refineRemaining: 2,
  sharedAttemptCap: 25,
  sharedAttemptsRemaining: 20,
  sharedComputeExhausted: false,
  inFlight: false,
  guestGenerationEnabled: false,
  resetAtUtc: "2026-12-22T00:00:00Z",
  observedAtMs: 1797894000000,
};
function fixture() {
  let view = known;
  let result = { status: "updated" };
  const paints = [];
  const client = {
    readView: () => view,
    refresh: async () => result,
    clear: () => {
      view = null;
    },
  };
  const adapter = createQuotaFetchAdapter({
    quotaClient: client,
    presentation: { render: (value, outcome) => paints.push({ value, outcome }) },
  });
  return {
    adapter,
    client,
    paints,
    setView: (v) => {
      view = v;
    },
    setResult: (r) => {
      result = r;
    },
  };
}
test("canonical quota readView remains sole authority at every paint, not device wall clock", async () => {
  const f = fixture();
  assert.equal((await f.adapter.refresh()).known, true);
  assert.equal(f.adapter.snapshot.resetAtUtc, known.resetAtUtc);
  f.setView(null);
  f.adapter.renderOutcome({ status: "limit", reason: "personal_generate" });
  assert.equal(f.paints.at(-1).value, null);
  assert.equal(f.adapter.snapshot, null);
});
test("pending refresh clears counts immediately and failure cannot resurrect prior view", async () => {
  const f = fixture();
  await f.adapter.refresh();
  let release;
  f.client.refresh = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = f.adapter.refresh();
  assert.equal(f.paints.at(-1).value, null);
  assert.equal(f.adapter.snapshot, null);
  release({ status: "unknown" });
  await pending;
  assert.equal(f.adapter.snapshot, null);
});
test("identity switch before old refresh settles keeps quota unknown", async () => {
  const f = fixture();
  await f.adapter.refresh();
  let release;
  f.client.refresh = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = f.adapter.refresh();
  f.adapter.identitySwitch();
  f.setView(known); // adversarial late fake old response, even if clear port ineffective
  release({ status: "updated" });
  assert.equal((await pending).stale, true);
  assert.equal(f.adapter.snapshot, null);
});
test("operation invalidates prior quota and a held refresh cannot repaint", async () => {
  const f = fixture();
  await f.adapter.refresh();
  let release;
  f.client.refresh = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = f.adapter.refresh();
  f.adapter.clearForOperation();
  f.setView(known);
  release({ status: "updated" });
  assert.equal((await pending).stale, true);
  assert.equal(f.adapter.snapshot, null);
});

test("only current local operation token controls Stop and stale settle cannot clear next operation", async () => {
  const f = fixture();
  await f.adapter.refresh();
  const first = f.adapter.beginOperation();
  assert.equal(f.adapter.snapshot, null);
  assert.equal(f.adapter.endOperation(first), true);
  const second = f.adapter.beginOperation();
  assert.notEqual(first, second);
  assert.equal(f.adapter.endOperation(first), false);
  f.adapter.identitySwitch();
  assert.equal(f.adapter.endOperation(second), false);
});
