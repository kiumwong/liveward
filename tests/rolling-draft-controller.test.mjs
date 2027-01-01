import test from "node:test";
import assert from "node:assert/strict";
import { createRollingDraftController } from "../public/rolling-draft-controller.mjs";
const head = { projectId: "p", revisionId: "r", draftVersion: 1 };
function fixture({ initial = null, override = {} } = {}) {
  let slot = initial,
    current = head,
    id = 0,
    timer,
    recovered,
    writes = 0;
  const flags = [];
  const ctrl = createRollingDraftController({
    adapter: {
      rollingEnabled: true,
      readRolling: async () => ({ status: "ok", rolling: slot }),
      putRolling: async (p, x) => {
        writes++;
        assert.equal(p, head.projectId);
        assert.equal(x.expectedToken, slot?.token ?? null);
        slot = { token: x.operationId, baseRevisionId: "r", draftVersion: 1, html: x.html };
        return { status: "confirmed", ...slot };
      },
      discardRolling: async (p, { expectedToken, confirmed }) => {
        assert.equal(expectedToken, slot.token);
        assert.equal(confirmed, true);
        slot = null;
        return { status: "confirmed" };
      },
      ...override,
    },
    isCurrent: (h) => current === h,
    canWrite: () => true,
    applyRecovered: (html) => {
      recovered = html;
      return true;
    },
    onChange: (v) => flags.push(v.phase),
    newId: () => String(++id),
    setTimer: (fn) => {
      timer = fn;
      return 1;
    },
    clearTimer: () => {
      timer = null;
    },
  });
  return {
    ctrl,
    flags,
    get slot() {
      return slot;
    },
    get writes() {
      return writes;
    },
    get recovered() {
      return recovered;
    },
    fire: async () => {
      const task = timer;
      timer = null;
      await task?.();
    },
    change: () => {
      current = null;
      ctrl.clear();
    },
  };
}
test("coalesce edits, hold stable rolling token, explicit promotion only", async () => {
  const f = fixture();
  await f.ctrl.bind(head);
  f.ctrl.queue("one");
  f.ctrl.queue("two");
  await f.fire();
  assert.equal(f.writes, 1);
  assert.equal(f.slot.html, "two");
  assert.equal(f.ctrl.view().phase, "autosaved");
  f.ctrl.queue("three");
  await f.fire();
  assert.equal(f.writes, 2);
  assert.equal(f.slot.html, "three");
  assert.deepEqual(f.ctrl.promotion(), { allowed: true, rollingToken: "2" });
});
test("reopen requires explicit copy choice and no automatic overwrite", async () => {
  const f = fixture({
    initial: { token: "prior", baseRevisionId: "r", draftVersion: 1, html: "recover me" },
  });
  await f.ctrl.bind(head);
  assert.equal(f.ctrl.view().phase, "choice");
  assert.equal(f.ctrl.queue("new"), false);
  assert.equal(f.ctrl.promotion().allowed, false);
  assert.equal(await f.ctrl.recover(), true);
  assert.equal(f.recovered, "recover me");
  assert.equal(f.ctrl.promotion().rollingToken, "prior");
  assert.equal(await f.ctrl.discard(), true);
  assert.equal(f.slot, null);
});
test("ambiguous write confirms only exact read and no blind replay", async () => {
  let copy = null;
  const f = fixture({
    override: {
      putRolling: async (p, x) => {
        copy = { token: x.operationId, baseRevisionId: "r", draftVersion: 1, html: x.html };
        return { status: "outcome_unconfirmed" };
      },
      readRolling: async () => ({ status: "ok", rolling: copy }),
    },
  });
  await f.ctrl.bind(head);
  f.ctrl.queue("exact");
  await f.fire();
  assert.equal(f.ctrl.view().phase, "autosaved");
  assert.equal(f.ctrl.promotion().rollingToken, "1");
});
test("identity change during a write never paints stale result", async () => {
  let done;
  const f = fixture({
    override: {
      putRolling: () =>
        new Promise((r) => {
          done = r;
        }),
    },
  });
  await f.ctrl.bind(head);
  f.ctrl.queue("one");
  const pending = f.fire();
  f.change();
  done({ status: "confirmed", token: "1", baseRevisionId: "r", draftVersion: 1 });
  await pending;
  assert.equal(f.ctrl.view().phase, "idle");
  assert.equal(f.ctrl.view().hasCopy, false);
});

test("edit during held write is queued against the acknowledged latest token", async () => {
  let resolve,
    count = 0,
    observed = [];
  const f = fixture({
    override: {
      putRolling: async (p, x) => {
        observed.push(x);
        count++;
        if (count === 1) await new Promise((r) => (resolve = r));
        return { status: "confirmed", token: x.operationId, baseRevisionId: "r", draftVersion: 1 };
      },
    },
  });
  await f.ctrl.bind(head);
  f.ctrl.queue("first");
  const slow = f.fire();
  f.ctrl.queue("latest");
  assert.equal(f.ctrl.promotion().allowed, false);
  resolve();
  await slow;
  await f.fire();
  assert.equal(observed.length, 2);
  assert.equal(observed[1].expectedToken, observed[0].operationId);
  assert.equal(observed[1].html, "latest");
  assert.equal(f.ctrl.promotion().rollingToken, observed[1].operationId);
});

test("an unknown nonmatching response disallows automatic and manual writes until explicit check", async () => {
  let count = 0;
  const f = fixture({
    override: {
      putRolling: async () => {
        count++;
        return { status: "outcome_unconfirmed" };
      },
    },
  });
  await f.ctrl.bind(head);
  f.ctrl.queue("one");
  await f.fire();
  assert.equal(f.ctrl.view().phase, "unavailable");
  assert.equal(f.ctrl.queue("two"), false);
  await f.fire();
  assert.equal(count, 1);
  assert.equal(f.ctrl.promotion().allowed, false);
  await f.ctrl.refresh();
  assert.equal(f.ctrl.promotion().allowed, true);
});

test("a working copy on an older or structured head is export/discard only", async () => {
  const f = fixture({
    initial: { token: "old", baseRevisionId: "r", draftVersion: 1, html: "old contents" },
  });
  await f.ctrl.bind(head, { structured: true });
  assert.equal(f.ctrl.view().phase, "stale");
  assert.equal(await f.ctrl.recover(), false);
  assert.equal(f.ctrl.queue("changed"), false);
  assert.equal(f.ctrl.promotion().allowed, false);
  assert.equal(await f.ctrl.readExport(), "old contents");
  assert.equal(await f.ctrl.discard(), true);
  assert.equal(f.ctrl.promotion().allowed, true);
  assert.equal(f.ctrl.queue("structured"), false);
});

test("unavailable schema does not block ordinary Save; paused writes retain recover/promotion", async () => {
  const f = fixture({ override: { readRolling: async () => ({ status: "disabled" }) } });
  await f.ctrl.bind(head);
  assert.equal(f.ctrl.view().phase, "idle");
  assert.deepEqual(f.ctrl.promotion(), { allowed: true });
  assert.equal(f.ctrl.queue("manual"), false);
  const paused = fixture({
    override: {
      readRolling: async () => ({
        status: "ok",
        writeAllowed: false,
        rolling: { token: "p", baseRevisionId: "r", draftVersion: 1, html: "working" },
      }),
    },
  });
  await paused.ctrl.bind(head);
  assert.equal(paused.ctrl.view().phase, "choice");
  assert.equal(await paused.ctrl.recover(), true);
  assert.equal(paused.ctrl.queue("latest"), false);
  assert.equal(paused.ctrl.view().phase, "paused");
  assert.deepEqual(paused.ctrl.promotion(), { allowed: true, rollingToken: "p" });
  await paused.fire();
  assert.equal(paused.writes, 0);
});

test("daily limit stops automatic retries without preventing manual Save or export", async () => {
  const f = fixture({
    initial: { token: "old", baseRevisionId: "r", draftVersion: 1, html: "old" },
    override: {
      putRolling: async () => ({ status: "rolling_limit" }),
    },
  });
  await f.ctrl.bind(head);
  assert.equal(await f.ctrl.recover(), true);
  f.ctrl.queue("new");
  await f.fire();
  assert.equal(f.ctrl.view().phase, "limited");
  assert.equal(f.ctrl.queue("another"), false);
  assert.deepEqual(f.ctrl.promotion(), { allowed: true, rollingToken: "old" });
  assert.equal(await f.ctrl.readExport(), "old");
});

test("edits during initial empty-slot check are coalesced only after verified readiness", async () => {
  let resolveRead;
  const f = fixture({
    override: { readRolling: () => new Promise((resolve) => (resolveRead = resolve)) },
  });
  const bind = f.ctrl.bind(head);
  assert.equal(f.ctrl.view().phase, "checking");
  f.ctrl.queue("first");
  f.ctrl.queue("latest");
  await f.fire();
  assert.equal(f.writes, 0);
  resolveRead({ status: "ok", rolling: null });
  await bind;
  assert.equal(f.ctrl.view().phase, "unsaved");
  await f.fire();
  assert.equal(f.writes, 1);
  assert.equal(f.slot.html, "latest");
});

test("initial read of another private copy or switched identity never schedules pending local edit", async () => {
  let resolveRead;
  const f = fixture({
    override: { readRolling: () => new Promise((resolve) => (resolveRead = resolve)) },
  });
  const bind = f.ctrl.bind(head);
  f.ctrl.queue("local");
  resolveRead({
    status: "ok",
    rolling: { token: "existing", baseRevisionId: "r", draftVersion: 1, html: "private" },
  });
  await bind;
  await f.fire();
  assert.equal(f.ctrl.view().phase, "choice");
  assert.equal(f.writes, 0);

  const again = f.ctrl.bind(head);
  f.ctrl.queue("next");
  f.change();
  resolveRead({ status: "ok", rolling: null });
  await again;
  await f.fire();
  assert.equal(f.writes, 0);
});
