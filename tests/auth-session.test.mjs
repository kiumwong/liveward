import test from "node:test";
import assert from "node:assert/strict";
import {
  digestToken,
  readSessionCookie,
  issueSession,
  getSession,
  clearSessionCookie,
} from "../src/auth/session.mjs";
const now = 1700000000000;
const name = "__Host-liveward_session";
const token = "A".repeat(43);
const header = `${name}=${token}`;
const account = { kind: "account", id: "fictional-account", active: true, role: "member" };
const guest = { kind: "guest", id: "fictional-admission", active: true, expiresAt: now + 5000 };
const record = (principal = account, overrides = {}) => ({
  revoked: false,
  expiresAt: now + 10000,
  principalId: principal.id,
  principalKind: principal.kind,
  principal,
  ...overrides,
});
const read = (value, capacity = "unknown") =>
  getSession({ store: { lookupActive: async () => value }, cookieHeader: header, now, capacity });

test("reject malformed, duplicate and noncanonical cookies", async () => {
  assert.equal(readSessionCookie(header), token);
  assert.equal(readSessionCookie(header + "; " + header), null);
  assert.equal(readSessionCookie(`${name}=${"A".repeat(42)}B`), null);
  assert.equal(await digestToken("x"), null);
  assert.equal(readSessionCookie("other=anything"), null);
});
test("lookup receives only digest; anonymous input never hits storage", async () => {
  let count = 0;
  const store = {
    lookupActive: async (value) => {
      count++;
      assert.equal(value, await digestToken(token));
      assert.notEqual(value, token);
      return record();
    },
  };
  assert.equal((await getSession({ store, cookieHeader: "invalid", now })).status, "anonymous");
  assert.equal(count, 0);
  assert.equal((await getSession({ store, cookieHeader: header, now })).actor, "member");
  assert.equal(count, 1);
});
test("current account role overrides spoofed session role", async () => {
  const value = await read(record(account, { role: "founder" }), "available");
  assert.equal(value.actor, "member");
  assert.equal(value.capabilities.manageInvites, false);
  assert.equal(value.capabilities.publish, true);
});
test("founder privileges require active server principal", async () => {
  assert.equal(
    (await read(record({ ...account, role: "founder" }))).capabilities.manageInvites,
    true,
  );
  assert.equal(
    (await read(record({ ...account, active: false, role: "founder" }))).actor,
    "visitor",
  );
});
test("expired or revoked sessions and principal mismatch deny all", async () => {
  for (const value of [
    record(account, { expiresAt: now }),
    record(account, { revoked: true }),
    record(account, { principalId: "wrong" }),
    record(account, { principalKind: "guest" }),
  ]) {
    assert.equal((await read(value, "available")).capabilities.generate, false);
  }
});
test("guest expiry bounds session; no publish, admin, or refinement allowance", async () => {
  const value = await read(record(guest), "available");
  assert.equal(value.actor, "guest");
  assert.equal(value.expiresAt, new Date(guest.expiresAt).toISOString());
  assert.deepEqual(value.capabilities, {
    generate: false,
    refine: false,
    manageInvites: false,
    publish: false,
  });
  assert.equal((await read(record({ ...guest, expiresAt: now }))).actor, "visitor");
});
test("unknown or exhausted quota never enables AI", async () => {
  for (const capacity of ["unknown", "unavailable", "invented"])
    assert.equal((await read(record(), capacity)).capabilities.generate, false);
});
test("storage outage differs from anonymous and denies all", async () => {
  const value = await getSession({
    store: {
      lookupActive: async () => {
        throw new Error("private detail");
      },
    },
    cookieHeader: header,
    now,
  });
  assert.equal(value.status, "unavailable");
  assert.ok(Object.values(value.capabilities).every((x) => x === false));
  assert.ok(!JSON.stringify(value).includes("private detail"));
});
test("issuance gives host-only secure cookie and digest-only rotation", async () => {
  let operation;
  const store = {
    rotate: async (value) => {
      operation = value;
      return true;
    },
  };
  const cookie = await issueSession({
    store,
    principal: { ...account, role: "founder" },
    previousToken: token,
    now,
    expiresAt: now + 60000,
  });
  const next = readSessionCookie(cookie.split(";")[0]);
  assert.ok(next && next !== token);
  assert.equal(operation.digest, await digestToken(next));
  assert.equal(operation.previousDigest, await digestToken(token));
  assert.deepEqual(operation.principal, { kind: "account", id: account.id });
  assert.ok(!JSON.stringify(operation).includes(next));
  assert.match(cookie, /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=60$/);
  assert.ok(!cookie.includes("Domain="));
});
test("unconfirmed issuance throws and emits no cookie", async () => {
  await assert.rejects(
    issueSession({
      store: { rotate: async () => false },
      principal: account,
      now,
      expiresAt: now + 1000,
    }),
    /outcome unavailable/,
  );
});
test("invalid issuance inputs fail before storage", async () => {
  const store = { rotate: async () => assert.fail("unexpected write") };
  await assert.rejects(
    issueSession({ store, principal: account, now, expiresAt: now }),
    /lifetime/,
  );
  await assert.rejects(
    issueSession({ store, principal: { kind: "founder", id: "fake" }, now, expiresAt: now + 1000 }),
    /principal/,
  );
  await assert.rejects(
    issueSession({ store, principal: account, previousToken: "bad", now, expiresAt: now + 1000 }),
    /prior session/,
  );
});
test("cookie clearing retains secure host-only attributes", () => {
  assert.equal(clearSessionCookie(), `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
});
