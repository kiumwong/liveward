import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Local experiment only. Inputs stand for already-verified server context.
// No HTTP, real secrets, identity/session logic, production schema or provider call.
const founder = { role: "founder" };
const visitor = { role: "visitor" };
const start = Date.UTC(2030, 0, 15, 12);
const expires = Date.UTC(2030, 0, 16, 18);
const dayOf = (time) => new Date(time).toISOString().slice(0, 10);
const capacity = { attempts: 2, units: 10 };
const request = (key, units = 4) => ({ key, units, fingerprint: "fixture-summary-" + units });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "liveward-invites-"));
  const path = join(root, "fixture.sqlite");
  const db = new DatabaseSync(path);
  const peer = new DatabaseSync(path);
  t.after(() => {
    peer.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE invites (
      id TEXT PRIMARY KEY, expiry INTEGER NOT NULL, allowance INTEGER NOT NULL,
      admission TEXT UNIQUE, revoked INTEGER
    ) STRICT;
    CREATE TABLE reservations (
      admission TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
      day TEXT NOT NULL, units INTEGER NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (admission, key)
    ) STRICT;
  `);
  return { db, peer };
}

function transaction(db, action) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const getInvite = (db, id) => db.prepare("SELECT * FROM invites WHERE id = ?").get(id);
const active = (row, now) => row && row.expiry > now && row.revoked === null;

function create(db, actor, id, allowance = 1) {
  if (actor.role !== "founder") return "forbidden";
  db.prepare("INSERT INTO invites (id, expiry, allowance) VALUES (?, ?, ?)").run(
    id,
    expires,
    allowance,
  );
  return "created";
}

function status(db, actor, id, now) {
  if (actor.role !== "founder") return "forbidden";
  const row = getInvite(db, id);
  if (!row) return "not_found";
  if (row.revoked !== null) return "revoked";
  if (row.expiry <= now) return "expired";
  return row.admission ? "redeemed" : "pending";
}

function redeem(db, id, admission, now) {
  // The test ID represents a resolved invite; digest lookup is outside this fixture.
  return db
    .prepare(
      `
    UPDATE invites SET admission = ?
    WHERE id = ? AND admission IS NULL AND revoked IS NULL AND expiry > ?
  `,
    )
    .run(admission, id, now).changes
    ? "admitted"
    : "denied";
}

function revoke(db, actor, id, now) {
  if (actor.role !== "founder") return "forbidden";
  return db
    .prepare(
      `
    UPDATE invites SET revoked = ? WHERE id = ? AND revoked IS NULL
  `,
    )
    .run(now, id).changes
    ? "revoked"
    : "unchanged";
}

const used = (db, day) =>
  db
    .prepare(
      `
  SELECT COUNT(*) AS attempts, COALESCE(SUM(units), 0) AS units
  FROM reservations WHERE day = ? AND state <> 'canceled'
`,
    )
    .get(day);

function reserve(db, admission, input, now, headroom) {
  return transaction(db, () => {
    const invite = db.prepare("SELECT * FROM invites WHERE admission = ?").get(admission);
    if (!active(invite, now)) return "denied";
    const prior = db
      .prepare(
        `
      SELECT fingerprint, units, state FROM reservations WHERE admission = ? AND key = ?
    `,
      )
      .get(admission, input.key);
    if (prior)
      return prior.fingerprint === input.fingerprint && prior.units === input.units
        ? prior.state
        : "conflict";
    if (!headroom) return "capacity_unknown";
    const day = dayOf(now);
    const global = used(db, day);
    const perInvite = db
      .prepare(
        `
      SELECT COUNT(*) AS attempts FROM reservations
      WHERE admission = ? AND state <> 'canceled'
    `,
      )
      .get(admission).attempts;
    if (
      perInvite >= invite.allowance ||
      global.attempts >= headroom.attempts ||
      global.units + input.units > headroom.units
    )
      return "quota_exhausted";
    db.prepare("INSERT INTO reservations VALUES (?, ?, ?, ?, ?, 'reserved')").run(
      admission,
      input.key,
      input.fingerprint,
      day,
      input.units,
    );
    return "reserved";
  });
}

function dispatchIntent(db, admission, key, now) {
  return db
    .prepare(
      `
    UPDATE reservations SET state = 'dispatch_intent'
    WHERE admission = ? AND key = ? AND state = 'reserved' AND day = ?
      AND EXISTS (
        SELECT 1 FROM invites WHERE admission = ? AND revoked IS NULL AND expiry > ?
      )
  `,
    )
    .run(admission, key, dayOf(now), admission, now).changes;
}

function cancel(db, admission, key) {
  return db
    .prepare(
      `
    UPDATE reservations SET state = 'canceled'
    WHERE admission = ? AND key = ? AND state = 'reserved'
  `,
    )
    .run(admission, key).changes;
}

function markUnknown(db, admission, key) {
  return db
    .prepare(
      `
    UPDATE reservations SET state = 'unknown'
    WHERE admission = ? AND key = ? AND state = 'dispatch_intent'
  `,
    )
    .run(admission, key).changes;
}

function admit(db, id, admission, allowance) {
  assert.equal(create(db, founder, id, allowance), "created");
  assert.equal(redeem(db, id, admission, start), "admitted");
}

test("only founder creates and reads; reading never redeems; redemption wins once", (t) => {
  const { db, peer } = fixture(t);
  assert.equal(create(db, visitor, "one"), "forbidden");
  assert.equal(create(db, founder, "one"), "created");
  assert.equal(status(db, visitor, "one", start), "forbidden");
  assert.equal(status(db, founder, "one", start), "pending");
  assert.equal(redeem(db, "one", "a", start), "admitted");
  assert.equal(redeem(peer, "one", "b", start), "denied");
  assert.equal(status(db, founder, "one", start), "redeemed");
});

test("expiry and revocation prevent eligibility at the authoritative boundary", (t) => {
  const { db } = fixture(t);
  assert.equal(create(db, founder, "one"), "created");
  assert.equal(status(db, founder, "one", expires), "expired");
  assert.equal(redeem(db, "one", "a", expires), "denied");
  assert.equal(create(db, founder, "two"), "created");
  assert.equal(revoke(db, visitor, "two", start), "forbidden");
  assert.equal(revoke(db, founder, "two", start), "revoked");
  assert.equal(redeem(db, "two", "b", start), "denied");
});

test("per-invite and shared attempt and unit limits reserve together", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 1);
  admit(db, "two", "b", 2);
  assert.equal(reserve(db, "a", request("a", 6), start, capacity), "reserved");
  assert.equal(reserve(peer, "a", request("a2"), start, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "b", request("b", 5), start, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "b", request("b"), start, capacity), "reserved");
  assert.equal(reserve(db, "b", request("b2", 1), start, capacity), "quota_exhausted");
  assert.equal(used(db, dayOf(start)).units, 10);
});

test("same operation returns recorded status; changed inputs conflict; unknown stays charged", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("one"), start, null), "capacity_unknown");
  assert.equal(used(db, dayOf(start)).attempts, 0);
  assert.equal(reserve(db, "a", request("one"), start, capacity), "reserved");
  assert.equal(reserve(peer, "a", request("one", 3), start, capacity), "conflict");
  assert.equal(dispatchIntent(db, "a", "one", start), 1);
  assert.equal(dispatchIntent(peer, "a", "one", start), 0);
  assert.equal(markUnknown(db, "a", "one"), 1);
  assert.equal(reserve(peer, "a", request("one"), start, null), "unknown");
  assert.equal(cancel(peer, "a", "one"), 0);
  assert.equal(used(db, dayOf(start)).attempts, 1);
});

test("only pre-dispatch cancellation releases capacity; revocation prevents new intent", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("keep"), start, capacity), "reserved");
  assert.equal(dispatchIntent(db, "a", "keep", start), 1);
  assert.equal(reserve(db, "a", request("stop"), start, capacity), "reserved");
  assert.equal(revoke(peer, founder, "one", start + 1), "revoked");
  assert.equal(dispatchIntent(db, "a", "stop", start + 1), 0);
  assert.equal(cancel(db, "a", "stop"), 1);
  assert.equal(cancel(peer, "a", "stop"), 0);
  assert.equal(cancel(peer, "a", "keep"), 0);
  assert.equal(used(db, dayOf(start)).attempts, 1);
});

test("UTC rollover preserves prior charges and does not start a stale reservation", (t) => {
  const { db } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("old"), start, capacity), "reserved");
  const next = Date.UTC(2030, 0, 16);
  assert.equal(dispatchIntent(db, "a", "old", next), 0);
  assert.equal(reserve(db, "a", request("new"), next, capacity), "reserved");
  assert.equal(used(db, dayOf(start)).attempts, 1);
  assert.equal(used(db, dayOf(next)).attempts, 1);
});
