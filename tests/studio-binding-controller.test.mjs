import assert from "node:assert/strict";
import test from "node:test";
import {
  createStudioBindingController,
  connectStudioBindingLifecycle,
} from "../src/workspace/studio-binding-controller.mjs";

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

function lifecycleFixture(onBinding) {
  const f = fixture();
  const page = new EventTarget();
  const visibility = new EventTarget();
  visibility.visibilityState = "visible";
  const signoutSignal = new EventTarget();
  const presented = [];
  const lifecycle = connectStudioBindingLifecycle({
    mode: "test",
    controller: f.controller,
    page,
    visibility,
    signoutSignal,
    onBinding: onBinding ?? ((handle) => presented.push(handle)),
  });
  const signal = (data) => signoutSignal.dispatchEvent(new MessageEvent("message", { data }));
  const event = (type, persisted) =>
    page.dispatchEvent(Object.assign(new Event(type), { persisted }));
  const show = (state) => {
    visibility.visibilityState = state;
    visibility.dispatchEvent(new Event("visibilitychange"));
  };
  const settle = async (value) => {
    f.readers.at(-1).resolve(value);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { ...f, lifecycle, presented, signal, event, show, settle };
}

test("pagehide fences before restoration and fresh binding alone can present", async () => {
  const f = lifecycleFixture();
  const initial = f.lifecycle.refresh();
  await f.settle(binding("A"));
  const { handle } = await initial;
  handle.retain(draft);
  f.event("pagehide", true);
  assert.equal(handle.isCurrent(), false);
  assert.equal(f.controller.current(), null);
  f.event("pageshow", true);
  assert.equal(f.controller.current(), null);
  await f.settle(binding("B"));
  assert.deepEqual(f.presented.at(-1).read(projectId), { status: "empty" });
  f.event("pageshow", true);
  await f.settle(binding("A"));
  assert.deepEqual(f.presented.at(-1).read(projectId), { status: "ok", draft });
  f.lifecycle.dispose();
});

test("hidden-page and signout events fence unresolved reads and refuse hidden refresh", async () => {
  const f = lifecycleFixture();
  const pending = f.lifecycle.refresh();
  f.show("hidden");
  assert.deepEqual(await f.lifecycle.refresh(), { status: "session_changed" });
  assert.equal(f.readers.length, 1);
  await f.settle(binding("A"));
  assert.deepEqual(await pending, { status: "session_changed" });
  assert.equal(f.presented.length, 0);
  f.show("visible");
  f.signal("signout");
  await f.settle(binding("A"));
  assert.equal(f.presented.length, 0);
  assert.equal(f.controller.current(), null);
  f.lifecycle.dispose();
});

test("non-signout message cannot authenticate; disposal removes listeners and purges", async () => {
  const f = lifecycleFixture();
  f.signal({ accountRef: binding("A").accountRef });
  assert.equal(f.readers.length, 0);
  const pending = f.lifecycle.refresh();
  await f.settle(binding("A"));
  const { handle } = await pending;
  handle.retain(draft);
  f.lifecycle.dispose();
  f.event("pageshow", true);
  f.show("visible");
  f.signal("signout");
  assert.equal(f.readers.length, 1);
  assert.equal(handle.isCurrent(), false);
  assert.deepEqual(await f.lifecycle.refresh(), { status: "session_changed" });
});

test("presentation failure fences the active handle rather than keeping private state", async () => {
  const f = lifecycleFixture(() => {
    throw Error("cannot present");
  });
  const pending = f.lifecycle.refresh();
  await f.settle(binding("A"));
  assert.deepEqual(await pending, { status: "unavailable" });
  assert.equal(f.controller.current(), null);
  f.lifecycle.dispose();
});

test("canonical quota and generation identity shares the verified positive lease epoch and expiry", async () => {
  const f = fixture();
  assert.equal(f.controller.readIdentity(), null);
  await f.refresh(binding("A"));
  const first = f.controller.readIdentity();
  assert.ok(first.epoch >= 1);
  assert.deepEqual(first, {
    status: "active",
    epoch: first.epoch,
    accountRef: binding("A").accountRef,
    expiresAt: 2000,
  });
  assert.ok(Object.isFrozen(first));
  assert.deepEqual(f.controller.readIdentity(), first);
  const pending = f.controller.refresh();
  assert.equal(f.controller.readIdentity(), null);
  f.readers.at(-1).resolve(binding("A", 3000));
  await pending;
  const second = f.controller.readIdentity();
  assert.ok(second.epoch > first.epoch);
  assert.equal(second.expiresAt, 3000);
  f.controller.invalidate();
  assert.equal(f.controller.readIdentity(), null);
});

test("identity getter never revives expired leases or stale refreshes", async () => {
  const f = fixture();
  const old = f.controller.refresh();
  const newer = f.controller.refresh();
  f.readers.at(-1).resolve(binding("B", 3000));
  await newer;
  const latest = f.controller.readIdentity();
  f.readers.at(-2).resolve(binding("A"));
  await old;
  assert.deepEqual(f.controller.readIdentity(), latest);
  f.time(3000);
  assert.equal(f.controller.readIdentity(), null);
  f.time(2000);
  assert.equal(f.controller.readIdentity(), null);
  f.controller.dispose();
});

test("canonical generation can dispatch with controller identity and rejects late result on refresh", async () => {
  const { createAccountGenerationClient } = await import("../public/account-generation-client.mjs");
  const f = fixture();
  await f.refresh(binding("A"));
  const op = "44444444-4444-4444-8444-444444444444";
  let dispatches = 0;
  const client = createAccountGenerationClient({
    getIdentity: f.controller.readIdentity,
    clock: () => 1000,
    captureEditor: () => projectId,
    isEditorCurrent: (id) => id === projectId,
    mintOperationId: () => op,
    fetchFn: async (path, init) => {
      dispatches++;
      assert.equal(path, "/api/generate");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-Liveward-Operation"), op);
      assert.equal(headers.get("X-Liveward-Account-Ref"), binding("A").accountRef);
      assert.equal(headers.get("X-Liveward-Mutation"), "1");
      const body = JSON.parse(init.body);
      assert.equal(body.prompt, "Build a site");
      return Response.json({ status: "completed", html: "<html><body>Fixture</body></html>" });
    },
  });
  const complete = await client.submit(
    { kind: "generate", prompt: "Build a site" },
    { stream: false },
  );
  assert.equal(complete.status, "completed");
  assert.equal(complete.canApply(), true);
  f.controller.invalidate();
  assert.equal(complete.canApply(), false);
  assert.equal(
    (await client.submit({ kind: "generate", prompt: "Build a site" })).status,
    "sign_in_required",
  );
  assert.equal(dispatches, 1);
});
