import test from "node:test";
import assert from "node:assert/strict";
import { createPublicReconfirmationRoute } from "../src/auth/public-account-reconfirmation-route.mjs";
import { digestToken } from "../src/auth/session.mjs";

const origin = "https://studio.example";
const token = Buffer.alloc(32, 1).toString("base64url");
const cookie = "__Host-liveward_session=" + token;
const start = "/api/auth/google/reconfirm/start";
const callback = "/api/auth/google/reconfirm/callback";

function fixture(enabled = true) {
  let record;
  let active = true;
  let exchanges = 0;
  const clock = () => 1700000000000;
  const store = {
    async issue(value) {
      if (record || !active || value.sessionDigest !== (await digestToken(token))) return null;
      record = value;
      return { startedAt: 1700000000, expiresAt: 1700000300 };
    },
    async consume(value) {
      if (
        !active ||
        !record ||
        value.sessionDigest !== record.sessionDigest ||
        value.stateDigest !== record.stateDigest
      )
        return null;
      record = null;
      return { reconfirmation: { subject: "member" }, expiresAt: 1700000300 };
    },
    async markVerified() {
      return active;
    },
  };
  const handle = createPublicReconfirmationRoute({
    enabled,
    origin,
    clientId: "123456-fixture.apps.googleusercontent.com",
    clientSecret: "fixture",
    store,
    clock,
    callbackFactory: (options) => async (context) => {
      assert.equal(options.requireReconfirmation, true);
      const intent = await options.consumeIntent(context);
      if (!intent) return { status: "denied" };
      exchanges++;
      return {
        status: "identity_verified",
        sessionDigest: context.sessionDigest,
        handoffId: context.handoffId,
        identity: { issuer: "https://accounts.google.com", subject: "member" },
      };
    },
  });
  const begin = (headers = {}) =>
    handle(
      new Request(origin + start, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...headers,
        },
        body: "{}",
      }),
    );
  const finish = (state, session = cookie) =>
    handle(
      new Request(origin + callback + "?code=fixture&state=" + state, {
        headers: { Cookie: session },
      }),
    );
  return { begin, finish, revoke: () => (active = false), exchanges: () => exchanges };
}

test("reconfirmation route is off by default and denies foreign or duplicate cookies", async () => {
  assert.equal((await fixture(false).begin()).status, 404);
  const f = fixture();
  assert.equal((await f.begin({ Origin: "https://foreign.example" })).status, 403);
  assert.equal((await f.begin({ Cookie: cookie + "; " + cookie })).status, 403);
  assert.equal(f.exchanges(), 0);
});

test("reconfirmation URL is purpose-bound and callback is single use", async () => {
  const f = fixture();
  const response = await f.begin();
  assert.equal(response.status, 200);
  const value = await response.json();
  const url = new URL(value.authorizationUrl);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("redirect_uri"), origin + callback);
  assert.equal(url.searchParams.get("scope"), "openid");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.deepEqual(JSON.parse(url.searchParams.get("claims")), {
    id_token: { auth_time: { essential: true } },
  });
  assert.equal(url.searchParams.has("verifier"), false);
  const state = url.searchParams.get("state");
  const other = "__Host-liveward_session=" + Buffer.alloc(32, 2).toString("base64url");
  assert.equal((await f.finish(state, other)).status, 403);
  const verified = await f.finish(state);
  assert.deepEqual(await verified.json(), { status: "identity_verified" });
  assert.equal(verified.headers.get("Set-Cookie"), null);
  assert.equal((await f.finish(state)).status, 403);
  assert.equal(f.exchanges(), 1);
});

test("revoked session cannot complete reconfirmation", async () => {
  const f = fixture();
  const value = await (await f.begin()).json();
  f.revoke();
  const state = new URL(value.authorizationUrl).searchParams.get("state");
  assert.equal((await f.finish(state)).status, 403);
  assert.equal(f.exchanges(), 0);
});
