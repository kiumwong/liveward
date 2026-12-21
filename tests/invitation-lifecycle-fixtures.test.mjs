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
const dayAllowance = 1;
const maxFixtureAttempts = 10;
const maxFixtureUnits = 10000;
const boundedInteger = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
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
      id TEXT PRIMARY KEY, expiry INTEGER NOT NULL, allowance INTEGER NOT NULL CHECK (allowance BETWEEN 1 AND 10),
      admission TEXT UNIQUE, revoked INTEGER
    ) STRICT;
    CREATE TABLE reservations (
      admission TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
      day TEXT NOT NULL, units INTEGER NOT NULL CHECK (units BETWEEN 1 AND 10000), state TEXT NOT NULL,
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
  if (!boundedInteger(allowance, 1, maxFixtureAttempts)) return "invalid_allowance";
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

function validCeiling(ceiling) {
  return (
    ceiling &&
    boundedInteger(ceiling.attempts, 0, maxFixtureAttempts) &&
    boundedInteger(ceiling.units, 0, maxFixtureUnits)
  );
}

function reserve(db, admission, input, now, effectiveCeiling) {
  if (!boundedInteger(input.units, 1, maxFixtureUnits)) return "invalid_units";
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
    if (!validCeiling(effectiveCeiling)) return "capacity_unknown";
    const day = dayOf(now);
    const global = used(db, day);
    const perAdmission = db
      .prepare(
        `
      SELECT COUNT(*) AS lifetime, COUNT(CASE WHEN day = ? THEN 1 END) AS daily
      FROM reservations WHERE admission = ? AND state <> 'canceled'
    `,
      )
      .get(day, admission);
    if (
      perAdmission.lifetime >= invite.allowance ||
      perAdmission.daily >= dayAllowance ||
      global.attempts >= effectiveCeiling.attempts ||
      input.units > effectiveCeiling.units - global.units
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

// This scope represents the existing shared provider bucket, not an invite.
const fixtureScope = "fixture-shared-bucket";

function observation(now, effectiveCeiling = capacity) {
  return {
    state: "verified",
    scope: fixtureScope,
    day: dayOf(now),
    observedAt: now,
    validUntil: now + 1000,
    effectiveCeiling,
  };
}

function dispatchIntent(db, admission, key, now, evidence) {
  const day = dayOf(now);
  return transaction(db, () => {
    if (
      evidence?.state !== "verified" ||
      evidence.scope !== fixtureScope ||
      evidence.day !== day ||
      !Number.isSafeInteger(evidence.observedAt) ||
      !Number.isSafeInteger(evidence.validUntil) ||
      evidence.observedAt > now ||
      evidence.validUntil <= now ||
      !validCeiling(evidence.effectiveCeiling)
    )
      return 0;

    // The rolled-up usage already includes this reservation. Compare it once
    // to the effective total ceiling, not to the provider's remaining balance.
    const global = used(db, day);
    if (
      global.attempts > evidence.effectiveCeiling.attempts ||
      global.units > evidence.effectiveCeiling.units
    )
      return 0;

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
      .run(admission, key, day, admission, now).changes;
  });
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
  admit(db, "three", "c", 2);
  assert.equal(reserve(db, "a", request("a", 6), start, capacity), "reserved");
  assert.equal(reserve(peer, "a", request("a2"), start, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "b", request("b", 5), start, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "b", request("b"), start, capacity), "reserved");
  assert.equal(
    reserve(db, "c", request("c", 1), start, { attempts: 2, units: 20 }),
    "quota_exhausted",
  );
  assert.equal(used(db, dayOf(start)).units, 10);
});

test("same operation returns recorded status; changed inputs conflict; unknown stays charged", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("one"), start, null), "capacity_unknown");
  assert.equal(used(db, dayOf(start)).attempts, 0);
  assert.equal(reserve(db, "a", request("one"), start, capacity), "reserved");
  assert.equal(reserve(peer, "a", request("one", 3), start, capacity), "conflict");
  assert.equal(dispatchIntent(db, "a", "one", start, observation(start)), 1);
  assert.equal(dispatchIntent(peer, "a", "one", start, observation(start)), 0);
  assert.equal(markUnknown(db, "a", "one"), 1);
  assert.equal(reserve(peer, "a", request("one"), start, null), "unknown");
  assert.equal(cancel(peer, "a", "one"), 0);
  assert.equal(used(db, dayOf(start)).attempts, 1);
});

test("only pre-dispatch cancellation releases capacity; revocation prevents new intent", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("keep"), start, capacity), "reserved");
  assert.equal(dispatchIntent(db, "a", "keep", start, observation(start)), 1);
  admit(db, "two", "b", 2);
  assert.equal(reserve(db, "b", request("stop"), start, capacity), "reserved");
  assert.equal(revoke(peer, founder, "two", start + 1), "revoked");
  assert.equal(dispatchIntent(db, "b", "stop", start + 1, observation(start + 1)), 0);
  assert.equal(cancel(db, "b", "stop"), 1);
  assert.equal(cancel(peer, "b", "stop"), 0);
  assert.equal(cancel(peer, "a", "keep"), 0);
  assert.equal(used(db, dayOf(start)).attempts, 1);
});

test("UTC rollover cannot start a stale reservation; cancel before an explicit new operation", (t) => {
  const { db } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("old"), start, capacity), "reserved");
  const next = Date.UTC(2030, 0, 16);
  assert.equal(dispatchIntent(db, "a", "old", next, observation(next)), 0);
  assert.equal(cancel(db, "a", "old"), 1);
  assert.equal(reserve(db, "a", request("old"), next, capacity), "canceled");
  assert.equal(reserve(db, "a", request("new"), next, capacity), "reserved");
  assert.equal(used(db, dayOf(start)).attempts, 0);
  assert.equal(used(db, dayOf(next)).attempts, 1);
});

test("daily attempt allowance resets at midnight without resetting the lifetime allowance", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  admit(db, "two", "b", 1);
  const before = Date.UTC(2030, 0, 15, 23, 59, 59, 999);
  const after = before + 1;
  assert.equal(reserve(db, "a", request("old"), before, capacity), "reserved");
  assert.equal(dispatchIntent(db, "a", "old", before, observation(before)), 1);
  assert.equal(markUnknown(db, "a", "old"), 1);
  assert.equal(reserve(peer, "a", request("same-day"), before, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "b", request("only"), before, capacity), "reserved");
  assert.equal(dispatchIntent(peer, "b", "only", before, observation(before)), 1);
  assert.equal(reserve(peer, "b", request("lifetime"), after, capacity), "quota_exhausted");
  assert.equal(reserve(peer, "a", request("next-day"), after, capacity), "reserved");
  assert.equal(used(db, dayOf(before)).units, 8);
  assert.equal(used(db, dayOf(after)).units, 4);
});

test("invalid allowance, units and headroom never write capacity or change a prior reservation", (t) => {
  const { db } = fixture(t);
  for (const invalid of [-1, 0, 1.5, NaN, Infinity, "1", 11, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(create(db, founder, "invalid", invalid), "invalid_allowance");
  }
  admit(db, "valid", "a", 1);
  for (const invalid of [-1, 0, 1.5, NaN, Infinity, "1", 10001, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(reserve(db, "a", request("key", invalid), start, capacity), "invalid_units");
  }
  for (const invalid of [
    { attempts: -1, units: 10 },
    { attempts: 2, units: 1.5 },
    { attempts: 2, units: 10001 },
  ]) {
    assert.equal(reserve(db, "a", request("key"), start, invalid), "capacity_unknown");
  }
  assert.equal(
    reserve(db, "a", request("key"), start, { attempts: 0, units: 0 }),
    "quota_exhausted",
  );
  assert.equal(used(db, dayOf(start)).attempts, 0);
  assert.equal(reserve(db, "a", request("key"), start, capacity), "reserved");
  assert.equal(reserve(db, "a", request("key", -1), start, capacity), "invalid_units");
  assert.equal(used(db, dayOf(start)).units, 4);
});

test("missing, stale or mismatched capacity evidence cannot begin dispatch", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 2);
  assert.equal(reserve(db, "a", request("one"), start, capacity), "reserved");
  const at = start + 1000;
  for (const evidence of [
    undefined,
    { ...observation(at), state: "unknown" },
    observation(start),
    { ...observation(at), scope: "another-bucket" },
    { ...observation(at), day: "2030-01-14" },
    { ...observation(at), observedAt: at + 1 },
    observation(at, { attempts: 2, units: -1 }),
  ]) {
    assert.equal(dispatchIntent(peer, "a", "one", at, evidence), 0);
  }
  assert.equal(reserve(peer, "a", request("one"), at, null), "reserved");
  assert.equal(used(db, dayOf(at)).units, 4);
  assert.equal(dispatchIntent(peer, "a", "one", at, observation(at)), 1);
  assert.equal(dispatchIntent(db, "a", "one", at, observation(at)), 0);
});

test("tighter capacity rechecks existing reservations without double-charging", (t) => {
  const { db, peer } = fixture(t);
  admit(db, "one", "a", 1);
  admit(db, "two", "b", 1);
  assert.equal(reserve(db, "a", request("one", 6), start, capacity), "reserved");
  assert.equal(reserve(peer, "b", request("two", 4), start, capacity), "reserved");
  const at = start + 1;
  assert.equal(dispatchIntent(db, "a", "one", at, observation(at, { attempts: 2, units: 9 })), 0);
  assert.equal(dispatchIntent(db, "a", "one", at, observation(at, { attempts: 1, units: 10 })), 0);
  assert.equal(cancel(peer, "b", "two"), 1);
  assert.equal(dispatchIntent(db, "a", "one", at, observation(at, { attempts: 1, units: 6 })), 1);
  assert.equal(used(db, dayOf(at)).units, 6);
});
