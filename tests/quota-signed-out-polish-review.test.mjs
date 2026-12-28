import assert from "node:assert/strict";
import test from "node:test";
import { createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

const verified = {
  verified: true,
  accountRef: "w1_" + "a".repeat(43),
  expiresAt: Date.now() + 60000,
};

test("confirmed signed-out usage remains hidden after invalidation, clearing and checking", () => {
  let signedOut = true;
  let identity = null;
  const views = [];
  const announcements = [];
  const adapter = createQuotaFetchAdapter({
    getIdentity: () => identity,
    isConfirmedSignedOut: () => signedOut,
    presentation: { render: (view, outcome, options) => views.push({ view, outcome, options }) },
    quotaClient: { clear() {} },
    announce: (text) => announcements.push(text),
  });
  adapter.identitySwitch();
  adapter.clearForOperation();
  adapter.identitySwitch({ checking: true });
  assert.equal(adapter.settleChecking(), false);
  assert.equal(views.length, 3);
  assert.ok(
    views.every(
      ({ view, outcome, options }) =>
        view === null && outcome.status === "sign_in_required" && options.checking === false,
    ),
  );
  assert.deepEqual(announcements, []);

  // An unresolved identity check is not an authenticated signed-out answer.
  signedOut = false;
  adapter.identitySwitch({ checking: true });
  assert.equal(views.at(-1).options.checking, true);
  adapter.settleChecking();
  assert.equal(views.at(-1).outcome.status, "unknown");

  // A real verified account must not be hidden because a prior marker is stale.
  identity = verified;
  signedOut = true;
  adapter.identitySwitch();
  assert.equal(views.at(-1).outcome.status, "session_changed");
});
