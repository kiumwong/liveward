import test from "node:test";
import assert from "node:assert/strict";
import { createStudioAuth } from "../public/auth-session.js";

const now = 1800000000000;
const expiresAt = new Date(now + 60000).toISOString();
const json = (value, status = 200) => Response.json(value, { status });
const client = (fetchImpl) => createStudioAuth({ fetchImpl, clock: () => now });

test("reads the same-origin session without exposing credentials or entitlements", async () => {
  const auth = client(async (path, init) => {
    assert.equal(path, "/api/auth/session");
    assert.deepEqual(init, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    return json({
      status: "authenticated",
      actor: "member",
      expiresAt,
      capabilities: { publish: true },
    });
  });
  assert.deepEqual(await auth.session(), { status: "authenticated", expiresAt });
});

test("anonymous, expired, disabled and unavailable remain distinct", async () => {
  assert.deepEqual(await client(async () => json({ status: "anonymous" })).session(), {
    status: "anonymous",
  });
  assert.deepEqual(
    await client(async () =>
      json({ status: "authenticated", actor: "member", expiresAt: new Date(now).toISOString() }),
    ).session(),
    { status: "expired" },
  );
  assert.deepEqual(await client(async () => json({}, 404)).session(), { status: "disabled" });
  assert.deepEqual(await client(async () => json({}, 503)).session(), { status: "unavailable" });
});

test("malformed response or guest cannot establish a signed-in account", async () => {
  for (const value of [
    null,
    {},
    { status: "authenticated", actor: "guest", expiresAt },
    { status: "authenticated", actor: "member", expiresAt: "invalid" },
  ]) {
    assert.deepEqual(await client(async () => json(value)).session(), { status: "unavailable" });
  }
  assert.deepEqual(await client(async () => new Response("bad JSON")).session(), {
    status: "unavailable",
  });
  assert.deepEqual(
    await client(async () => {
      throw Error("offline");
    }).session(),
    { status: "unavailable" },
  );
});

test("logout uses the existing mutation guard and checks the session after acknowledgment", async () => {
  const calls = [];
  const auth = client(async (path, init) => {
    calls.push(path);
    if (path === "/api/auth/logout") {
      assert.deepEqual(init, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
        body: "{}",
      });
      return json({ status: "signed_out" });
    }
    return json({ status: "anonymous" });
  });
  assert.deepEqual(await auth.logout(), { status: "anonymous" });
  assert.deepEqual(calls, ["/api/auth/logout", "/api/auth/session"]);
});

test("lost logout response is unknown, never retried silently", async () => {
  let calls = 0;
  const auth = client(async () => {
    calls++;
    throw Error("lost acknowledgment");
  });
  assert.deepEqual(await auth.logout(), { status: "unavailable" });
  assert.equal(calls, 1);
});

test("logout fails closed when a session remains or cannot be checked", async () => {
  for (const result of [
    json({ status: "authenticated", actor: "member", expiresAt }),
    json({ status: "authenticated", actor: "member", expiresAt: new Date(now).toISOString() }),
    json({}, 503),
    json({}, 404),
  ]) {
    const auth = client(async (path) =>
      path === "/api/auth/logout" ? json({ status: "signed_out" }) : result,
    );
    assert.deepEqual(await auth.logout(), { status: "unavailable" });
  }
});
