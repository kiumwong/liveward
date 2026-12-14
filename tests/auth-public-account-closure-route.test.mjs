import test from "node:test";
import assert from "node:assert/strict";
import { createAccountClosureRoute } from "../src/auth/public-account-closure-route.mjs";

const origin = "https://studio.example";
const cookie = "__Host-liveward_session=" + Buffer.alloc(32, 1).toString("base64url");
function fixture(approved = true, outcome = true) {
  let phase = 2;
  let calls = 0;
  const handle = createAccountClosureRoute({
    enabled: true,
    approved,
    origin,
    protectedSubject: "founder",
    store: {
      async status() {
        return { subject: "member", phase };
      },
      async cancel() {
        phase = 3;
        return true;
      },
    },
    async close(context) {
      assert.equal(context.verifiedSubject, "member");
      assert.equal(context.confirmed, true);
      if (phase !== 2) return false;
      phase = 3;
      calls++;
      return outcome;
    },
  });
  const request = (path, body, headers = {}) =>
    handle(
      new Request(origin + "/api/auth/account/closure/" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { request, calls: () => calls };
}

test("closure API requires policy, session origin, and explicit confirmation", async () => {
  const disabled = fixture(false);
  assert.equal((await disabled.request("status")).status, 404);
  const f = fixture();
  assert.equal((await f.request("status", undefined, { Cookie: "" })).status, 403);
  const foreign = { Origin: "https://foreign.example" };
  assert.equal((await f.request("confirm", { confirmation: "DELETE" }, foreign)).status, 403);
  assert.equal((await f.request("confirm", { confirmation: "delete" })).status, 403);
  const injected = { confirmation: "DELETE", subject: "founder" };
  assert.equal((await f.request("confirm", injected)).status, 403);
  assert.equal(f.calls(), 0);
  const status = await f.request("status");
  assert.deepEqual(await status.json(), { available: true, status: "verified" });
  const closed = await f.request("confirm", { confirmation: "DELETE" });
  assert.deepEqual(await closed.json(), { status: "closed" });
  assert.equal((await f.request("confirm", { confirmation: "DELETE" })).status, 403);
  assert.equal(f.calls(), 1);
});

test("cancelled closure proof cannot be used", async () => {
  const f = fixture();
  assert.equal((await f.request("cancel", {})).status, 200);
  assert.equal((await f.request("confirm", { confirmation: "DELETE" })).status, 403);
  assert.equal(f.calls(), 0);
});

test("closure API distinguishes pending receipt from an unknown source outcome", async () => {
  for (const [outcome, status] of [
    ["closed_pending_confirmation", 202],
    ["not_closed", 409],
    ["unconfirmed", 409],
  ]) {
    const f = fixture(true, outcome);
    const response = await f.request("confirm", { confirmation: "DELETE" });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { status: outcome });
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  }
});
