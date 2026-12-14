import test from "node:test";
import assert from "node:assert/strict";
import { createPublicAuthClient, mountPublicAccount } from "../public/studio-public-auth.js";
const now = Date.now(),
  origin = "https://studio.example",
  intent = "A".repeat(43);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const available = { status: "available" };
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
test("challenge checks exact action and expiry and sends no bearer", async () => {
  const { client, calls } = setup([available, challenge]);
  assert.deepEqual(await client.challenge(), challenge);
  assert.equal(calls[1].options.headers["X-Liveward-Mutation"], "1");
  assert.equal(calls[1].options.headers.Authorization, undefined);
  assert.equal(calls[1].options.body, "{}");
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
    available,
    { status: "signed_out" },
    available,
    { status: "authenticated", actor: "member", expiresAt: new Date(now + 100000).toISOString() },
  ]);
  assert.deepEqual(await client.logout(), { status: "unavailable" });
});
test("logout confirms anonymous", async () => {
  const { client } = setup([
    available,
    { status: "signed_out" },
    available,
    { status: "anonymous" },
  ]);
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
  assert.equal(details.textContent, "Example Member");
  assert.equal(details.hidden, false);
  await logout.handlers.click();
  assert.equal(details.textContent, "");
  assert.equal(details.hidden, true);
  assert.equal(signIn.hidden, false);
  assert.equal(landingSignIn.hidden, false);
});

test("terminal closure suppresses stale profile, sign-in and logout in the current tab", async () => {
  const el = () => ({
    hidden: false,
    textContent: "",
    handlers: {},
    addEventListener(type, fn) {
      this.handlers[type] = fn;
    },
  });
  for (const detail of ["closed", "uncertain"]) {
    const section = el(),
      state = el(),
      signIn = el(),
      landingSignIn = el(),
      refresh = el(),
      logout = el(),
      details = el(),
      win = el();
    let reads = 0;
    let mutations = 0;
    let release;
    const profile = { status: "authenticated", profile: { name: "Example Member" } };
    mountPublicAccount({
      client: {
        session: async () => {
          reads++;
          return reads === 1 ? profile : new Promise((resolve) => (release = resolve));
        },
        logout: async () => {
          mutations++;
          return { status: "anonymous" };
        },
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
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(details.textContent, "Example Member");
    const pending = win.handlers.focus();
    section.handlers["liveward:closure-outcome"]({ detail });
    release(profile);
    await pending;
    await refresh.handlers.click();
    await logout.handlers.click();
    assert.equal(reads, 2);
    assert.equal(mutations, 0);
    assert.equal(details.textContent, "");
    assert.equal(details.hidden, true);
    assert.equal(signIn.hidden, true);
    assert.equal(landingSignIn.hidden, true);
    assert.equal(logout.hidden, true);
    assert.equal(refresh.hidden, true);
    assert.match(state.textContent, detail === "closed" ? /Account closed/ : /status uncertain/);
  }
});

test("landing sign-in stays hidden for disabled or unavailable public auth", async () => {
  const el = () => ({ hidden: false, textContent: "", addEventListener() {} });
  for (const status of ["disabled", "unavailable"]) {
    const landingSignIn = el();
    const signIn = el();
    mountPublicAccount({
      client: { session: async () => ({ status }) },
      section: el(),
      state: el(),
      signIn,
      landingSignIn,
      refresh: el(),
      logout: el(),
      win: el(),
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(landingSignIn.hidden, true);
    assert.equal(signIn.hidden, true);
  }
});
