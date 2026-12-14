import test from "node:test";
import assert from "node:assert/strict";
import { createAccountClosureClient } from "../public/account-closure-client.js";

const origin = "https://studio.example";
const secret = Buffer.alloc(32, 1).toString("base64url");
function fixture() {
  const requests = [];
  const destinations = [];
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: "123456-fixture.apps.googleusercontent.com",
    redirect_uri: origin + "/api/auth/google/reconfirm/callback",
    response_type: "code",
    scope: "openid",
    state: secret,
    nonce: secret,
    code_challenge: secret,
    code_challenge_method: "S256",
    prompt: "select_account",
    claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }),
  });
  let result = { status: "allocated", authorizationUrl: url.href };
  let status = 200;
  const client = createAccountClosureClient({
    origin,
    navigate: (value) => destinations.push(value),
    async fetchImpl(path, init) {
      requests.push({ path, init });
      return Response.json(result, { status });
    },
  });
  return {
    client,
    url,
    requests,
    destinations,
    set(value, code = 200) {
      result = value;
      status = code;
    },
  };
}

test("closure client validates verification URL and denies alternate scopes", async () => {
  const f = fixture();
  await f.client.begin();
  assert.equal(f.destinations.length, 1);
  f.url.searchParams.set("scope", "openid email profile");
  f.set({ status: "allocated", authorizationUrl: f.url.href });
  await assert.rejects(f.client.begin());
  assert.equal(f.destinations.length, 1);
});

test("closure client sends exact same-origin confirmation and does not claim erasure", async () => {
  const f = fixture();
  f.set({ available: true, status: "verified", subject: "private" });
  assert.deepEqual(await f.client.status(), { available: true, status: "verified" });
  f.set({ status: "closed" });
  assert.deepEqual(await f.client.confirm(), { status: "closed" });
  const request = f.requests.at(-1);
  assert.equal(request.path, "/api/auth/account/closure/confirm");
  assert.equal(request.init.credentials, "same-origin");
  assert.equal(request.init.headers["X-Liveward-Mutation"], "1");
  assert.deepEqual(JSON.parse(request.init.body), { confirmation: "DELETE" });
  f.set({ status: "deleted" });
  await assert.rejects(f.client.confirm());
});

test("client accepts only exact closure outcome and HTTP status combinations", async () => {
  const f = fixture();
  for (const [status, code] of [
    ["closed_pending_confirmation", 202],
    ["not_closed", 409],
    ["unconfirmed", 409],
  ]) {
    f.set({ status }, code);
    assert.deepEqual(await f.client.confirm(), { status });
  }
  f.set({ status: "closed" }, 202);
  await assert.rejects(f.client.confirm());
  f.set({ status: "closed_pending_confirmation" }, 200);
  await assert.rejects(f.client.confirm());
});
