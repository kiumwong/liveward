import test from "node:test";
import assert from "node:assert/strict";
import { createPublicAuthClient, mountPublicAccount } from "../public/studio-public-auth.js";
import { createAuthDispatcher } from "../src/auth/public-google-runtime.mjs";
import { digestToken } from "../src/auth/session.mjs";
const now = Date.now(),
  origin = "https://studio.example",
  intent = "A".repeat(43);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const available = { status: "available" };
const anonymous = {
  status: "anonymous",
  actor: "visitor",
  expiresAt: null,
  capacity: "unknown",
  capabilities: { generate: false, refine: false, manageInvites: false, publish: false },
};
const challenge = {
  status: "challenge",
  intent,
  siteKey: "site_test",
  action: "google_signin",
  expiresAt: now + 100000,
};
const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
url.search = new URLSearchParams({
  client_id: "123-abc.apps.googleusercontent.com",
  redirect_uri: origin + "/api/auth/google/callback",
  response_type: "code",
  scope: "openid email profile",
  state: intent,
  nonce: intent,
  code_challenge: intent,
  code_challenge_method: "S256",
});
const setup = (values) => {
  const calls = [];
  return {
    calls,
    client: createPublicAuthClient({
      origin,
      clock: () => now,
      fetchImpl: async (path, options) => {
        calls.push({ path, options });
        const v = values.shift();
        if (v instanceof Error) throw v;
        return response(v.body ?? v, v.code ?? 200);
      },
    }),
  };
};
test("test mode 404 prevents session lookup", async () => {
  const { client, calls } = setup([{ body: {}, code: 404 }]);
  assert.deepEqual(await client.session(), { status: "disabled" });
  assert.equal(calls.length, 1);
});
test("session only accepts public member and strips permissions", async () => {
  const { client } = setup([
    available,
    {
      status: "authenticated",
      actor: "member",
      expiresAt: new Date(now + 100000).toISOString(),
      capabilities: { publish: true },
    },
  ]);
  assert.deepEqual(await client.session(), { status: "authenticated" });
});
test("founder session cannot appear public", async () => {
  const { client } = setup([
    available,
    { status: "authenticated", actor: "founder", expiresAt: new Date(now + 100000).toISOString() },
  ]);
  assert.deepEqual(await client.session(), { status: "unavailable" });
});
test("challenge checks exact action and sends no bearer", async () => {
  const { client, calls } = setup([available, challenge]);
  assert.deepEqual(await client.challenge(), { ...challenge, expiresAt: now + 300000 });
  assert.equal(calls[1].options.headers["X-Liveward-Mutation"], "1");
  assert.equal(calls[1].options.headers.Authorization, undefined);
  assert.equal(calls[1].options.body, "{}");
});
test("a device clock ahead of or behind the server does not block sign-in", async () => {
  // Offsets are server time minus device time, in milliseconds.
  for (const offset of [1, 500, 120000, 3600000, -120000, -3600000]) {
    const { client } = setup([
      available,
      { ...challenge, expiresAt: now + offset + 300000 },
      { status: "allocated", authorizationUrl: url.href },
    ]);
    const issued = await client.challenge();
    assert.equal(issued.status, "challenge", `offset ${offset}`);
    assert.equal((await client.start(issued, "token")).status, "allocated", `offset ${offset}`);
  }
});
test("challenge with a malformed action or expiry is refused", async () => {
  for (const bad of [{ action: "other" }, { expiresAt: null }, { expiresAt: 0 }]) {
    const { client } = setup([available, { ...challenge, ...bad }]);
    assert.deepEqual(await client.challenge(), { status: "unavailable" });
  }
});
test("expired challenge denied before provider request", async () => {
  const { client, calls } = setup([]);
  assert.deepEqual(await client.start({ ...challenge, expiresAt: now }, "token"), {
    status: "unavailable",
  });
  assert.equal(calls.length, 0);
});
test("fixed Google URL and exact payload", async () => {
  const { client, calls } = setup([{ status: "allocated", authorizationUrl: url.href }]);
  assert.deepEqual(await client.start(challenge, "token"), {
    status: "allocated",
    authorizationUrl: url.href,
  });
  assert.deepEqual(JSON.parse(calls[0].options.body), { intent, token: "token" });
});
test("rejects foreign redirect and unknown Google parameters", async () => {
  for (const bad of [
    "https://evil.example/",
    url.href + "&next=https://evil.example",
    url.href + "&state=" + intent,
  ]) {
    const { client } = setup([{ status: "allocated", authorizationUrl: bad }]);
    assert.deepEqual(await client.start(challenge, "token"), { status: "unavailable" });
  }
});
test("network failure not retried", async () => {
  const { client, calls } = setup([new Error("network")]);
  assert.deepEqual(await client.start(challenge, "token"), { status: "unavailable" });
  assert.equal(calls.length, 1);
});
test("logout requires subsequent anonymous confirmation", async () => {
  const { client } = setup([
    { status: "signed_out" },
    { status: "authenticated", actor: "member", expiresAt: new Date(now + 100000).toISOString() },
  ]);
  assert.deepEqual(await client.logout(), { status: "unavailable" });
});
test("logout confirms anonymous", async () => {
  const { client } = setup([{ status: "signed_out" }, anonymous]);
  assert.deepEqual(await client.logout(), { status: "anonymous" });
});
test("profile refresh does not reload or inspect draft", async () => {
  const el = () => ({
    hidden: false,
    textContent: "",
    handlers: {},
    addEventListener(type, fn) {
      this.handlers[type] = fn;
    },
  });
  const section = el(),
    state = el(),
    signIn = el(),
    landingSignIn = el(),
    refresh = el(),
    logout = el(),
    details = el(),
    win = el();
  let count = 0;
  mountPublicAccount({
    client: {
      session: async () =>
        ++count === 1
          ? { status: "anonymous" }
          : { status: "authenticated", profile: { name: "Example Member" } },
      logout: async () => ({ status: "anonymous" }),
      availability: async () => available,
    },
    section,
    state,
    signIn,
    landingSignIn,
    refresh,
    logout,
    details,
    win,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(signIn.hidden, false);
  assert.equal(landingSignIn.hidden, false);
  await win.handlers.focus();
  assert.equal(landingSignIn.hidden, true);
  assert.equal(logout.hidden, false);
  assert.equal(details.textContent, "Name: Example Member");
  assert.equal(details.hidden, false);
  await logout.handlers.click();
  assert.equal(details.textContent, "");
  assert.equal(details.hidden, true);
  assert.equal(signIn.hidden, false);
  assert.equal(landingSignIn.hidden, false);
});

test("landing sign-in stays hidden for disabled or unavailable public auth", async () => {
  const el = () => ({ hidden: false, textContent: "", addEventListener() {} });
  for (const status of ["disabled", "unavailable"]) {
    const landingSignIn = el();
    const signIn = el();
    const logout = el();
    const details = el();
    mountPublicAccount({
      client: { session: async () => ({ status }) },
      section: el(),
      state: el(),
      signIn,
      landingSignIn,
      refresh: el(),
      logout,
      details,
      win: el(),
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(landingSignIn.hidden, true);
    assert.equal(signIn.hidden, true);
    assert.equal(logout.hidden, status === "disabled");
    assert.equal(details.hidden, true);
  }
});

test("existing session is readable while provider status is unavailable", async () => {
  const { client } = setup([
    { code: 503, body: { status: "unavailable" } },
    { status: "authenticated", actor: "member", expiresAt: new Date(now + 100000).toISOString() },
  ]);
  assert.deepEqual(await client.session(), { status: "authenticated" });
});

test("anonymous account does not see sign-in when provider status is unavailable", async () => {
  const { client } = setup([{ code: 503, body: { status: "unavailable" } }, anonymous]);
  assert.deepEqual(await client.session(), { status: "unavailable" });
});

test("logout bypasses provider readiness and confirms exact anonymous state", async () => {
  const { client, calls } = setup([{ status: "signed_out" }, anonymous]);
  assert.deepEqual(await client.logout(), { status: "anonymous" });
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/api/auth/google/public/logout", "/api/auth/google/public/session"],
  );
  assert.equal(calls[0].options.headers["X-Liveward-Mutation"], "1");
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[0].options.credentials, "same-origin");
});

test("malformed acknowledgement, ambiguous anonymous state and unavailable confirmation never claim logout", async () => {
  for (const values of [
    [{ status: "signed_out", unexpected: true }],
    [{ status: "signed_out" }, { status: "anonymous" }],
    [{ status: "signed_out" }, { ...anonymous, actor: "member" }],
    [{ status: "signed_out" }, { code: 503, body: { status: "unavailable" } }],
    [{ body: {}, code: 404 }],
  ]) {
    const { client } = setup(values);
    assert.deepEqual(await client.logout(), { status: "unavailable" });
  }
});

test("runtime logout remains revocable with missing OAuth provider config", async () => {
  let active = true;
  let writes = 0;
  const db = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          return active ? { expires_at: now + 100000, profile_json: null } : null;
        },
      };
    },
    async batch(statements) {
      active = false;
      writes += statements.length;
      return statements.map(() => ({ success: true }));
    },
  };
  const dispatch = createAuthDispatcher(
    {
      GOOGLE_AUTH_MODE: "public",
      PUBLIC_GOOGLE_AUTH_ENABLED: "true",
      STUDIO_ORIGIN: origin,
      DB: db,
    },
    { digestToken, clock: () => now },
  );
  const paths = [];
  const client = createPublicAuthClient({
    origin,
    clock: () => now,
    fetchImpl: async (path, options) => {
      paths.push(path);
      const headers = new Headers(options.headers);
      headers.set("Origin", origin);
      headers.set("Sec-Fetch-Site", "same-origin");
      if (active)
        headers.set(
          "Cookie",
          "__Host-liveward_session=" + Buffer.alloc(32, 1).toString("base64url"),
        );
      return dispatch(new Request(origin + path, { ...options, headers }));
    },
  });
  assert.equal((await client.availability()).status, "unavailable");
  assert.equal((await client.session()).status, "authenticated");
  assert.deepEqual(await client.logout(), { status: "anonymous" });
  assert.equal(writes, 3);
  assert.equal(active, false);
  assert.deepEqual(paths.slice(-2), [
    "/api/auth/google/public/logout",
    "/api/auth/google/public/session",
  ]);
});

test("rapid refresh clears profile immediately and discards an in-flight account snapshot", async () => {
  const el = () => ({
    hidden: false,
    textContent: "",
    handlers: {},
    addEventListener(type, fn) {
      this.handlers[type] = fn;
    },
  });
  const requests = [];
  const details = el(),
    state = el(),
    refresh = el(),
    logout = el(),
    win = el();
  mountPublicAccount({
    client: { session: () => new Promise((resolve) => requests.push(resolve)) },
    section: el(),
    state,
    signIn: el(),
    refresh,
    logout,
    details,
    win,
  });
  requests.shift()({
    status: "authenticated",
    profile: { name: "Account A", email: "a@example.test", email_verified: true },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(details.textContent, /Account A/);
  assert.match(details.textContent, /Google verified/);
  const first = refresh.handlers.click();
  assert.equal(details.hidden, true);
  assert.equal(details.textContent, "");
  assert.equal(logout.disabled, true);
  await win.handlers.focus();
  requests.shift()({ status: "authenticated", profile: { name: "Account A" } });
  await first;
  assert.equal(details.hidden, true);
  assert.equal(requests.length, 1);
  requests.shift()({
    status: "authenticated",
    profile: { name: "Account B", email: "b@example.test", email_verified: false },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(details.textContent, /Account B/);
  assert.match(details.textContent, /not verified/);
  assert.doesNotMatch(details.textContent, /Account A/);
  const unavailable = refresh.handlers.click();
  requests.shift()({ status: "unavailable" });
  await unavailable;
  assert.equal(details.hidden, true);
  assert.equal(details.textContent, "");
});
