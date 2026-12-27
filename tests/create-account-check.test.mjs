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

test("a signed-out answer is left to the signed-out copy; a failed check is not one", async () => {
  for (const signedOut of [true, false])
    assert.deepEqual(
      await settleAccountCheck({
        whenIdle: async () => {},
        getIdentity: () => null,
        isSignedOut: () => signedOut,
        onWaiting: () => assert.fail("no check is running, so no waiting note"),
      }),
      signedOut ? { ok: true } : { ok: false, reason: "account_check_pending" },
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

test("a signed-in press that waits on a re-check is told so", async () => {
  let waiting = 0;
  const r = await settleAccountCheck({
    whenIdle: () => new Promise((resolve) => setTimeout(resolve, 20)),
    getIdentity: () => A,
    getDisplayedRef: () => A.accountRef,
    onWaiting: () => waiting++,
    noticeMs: 1,
  });
  assert.deepEqual(r, { ok: true });
  assert.equal(waiting, 1);
});
