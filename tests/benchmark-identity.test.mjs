import test from "node:test";
import assert from "node:assert/strict";
import { verifyIdentity, LIVEWARD_ACCOUNT_ID } from "../scripts/benchmark/identity.mjs";
import { mockCloudflareFetch, TOKEN } from "./benchmark-helpers.mjs";

function identityRoutes({ quotaToday = 3 } = {}) {
  return {
    "/user/tokens/verify": {
      status: 200,
      body: { success: true, result: { id: "token-id-1", status: "active" } },
    },
    [`/accounts/${LIVEWARD_ACCOUNT_ID}`]: {
      status: 200,
      body: {
        success: true,
        result: { id: LIVEWARD_ACCOUNT_ID, name: "Kiumwong@gmail.com's Account" },
      },
    },
    "/d1/database/": {
      status: 200,
      body: {
        success: true,
        result: [
          {
            results: [{ day: "2026-12-04", count: quotaToday }],
            success: true,
          },
        ],
      },
    },
  };
}

test("verifyIdentity names the account, reads today's quota and fingerprints the token", async () => {
  const fetchImpl = mockCloudflareFetch(identityRoutes({ quotaToday: 3 }));
  const identity = await verifyIdentity({ fetchImpl, token: TOKEN });
  assert.equal(identity.identity, "operator-cloudflare-credential");
  assert.equal(identity.accountId, LIVEWARD_ACCOUNT_ID);
  assert.equal(identity.accountName, "Kiumwong@gmail.com's Account");
  assert.equal(identity.quotaToday, 3);
  assert.equal(identity.attemptsRemaining, 7);
  assert.equal(identity.tokenCheck.status, "active");
  assert.match(identity.tokenFingerprint, /^[0-9a-f]{12}$/);
  assert.notEqual(identity.tokenFingerprint, TOKEN);
  assert.equal(JSON.stringify(identity).includes(TOKEN), false);
  assert.ok(Date.parse(identity.verifiedAtUtc));
  // The D1 read is a read-only SELECT for today only.
  const d1Call = fetchImpl.calls.find((call) => call.url.includes("/d1/database/"));
  assert.match(d1Call.body, /SELECT day, count FROM generation_quota/);
  assert.doesNotMatch(d1Call.body, /INSERT|UPDATE|DELETE/i);
});

test("verifyIdentity fails closed on account mismatch and D1 failure", async () => {
  const mismatch = mockCloudflareFetch({
    ...identityRoutes(),
    [`/accounts/${LIVEWARD_ACCOUNT_ID}`]: {
      status: 200,
      body: { success: true, result: { id: "different-account", name: "Other" } },
    },
  });
  await assert.rejects(
    () => verifyIdentity({ fetchImpl: mismatch, token: TOKEN }),
    /account mismatch/,
  );
  const d1Down = mockCloudflareFetch({
    ...identityRoutes(),
    "/d1/database/": { status: 500, body: { success: false, errors: [{ message: "boom" }] } },
  });
  await assert.rejects(
    () => verifyIdentity({ fetchImpl: d1Down, token: TOKEN }),
    /D1 query failed/,
  );
  await assert.rejects(
    () => verifyIdentity({ fetchImpl: mockCloudflareFetch(identityRoutes()) }),
    /credential is required/,
  );
});

test("verifyIdentity records OAuth credentials as not_applicable for token verify", async () => {
  const fetchImpl = mockCloudflareFetch(identityRoutes());
  const identity = await verifyIdentity({ fetchImpl, token: TOKEN, tokenKind: "oauth" });
  assert.equal(identity.tokenCheck.status, "not_applicable");
  assert.equal(
    fetchImpl.calls.some((call) => call.url.includes("/tokens/verify")),
    false,
  );
});

test("verifyIdentity refuses an inactive token", async () => {
  const fetchImpl = mockCloudflareFetch({
    ...identityRoutes(),
    "/user/tokens/verify": {
      status: 200,
      body: { success: true, result: { id: "token-id-1", status: "expired" } },
    },
  });
  await assert.rejects(() => verifyIdentity({ fetchImpl, token: TOKEN }), /not active/);
});
