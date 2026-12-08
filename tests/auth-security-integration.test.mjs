import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { issueSession, getSession, readSessionCookie, digestToken } from "../src/auth/session.mjs";
import {
  initializeSessionFixture,
  sessionStoreFixture,
} from "./fixtures/session-store-fixture.mjs";
import { allowSessionMutation } from "../src/auth/request-security.mjs";

const origin = "https://studio.example.test";
const now = 1700000000000;
const member = { kind: "account", id: "member" };
const founder = { kind: "account", id: "founder" };
const guest = { kind: "guest", id: "guest" };
const cookieHeader = (cookie) => cookie.split(";")[0];
const fixture = (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initializeSessionFixture(db);
  db.prepare("INSERT INTO principals VALUES(?,?,?,?,?)").run(
    "account",
    "member",
    1,
    "member",
    null,
  );
  db.prepare("INSERT INTO principals VALUES(?,?,?,?,?)").run(
    "account",
    "founder",
    1,
    "founder",
    null,
  );
  db.prepare("INSERT INTO principals VALUES(?,?,?,?,?)").run("guest", "guest", 1, null, now + 5000);
  return { db, store: sessionStoreFixture(db) };
};
const issue = (store, principal = member, previousToken = null, expiresAt = now + 4000) =>
  issueSession({ store, principal, previousToken, now, expiresAt });
const read = (store, cookie) =>
  getSession({ store, cookieHeader: cookieHeader(cookie), now, capacity: "available" });

test("same-origin JSON mutation passes; cross-origin or simple requests fail closed", () => {
  const valid = {
    Origin: origin,
    "Content-Type": "application/json",
    "X-Liveward-Mutation": "1",
    "Sec-Fetch-Site": "same-origin",
  };
  const check = (headers, method = "POST", url = origin + "/api/example") =>
    allowSessionMutation(new Request(url, { method, headers }), origin);
  assert.equal(check(valid), true);
  for (const headers of [
    { ...valid, Origin: "https://evil.example.test" },
    { ...valid, Origin: "null" },
    { ...valid, "Sec-Fetch-Site": "same-site" },
    { ...valid, "Content-Type": "text/plain" },
    { ...valid, "X-Liveward-Mutation": "" },
  ])
    assert.equal(check(headers), false);
  const missing = { ...valid };
  delete missing.Origin;
  assert.equal(check(missing), false);
  assert.equal(check(valid, "GET"), false);
  assert.equal(check(valid, "POST", "https://evil.example.test/api/example"), false);
  assert.equal(
    allowSessionMutation(new Request(origin, { method: "POST", headers: valid }), origin + "/"),
    false,
  );
});

test("rotation is one-use and old cookie cannot authorize", async (t) => {
  const { store } = fixture(t);
  const old = await issue(store);
  const previous = readSessionCookie(cookieHeader(old));
  const next = await issue(store, member, previous);
  assert.equal((await read(store, old)).actor, "visitor");
  assert.equal((await read(store, next)).actor, "member");
  await assert.rejects(issue(store, member, previous), /outcome unavailable/);
});

test("ordinary rotation cannot transfer identity or elevate to founder", async (t) => {
  const { store } = fixture(t);
  const old = await issue(store);
  await assert.rejects(
    issue(store, founder, readSessionCookie(cookieHeader(old))),
    /outcome unavailable/,
  );
  assert.equal((await read(store, old)).actor, "member");
});

test("transaction failure restores old session", async (t) => {
  const { db, store } = fixture(t);
  const old = await issue(store);
  const previous = readSessionCookie(cookieHeader(old));
  db.exec(
    "CREATE TRIGGER fail_insert BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'fixture failure'); END;",
  );
  await assert.rejects(issue(store, member, previous), /fixture failure/);
  assert.equal((await read(store, old)).actor, "member");
});

test("revocation and role changes are observed at each read", async (t) => {
  const { db, store } = fixture(t);
  const original = await issue(store, founder);
  assert.equal((await read(store, original)).capabilities.manageInvites, true);
  db.prepare("UPDATE principals SET role='member' WHERE id=?").run("founder");
  assert.equal((await read(store, original)).capabilities.manageInvites, false);
  const digest = await digestToken(readSessionCookie(cookieHeader(original)));
  assert.equal(await store.revoke(digest, member), false);
  assert.equal(await store.revoke(digest, founder), true);
  assert.equal((await read(store, original)).actor, "visitor");
});

test("guest session cannot outlive admission or survive its revocation", async (t) => {
  const { db, store } = fixture(t);
  await assert.rejects(issue(store, guest, null, now + 6000), /outcome unavailable/);
  const cookie = await issue(store, guest);
  assert.equal((await read(store, cookie)).actor, "guest");
  db.prepare("UPDATE principals SET active=0 WHERE id=?").run("guest");
  assert.equal((await read(store, cookie)).actor, "visitor");
  await assert.rejects(issue(store, guest), /outcome unavailable/);
});
