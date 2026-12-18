import assert from "node:assert/strict";
import test from "node:test";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const draft = {
  projectId,
  baseRevisionId: null,
  draftVersion: 0,
  html: "<html><body>Private</body></html>",
};
const binding = (owner, expiry = 2000) => ({
  status: "authenticated",
  accountRef: "w1_" + owner.repeat(43),
  expiresAt: new Date(expiry).toISOString(),
});
function fixture() {
  let now = 1000,
    hides = 0,
    nextTimer = 0;
  const readers = [],
    timers = new Map();
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => now,
    readBinding: () => new Promise((resolve, reject) => readers.push({ resolve, reject })),
    hide: () => {
      hides++;
    },
    setTimer: (fn, delay) => {
      timers.set(++nextTimer, { fn, delay });
      return nextTimer;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const refresh = async (value) => {
    const p = controller.refresh();
    readers.at(-1).resolve(value);
    return p;
  };
  return {
    controller,
    readers,
    timers,
    refresh,
    hides: () => hides,
    time: (value) => {
      now = value;
    },
  };
}

test("expiry proactively hides private work and only a fresh same owner recovers", async () => {
  const f = fixture();
  const a = (await f.refresh(binding("A"))).handle;
  assert.deepEqual(a.retain(draft), { status: "retained" });
  const scheduled = [...f.timers.values()][0];
  assert.equal(scheduled.delay, 1000);
  f.time(2000);
  scheduled.fn();
  assert.equal(f.controller.current(), null);
  assert.equal(f.hides(), 2);
  assert.equal(a.isCurrent(), false);
  const b = (await f.refresh(binding("B", 3000))).handle;
  assert.deepEqual(b.read(projectId), { status: "empty" });
  const fresh = (await f.refresh(binding("A", 3000))).handle;
  assert.deepEqual(fresh.read(projectId), { status: "ok", draft });
});

test("out-of-order refresh and old timer callbacks cannot revive or hide a newer account", async () => {
  const f = fixture();
  const prior = (await f.refresh(binding("A"))).handle;
  prior.retain(draft);
  const staleTimer = [...f.timers.values()][0].fn;
  const slow = f.controller.refresh();
  assert.equal(f.controller.current(), null);
  assert.equal(prior.isCurrent(), false);
  const latest = f.controller.refresh();
  f.readers.at(-1).resolve(binding("B"));
  const b = (await latest).handle;
  f.readers.at(-2).resolve(binding("A"));
  assert.deepEqual(await slow, { status: "session_changed" });
  const before = f.hides();
  staleTimer();
  assert.equal(f.hides(), before);
  assert.equal(f.controller.current(), b);
  assert.deepEqual(b.read(projectId), { status: "empty" });
});

test("explicit invalidation, rejection and disposal fence all pending work", async () => {
  const f = fixture();
  const pending = f.controller.refresh();
  f.controller.invalidate();
  f.readers.at(-1).resolve(binding("A"));
  assert.deepEqual(await pending, { status: "session_changed" });
  const rejected = f.controller.refresh();
  f.readers.at(-1).reject(Error("synthetic"));
  assert.deepEqual(await rejected, { status: "unavailable" });
  const a = (await f.refresh(binding("A"))).handle;
  a.retain(draft);
  f.controller.dispose();
  assert.equal(a.isCurrent(), false);
  assert.equal(f.controller.current(), null);
  assert.deepEqual(await f.controller.refresh(), { status: "session_changed" });
  assert.equal(f.timers.size, 0);
});

test("clock rollback and malformed binding fail closed", async () => {
  const f = fixture();
  const before = (await f.refresh(binding("A"))).handle;
  f.time(999);
  assert.equal(f.controller.current(), null);
  assert.equal(before.isCurrent(), false);
  assert.deepEqual(await f.refresh({ status: "anonymous" }), { status: "unavailable" });
  assert.equal(f.controller.current(), null);
});

test("long leases recheck periodically and a delayed timer closes an expired handle", async () => {
  const f = fixture();
  const a = (await f.refresh(binding("A", 200000))).handle;
  const [id, initial] = [...f.timers.entries()][0];
  assert.equal(initial.delay, 60000);
  f.time(61000);
  f.timers.delete(id);
  initial.fn();
  assert.equal(f.controller.current(), a);
  const [nextId, next] = [...f.timers.entries()][0];
  assert.equal(next.delay, 60000);
  f.time(200001); // suspended tab resumes after expiry
  f.timers.delete(nextId);
  next.fn();
  assert.equal(f.controller.current(), null);
  assert.equal(a.isCurrent(), false);
});

test("timer setup failure closes the handle rather than allowing unscheduled private display", async () => {
  let hidden = 0;
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => 1000,
    readBinding: async () => binding("A"),
    hide: () => {
      hidden++;
    },
    setTimer: () => {
      throw Error("synthetic timer unavailable");
    },
  });
  assert.deepEqual(await controller.refresh(), { status: "unavailable" });
  assert.equal(controller.current(), null);
  assert.equal(hidden, 2);
});
