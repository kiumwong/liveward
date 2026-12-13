import test from "node:test";
import assert from "node:assert/strict";
import {
  CALLBACK_STAGES,
  createGoogleCallback,
  createGoogleKeyCache,
} from "../src/auth/google-callback.mjs";
import { createIntentFixture } from "./fixtures/oauth-intent-fixture.mjs";
const start = 1800000000;
const sessionDigest = "A".repeat(43);
const handoffId = "fixture-handoff-0001";
const clientId = "fixture-client";
const clientSecret = "fixture-secret";
const studioOrigin = "https://studio.example.invalid";
const pair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const key = {
  ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
  kid: "fixture-key",
  use: "sig",
};
const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
async function signed(nonce) {
  const body =
    enc({ alg: "RS256", kid: key.kid, typ: "JWT" }) +
    "." +
    enc({
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: "synthetic-user",
      nonce,
      iat: start - 1,
      exp: start + 300,
    });
  return (
    body +
    "." +
    Buffer.from(
      await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(body),
      ),
    ).toString("base64url")
  );
}
const json = (v, headers = {}) =>
  new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json", ...headers } });
async function fixture(fn, options = {}) {
  const store = createIntentFixture();
  let now = start;
  const intent = await store.create({ sessionDigest, handoffId, now });
  const token = await signed(options.wrongNonce ? "A".repeat(43) : intent.nonce);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (options.throwOn === url) throw TypeError("synthetic fetch failure");
    if (url === "https://oauth2.googleapis.com/token") {
      if (options.tokenResponse) return options.tokenResponse();
      if (options.advance) now += options.advance;
      return json({
        id_token: token,
        access_token: "never-return-me",
        refresh_token: "never-store-me",
      });
    }
    assert.equal(url, "https://www.googleapis.com/oauth2/v3/certs");
    if (options.keysResponse) return options.keysResponse();
    return json({ keys: [key] }, { "Cache-Control": "public, max-age=300", Age: "10" });
  };
  const stages = [];
  const callback = createGoogleCallback({
    clientId,
    clientSecret,
    studioOrigin,
    fetchImpl,
    clock: () => now,
    consumeIntent: (x) => store.consume(x),
    report: (stage) => stages.push(stage),
  });
  const req = { state: intent.state, code: "fixture-code", sessionDigest, handoffId };
  try {
    await fn({ callback, req, calls, intent, stages });
  } finally {
    store.close();
  }
}
test("callback exchanges only at fixed endpoints with server-held PKCE and returns identity only", async () =>
  fixture(async ({ callback, req, calls }) => {
    const result = await callback(req);
    assert.deepEqual(result, {
      status: "identity_verified",
      identity: { issuer: "https://accounts.google.com", subject: "synthetic-user" },
      handoffId,
      sessionDigest,
    });
    assert.equal(calls.length, 2);
    const post = calls[0].init;
    assert.equal(post.redirect, "manual");
    assert.equal(post.method, "POST");
    assert.equal(post.body.get("redirect_uri"), studioOrigin + "/api/auth/google/callback");
    assert.equal(post.body.get("client_secret"), clientSecret);
    assert.match(post.body.get("code_verifier"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(post.body.get("code"), req.code);
    assert.equal(calls[1].init.redirect, "manual");
  }));
test("wrong initiating session or handoff cannot exchange; correct one still works", async () =>
  fixture(async ({ callback, req, calls }) => {
    assert.deepEqual(await callback({ ...req, sessionDigest: "B".repeat(43) }), {
      status: "restart_required",
    });
    assert.deepEqual(await callback({ ...req, handoffId: "fixture-handoff-0002" }), {
      status: "restart_required",
    });
    assert.equal(calls.length, 0);
    assert.equal((await callback(req)).status, "identity_verified");
  }));
test("concurrent duplicate callback has exactly one exchange", async () =>
  fixture(async ({ callback, req, calls }) => {
    const results = await Promise.all([callback(req), callback(req)]);
    assert.equal(results.filter((x) => x.status === "identity_verified").length, 1);
    assert.equal(calls.filter((c) => c.init.method === "POST").length, 1);
    assert.equal((await callback(req)).status, "restart_required");
  }));
test("provider error consumes intent and redacts provider body; never re-exchanges", async () =>
  fixture(
    async ({ callback, req, calls }) => {
      assert.deepEqual(await callback(req), { status: "restart_required" });
      assert.deepEqual(await callback(req), { status: "restart_required" });
      assert.equal(calls.length, 1);
    },
    { tokenResponse: () => new Response("sensitive echoed code", { status: 502 }) },
  ));
test("wrong token nonce and expiration during exchange fail closed", async () => {
  for (const options of [{ wrongNonce: true }, { advance: 601 }])
    await fixture(
      async ({ callback, req }) =>
        assert.deepEqual(await callback(req), { status: "restart_required" }),
      options,
    );
});
test("oversized streamed token response fails without returning data", async () =>
  fixture(
    async ({ callback, req, calls }) => {
      assert.deepEqual(await callback(req), { status: "restart_required" });
      assert.equal(calls.length, 1);
    },
    { tokenResponse: () => json({ id_token: "x".repeat(66000) }) },
  ));
test("key cache shares one fresh fetch and returns defensive copies; expires using Age", async () => {
  let now = start,
    count = 0;
  const get = createGoogleKeyCache({
    clock: () => now,
    fetchImpl: async () => {
      count++;
      return json({ keys: [key] }, { "Cache-Control": "public,max-age=20", Age: "5" });
    },
  });
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(count, 1);
  assert.equal(a.validUntil, start + 15);
  a.jwks.keys.length = 0;
  assert.equal(b.jwks.keys.length, 1);
  now += 14;
  assert.equal((await get()).jwks.keys.length, 1);
  assert.equal(count, 1);
  now++;
  await get();
  assert.equal(count, 2);
});
test("expired cache cannot serve stale keys when refresh fails", async () => {
  let now = start,
    count = 0;
  const get = createGoogleKeyCache({
    clock: () => now,
    fetchImpl: async () => {
      if (count++) throw Error("network");
      return json({ keys: [key] }, { "Cache-Control": "max-age=1" });
    },
  });
  await get();
  now++;
  await assert.rejects(get);
});
test("ambiguous or no-store cache policy and untrusted origin are rejected", async () => {
  for (const policy of ["no-store, max-age=300", "max-age=10,max-age=20", "public"]) {
    const get = createGoogleKeyCache({
      clock: () => start,
      fetchImpl: async () => json({ keys: [key] }, { "Cache-Control": policy }),
    });
    await assert.rejects(get);
  }
  assert.throws(() =>
    createGoogleCallback({
      clientId,
      clientSecret,
      studioOrigin: "https://studio.example.invalid/path",
      fetchImpl: () => {},
      clock: () => start,
      consumeIntent: () => {},
    }),
  );
});

// LW61-ACCEPTANCE-31: each synthetic fault reports one fixed stage word and
// nothing else, and the caller still sees only restart_required.
test("failures report a fixed stage word only; success reports nothing", async () => {
  const TOKEN = "https://oauth2.googleapis.com/token";
  const KEYS = "https://www.googleapis.com/oauth2/v3/certs";
  const cases = [
    ["exchange", { throwOn: TOKEN }],
    ["exchange", { tokenResponse: () => new Response("echo", { status: 400 }) }],
    [
      "exchange",
      {
        tokenResponse: () =>
          new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }),
      },
    ],
    ["token_response", { tokenResponse: () => json({ access_token: "only" }) }],
    ["keys", { throwOn: KEYS }],
    ["keys", { keysResponse: () => json({ keys: [key] }, { "Cache-Control": "no-store" }) }],
    ["clock", { advance: 601 }],
    ["verify", { wrongNonce: true }],
  ];
  for (const [expected, options] of cases)
    await fixture(async ({ callback, req, stages }) => {
      assert.deepEqual(await callback(req), { status: "restart_required" });
      assert.deepEqual(stages, [expected], JSON.stringify(Object.keys(options)));
      assert.ok(CALLBACK_STAGES.includes(stages[0]));
    }, options);
  await fixture(async ({ callback, req, stages }) => {
    assert.deepEqual(await callback({ ...req, sessionDigest: "B".repeat(43) }), {
      status: "restart_required",
    });
    assert.deepEqual(stages, ["intent"]);
    stages.length = 0;
    assert.deepEqual(await callback({ ...req, state: "bad" }), { status: "restart_required" });
    assert.deepEqual(stages, ["input"]);
    stages.length = 0;
    assert.equal((await callback(req)).status, "identity_verified");
    assert.deepEqual(stages, []);
  });
});

test("a clock change during token verification reports clock_changed and returns no identity", async () => {
  const store = createIntentFixture();
  const intent = await store.create({ sessionDigest, handoffId, now: start });
  const token = await signed(intent.nonce);
  let verifying = false;
  const stages = [];
  const callback = createGoogleCallback({
    clientId,
    clientSecret,
    studioOrigin,
    // The clock moves on only once the keys are in hand, i.e. across the
    // verification step; every earlier read sees the start second.
    clock: () => (verifying ? start + 1 : start),
    fetchImpl: async (url) => {
      if (url === "https://oauth2.googleapis.com/token") return json({ id_token: token });
      return json({ keys: [key] }, { "Cache-Control": "public, max-age=300" });
    },
    consumeIntent: async (x) => {
      const out = await store.consume(x);
      return out;
    },
    report: (stage) => stages.push(stage),
  });
  const realVerify = crypto.subtle.verify.bind(crypto.subtle);
  crypto.subtle.verify = async (...args) => {
    const ok = await realVerify(...args);
    verifying = true;
    return ok;
  };
  try {
    const result = await callback({
      state: intent.state,
      code: "fixture-code",
      sessionDigest,
      handoffId,
    });
    assert.deepEqual(result, { status: "restart_required" });
    assert.deepEqual(stages, ["clock_changed"]);
  } finally {
    crypto.subtle.verify = realVerify;
    store.close();
  }
});
