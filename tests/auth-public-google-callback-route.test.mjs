import test from "node:test";
import assert from "node:assert/strict";
import { createPublicGoogleCallbackRoute } from "../src/auth/public-google-callback-route.mjs";
const origin = "https://studio.example";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const state = token(1),
  flow = token(2),
  session = token(3);
const identity = { issuer: "https://accounts.google.com", subject: "fixture-account" };
const digestToken = async (v) =>
  typeof v === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v)
    ? Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))).toString(
        "base64url",
      )
    : null;
function fixture(over = {}) {
  const events = [];
  let used = false;
  const config = {
    mode: "public",
    origin,
    clientId: "123-test.apps.googleusercontent.com",
    clientSecret: "fixture-secret",
    clock: () => 1700000000000,
    digestToken,
    store: {
      async consume(v) {
        events.push(["consume", v]);
        if (used) return null;
        used = true;
        return { verifier: token(4), nonce: token(5), expiresAt: 1700000600 };
      },
      async commit(v) {
        events.push(["commit", v]);
        return true;
      },
    },
    createGoogleCallback:
      ({ consumeIntent }) =>
      async ({ state, sessionDigest, handoffId }) => {
        if (!(await consumeIntent({ state, sessionDigest, handoffId, now: 1700000000 })))
          return { status: "restart_required" };
        events.push(["verified"]);
        return { status: "identity_verified", identity, sessionDigest, handoffId };
      },
    issueSession: async ({ store, now, expiresAt }) => {
      if (
        !(await store.rotate({
          digest: await digestToken(session),
          previousDigest: null,
          now,
          expiresAt,
        }))
      )
        throw Error("unconfirmed");
      return `__Host-liveward_session=${session}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600`;
    },
    ...over,
  };
  const route = createPublicGoogleCallbackRoute(config);
  const req = (
    suffix = `?code=fixture&state=${state}`,
    cookie = `__Host-liveward_public_oauth=${flow}`,
    method = "GET",
    base = origin,
  ) =>
    new Request(base + "/api/auth/google/callback" + suffix, {
      method,
      headers: { Cookie: cookie },
    });
  return { route, req, events, config };
}
test("public callback emits secure cookie only after verified identity and commit", async () => {
  const f = fixture();
  const r = await f.route(f.req());
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/sign-in.html#complete");
  assert.match(r.headers.get("set-cookie"), /HttpOnly/);
  assert.deepEqual(
    f.events.map((v) => v[0]),
    ["consume", "verified", "commit"],
  );
  assert.equal(f.events[2][1].mode, "public");
  assert.equal(f.events[2][1].stateDigest, await digestToken(state));
  assert.equal(f.events[2][1].browserDigest, await digestToken(flow));
  assert.equal(f.events[2][1].previousDigest, null);
});
test("replay never emits a session cookie", async () => {
  const f = fixture();
  await f.route(f.req());
  const r = await f.route(f.req());
  assert.equal(r.headers.get("location"), "/sign-in.html#signin-failed");
  assert.equal(r.headers.get("set-cookie"), null);
});
test("controlled mode never calls provider or store", async () => {
  const f = fixture({ mode: "test" });
  assert.equal((await f.route(f.req())).status, 404);
  assert.equal(f.events.length, 0);
});
test("controlled cookie, existing account, duplicate flow and duplicate parameters are rejected", async () => {
  const f = fixture();
  for (const req of [
    f.req(undefined, `__Host-liveward_oauth=${flow}`),
    f.req(undefined, `__Host-liveward_public_oauth=${flow}; __Host-liveward_session=bad`),
    f.req(undefined, `__Host-liveward_public_oauth=${flow}; __Host-liveward_public_oauth=${flow}`),
    f.req(`?code=one&code=two&state=${state}`),
  ])
    assert.equal((await f.route(req)).headers.get("location"), "/sign-in.html#signin-failed");
  assert.equal(f.events.length, 0);
});
test("foreign origin and method are refused", async () => {
  const f = fixture();
  assert.equal(
    (await f.route(f.req(undefined, undefined, "GET", "https://foreign.example"))).status,
    404,
  );
  assert.equal((await f.route(f.req(undefined, undefined, "POST"))).status, 405);
  assert.equal(f.events.length, 0);
});
test("unconfirmed commit does not issue cookie or leak error", async () => {
  const f = fixture({ store: { consume: async () => ({}), commit: async () => false } });
  const r = await f.route(f.req());
  assert.equal(r.headers.get("location"), "/sign-in.html#signin-failed");
  assert.equal(r.headers.get("set-cookie"), null);
  assert.equal(await r.text(), "");
});
test("mismatched verifier handoff cannot issue a cookie", async () => {
  const f = fixture({
    createGoogleCallback: () => async () => ({
      status: "identity_verified",
      identity,
      handoffId: token(9),
      sessionDigest: token(8),
    }),
  });
  const r = await f.route(f.req());
  assert.equal(r.headers.get("set-cookie"), null);
  assert.equal(f.events.length, 0);
});
