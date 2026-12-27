import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createMountedBoundGeneration,
  createCreationContract,
} from "../public/join/studio-join.mjs";

const A = {
  status: "active",
  epoch: 1,
  accountRef: "w1_" + "a".repeat(43),
  expiresAt: Date.now() + 600000,
};
const output = "<html><body>New</body></html>";

function fixture({ revalidate, response, confirmBeforeSend, receiveOk = true } = {}) {
  const ends = [];
  let fetches = 0;
  let identity = A;
  let received = 0;
  let revalidateCalls = 0;
  const gen = createMountedBoundGeneration({
    fetchFn: async () => {
      fetches++;
      return response ? response() : Response.json({ status: "completed", html: output });
    },
    getIdentity: () => identity,
    getOwner: () => identity,
    seam: {
      captureCanonicalGeneration(kind) {
        return {
          input: {
            kind,
            prompt: "Make it better",
            model: "auto",
            references: [],
            libraryFeatures: [],
          },
          isCurrent: () => true,
          receive: () => {
            received++;
            return receiveOk;
          },
        };
      },
    },
    confirmBeforeSend,
    onEnd: (result, token, applied) => ends.push({ status: result?.status, applied }),
    revalidate: revalidate
      ? async (before) => {
          revalidateCalls++;
          return revalidate(before);
        }
      : undefined,
  });
  return {
    gen,
    ends,
    fetches: () => fetches,
    received: () => received,
    revalidateCalls: () => revalidateCalls,
    setIdentity: (v) => (identity = v),
  };
}

test("a finished draft applies only after the session is read again and matches", async () => {
  const seen = [];
  const f = fixture({
    revalidate: (before) => {
      seen.push(before.accountRef);
      return true;
    },
  });
  const r = await f.gen.submit("generate");
  assert.equal(r.status, "ok");
  assert.equal(f.received(), 1);
  assert.deepEqual(seen, [A.accountRef]);
});

test("an unconfirmed session discards the draft instead of applying it", async () => {
  for (const verdict of [false, undefined, "yes"]) {
    const f = fixture({ revalidate: () => verdict });
    const r = await f.gen.submit("generate");
    assert.equal(r.status, "stale");
    assert.equal(r.reason, "session_not_confirmed");
    assert.equal(f.received(), 0);
  }
  const thrown = fixture({
    revalidate: () => {
      throw Error("binding unreadable");
    },
  });
  const r = await thrown.gen.submit("generate");
  assert.equal(r.reason, "session_not_confirmed");
  assert.equal(thrown.received(), 0);
});

test("the second read does not replace the epoch check: a moved epoch still refuses", async () => {
  const f = fixture({ revalidate: () => true });
  const pending = f.gen.submit("generate");
  f.setIdentity({ ...A, epoch: 2 });
  const r = await pending;
  assert.notEqual(r.status, "ok");
  assert.equal(f.received(), 0);
});

test("only a completed draft triggers the second read", async () => {
  const f = fixture({
    revalidate: () => true,
    response: () =>
      Response.json({ status: "limit", reason: "personal_generate" }, { status: 429 }),
  });
  const r = await f.gen.submit("generate");
  assert.notEqual(r.status, "ok");
  assert.equal(f.revalidateCalls(), 0);
});

test("the creation contract hands out a lifecycle hold that releases once", () => {
  let holds = 0;
  const contract = createCreationContract({
    submit: async () => ({ status: "ok" }),
    quotaAdapter: {},
    appSeam: {},
    doc: {},
    identityHolder: { get: () => A },
    holdLifecycle: () => {
      holds++;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          holds--;
        }
      };
    },
  });
  const release = contract.hold();
  assert.equal(holds, 1);
  release();
  release();
  assert.equal(holds, 0);
  const none = createCreationContract({
    submit: async () => ({ status: "ok" }),
    quotaAdapter: {},
    appSeam: {},
    doc: {},
    identityHolder: { get: () => A },
  });
  assert.equal(typeof none.hold(), "function");
});

test("nothing is sent or charged when the session is not confirmed right before dispatch", async () => {
  for (const verdict of [false, undefined]) {
    const f = fixture({ confirmBeforeSend: () => verdict });
    const r = await f.gen.submit("generate");
    assert.equal(r.status, "blocked");
    assert.equal(r.reason, "unverified");
    assert.equal(f.fetches(), 0);
  }
  const thrown = fixture({
    confirmBeforeSend: () => {
      throw Error("binding unreadable");
    },
  });
  assert.equal((await thrown.gen.submit("generate")).reason, "unverified");
  assert.equal(thrown.fetches(), 0);
  const ok = fixture({ confirmBeforeSend: (before) => before.accountRef === A.accountRef });
  assert.equal((await ok.gen.submit("generate")).status, "ok");
  assert.equal(ok.fetches(), 1);
});

test("only a draft the receiver applied is reported as applied to the end hook", async () => {
  const ok = fixture({});
  assert.equal((await ok.gen.submit("generate")).status, "ok");
  assert.deepEqual(ok.ends, [{ status: "completed", applied: true }]);
  const refused = fixture({ receiveOk: false });
  assert.equal((await refused.gen.submit("generate")).status, "stale");
  assert.deepEqual(refused.ends, [{ status: "completed", applied: false }]);
  const unconfirmed = fixture({ revalidate: () => false });
  assert.equal((await unconfirmed.gen.submit("generate")).status, "stale");
  assert.deepEqual(unconfirmed.ends, [{ status: "completed", applied: false }]);
});
