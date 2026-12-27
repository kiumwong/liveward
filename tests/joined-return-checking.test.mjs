import { test } from "node:test";
import assert from "node:assert/strict";
import { connectVerifiedWorkspaceLifecycle } from "../public/join/verified-workspace-ports.mjs";
import {
  createNavigationMarker,
  createQuotaFetchAdapter,
  runCurrentQuotaRevalidation,
} from "../public/join/studio-join.mjs";

function fixture() {
  const rendered = [];
  const counts = { clears: 0, reads: 0 };
  const view = {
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
    resetAtUtc: "2026-12-23T00:00:00.000Z",
    observedAtMs: Date.parse("2026-12-22T23:59:00Z"),
  };
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => view,
      clear() {
        counts.clears++;
      },
      async refresh() {
        counts.reads++;
        return { status: "updated" };
      },
    },
    presentation: {
      render(snapshot, outcome, { checking }) {
        rendered.push({ known: !!snapshot, outcome: outcome?.status ?? null, checking });
      },
    },
  });
  const run = (work, current = () => true) =>
    runCurrentQuotaRevalidation({
      current,
      begin: () => adapter.identitySwitch({ checking: true }),
      work,
      settle: () => adapter.settleChecking(),
    });
  return { adapter, rendered, counts, run };
}

test("ordinary Back revalidation clears counts before checking, never presents a false error", async () => {
  const { adapter, rendered, counts, run } = fixture();
  assert.equal((await adapter.refresh()).known, true);
  rendered.length = 0;
  // Capture-phase revalidation marks the presentation before the ordinary
  // synchronous invalidation, then the refresh repeats the neutral state.
  adapter.identitySwitch({ checking: true });
  await run(() => adapter.refresh());
  assert.equal(counts.clears, 2);
  assert.ok(rendered.length >= 3);
  assert.deepEqual(
    rendered.slice(0, -1).map((s) => [s.known, s.outcome, s.checking]),
    rendered.slice(0, -1).map(() => [false, null, true]),
  );
  assert.deepEqual(rendered.at(-1), { known: true, outcome: "updated", checking: false });
});

test("a genuine session-change event still clears previous counts and shows its outcome", async () => {
  const { adapter, rendered, counts } = fixture();
  await adapter.refresh();
  adapter.identitySwitch();
  assert.equal(counts.clears, 1);
  assert.deepEqual(rendered.at(-1), { known: false, outcome: "session_changed", checking: false });
});

for (const failingStage of ["identity refresh", "list refresh", "saved view restore"]) {
  test(`current ${failingStage} rejection settles checking as unknown`, async () => {
    const { rendered, counts, run } = fixture();
    await assert.rejects(
      run(async () => {
        await Promise.resolve();
        throw Error(failingStage);
      }),
      new RegExp(failingStage),
    );
    assert.equal(counts.reads, 0);
    assert.deepEqual(rendered.at(-1), { known: false, outcome: "unknown", checking: false });
  });
}

test("current early return with absent or changed verified view settles instead of sticking", async () => {
  const { run, rendered, counts } = fixture();
  assert.equal(await run(async () => null), null);
  assert.equal(counts.reads, 0);
  assert.deepEqual(rendered.at(-1), { known: false, outcome: "unknown", checking: false });
});

test("late old refresh cannot settle a newer current presentation", async () => {
  const { adapter, run, rendered } = fixture();
  let isCurrent = true;
  let release;
  const old = run(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    () => isCurrent,
  );
  isCurrent = false;
  await run(() => adapter.refresh());
  const before = rendered.slice();
  release(null);
  await old;
  assert.deepEqual(rendered, before);
  assert.deepEqual(rendered.at(-1), { known: true, outcome: "updated", checking: false });
});

test("current cleanup cannot overwrite an already-settled genuine error or known view", async () => {
  const { adapter, run, rendered } = fixture();
  await run(async () => adapter.renderOutcome({ status: "session_changed" }));
  assert.deepEqual(rendered.at(-1), { known: false, outcome: "session_changed", checking: false });
  const before = rendered.length;
  assert.equal(adapter.settleChecking(), false);
  assert.equal(rendered.length, before);
});

test("actual lifecycle event latch drains superseded work and starts a settling successor", async () => {
  const { adapter, run, rendered } = fixture();
  const doc = new EventTarget(),
    win = new EventTarget(),
    logout = new EventTarget();
  doc.visibilityState = "visible";
  const gates = [];
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const disconnect = connectVerifiedWorkspaceLifecycle({
    doc,
    win,
    logout,
    ports: {
      pause() {
        adapter.identitySwitch({ checking: true });
      },
      resume() {},
      signOut() {
        adapter.identitySwitch();
      },
    },
    refresh: (current) =>
      run(async () => {
        await new Promise((resolve) => gates.push(resolve));
        if (!current()) return null;
        return adapter.refresh();
      }, current),
  });
  try {
    win.dispatchEvent(new Event("focus"));
    await tick();
    assert.equal(gates.length, 1);
    // Visibility/pagehide can fence the active read before visible return.
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("pagehide"));
    doc.visibilityState = "visible";
    win.dispatchEvent(new Event("pageshow"));
    win.dispatchEvent(new Event("focus"));
    await tick();
    assert.equal(gates.length, 1, "old operation must drain before successor");
    gates[0]();
    await tick();
    assert.equal(gates.length, 2, "actual lifecycle latch started its successor");
    assert.ok(rendered.every((state) => state.checking && !state.known && state.outcome === null));
    gates[1]();
    await tick();
    assert.deepEqual(rendered.at(-1), { known: true, outcome: "updated", checking: false });
    logout.dispatchEvent(new Event("click"));
    assert.deepEqual(rendered.at(-1), {
      known: false,
      outcome: "session_changed",
      checking: false,
    });
  } finally {
    disconnect();
  }
});

test("the navigation marker survives the microtask checkpoints between listeners and clears afterwards", async () => {
  const timers = [];
  const marker = createNavigationMarker({ setTimeout: (fn) => timers.push(fn) });
  assert.equal(marker.active(), false);
  marker.mark();
  // A real browser runs a microtask checkpoint after every listener returns, so
  // the lifecycle listener that fences the view still sees the marker.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(marker.active(), true, "still marked for later listeners of the same dispatch");
  for (const fn of timers.splice(0)) fn();
  assert.equal(marker.active(), false, "an ignored event cannot leave a later hide marked");
});

test("a newer mark outlives an older clear, and reset ends the marker at once", () => {
  const timers = [];
  const marker = createNavigationMarker({ setTimeout: (fn) => timers.push(fn) });
  marker.mark();
  marker.mark();
  timers.shift()();
  assert.equal(marker.active(), true, "the first event's clear must not end the second event");
  timers.shift()();
  assert.equal(marker.active(), false);
  marker.mark();
  marker.reset();
  assert.equal(marker.active(), false);
  timers.shift()();
  assert.equal(marker.active(), false);
});

test("without a window timer the marker still clears, in a microtask", async () => {
  const marker = createNavigationMarker(null);
  marker.mark();
  assert.equal(marker.active(), true);
  await Promise.resolve();
  assert.equal(marker.active(), false);
});
