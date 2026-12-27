import { test } from "node:test";
import assert from "node:assert/strict";
import { settleAccountCheck } from "../public/join/studio-join.mjs";

const A = { accountRef: "w1_" + "a".repeat(43), epoch: 1 };
const B = { accountRef: "w1_" + "b".repeat(43), epoch: 2 };

test("Create pressed before the first account check waits for it instead of reading signed out", async () => {
  let identity = null;
  let finish;
  let waiting = 0;
  let done = false;
  const pending = settleAccountCheck({
    whenIdle: () => new Promise((resolve) => (finish = resolve)),
    getIdentity: () => identity,
    onWaiting: () => waiting++,
    noticeMs: 1,
  }).then((r) => {
    done = true;
    return r;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(done, false);
  assert.equal(waiting, 1);
  identity = A;
  finish();
  assert.deepEqual(await pending, { ok: true });
});

test("a check that settles signed out, or fails, is left to the signed-out copy", async () => {
  for (const whenIdle of [async () => {}, () => Promise.reject(Error("offline"))])
    assert.deepEqual(
      await settleAccountCheck({
        whenIdle,
        getIdentity: () => null,
        onWaiting: () => assert.fail("no check is running, so no waiting note"),
      }),
      { ok: true },
    );
});

test("a check that never answers is bounded and is not reported as signed out", async () => {
  const r = await settleAccountCheck({
    whenIdle: () => new Promise(() => {}),
    getIdentity: () => null,
    limitMs: 5,
  });
  assert.deepEqual(r, { ok: false, reason: "account_check_pending" });
});

test("a press under one displayed account is never sent as another", async () => {
  let identity = A;
  const r = await settleAccountCheck({
    whenIdle: async () => {
      identity = B;
    },
    getIdentity: () => identity,
    getDisplayedRef: () => A.accountRef,
  });
  assert.deepEqual(r, { ok: false, reason: "account_changed" });
});

test("an idle signed-in page shows no waiting note", async () => {
  const r = await settleAccountCheck({
    whenIdle: async () => {},
    getIdentity: () => A,
    getDisplayedRef: () => A.accountRef,
    onWaiting: () => assert.fail("nothing to wait for"),
  });
  assert.deepEqual(r, { ok: true });
});
