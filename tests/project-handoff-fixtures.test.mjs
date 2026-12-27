import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Local transaction model only. The identities are already verified fixture principals.
// The handoff ID is a label, not an OAuth code, credential, or security token.
function fixture(t) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE project (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, guest_until INTEGER,
      draft INTEGER NOT NULL, input_version INTEGER NOT NULL,
      brief TEXT NOT NULL, live INTEGER
    ) STRICT;
    CREATE TABLE handoff (
      id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES project(id),
      guest TEXT NOT NULL, destination TEXT NOT NULL,
      draft INTEGER NOT NULL, input_version INTEGER NOT NULL, until INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'canceled', 'expired'))
    ) STRICT;
    CREATE UNIQUE INDEX active_handoff_per_project ON handoff(project_id) WHERE state = 'pending';
    INSERT INTO project VALUES
      (41, 'guest:A', 86400, 7, 3, 'Fictional cafe', NULL),
      (42, 'guest:A', 86400, 2, 5, 'Second fictional project', NULL),
      (43, 'member:A', NULL, 3, 1, 'Existing member project', 2),
      (44, 'guest:B', 86400, 7, 3, 'Unrelated guest project', NULL);
  `);
  const snapshot = (id) => db.prepare("SELECT * FROM project WHERE id = ?").get(id);

  function tx(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function prepare(id, projectId, guest, destination, draft, inputVersion, now) {
    return tx(() => {
      db.prepare(
        "UPDATE handoff SET state = 'expired' WHERE project_id = ? AND state = 'pending' AND until <= ?",
      ).run(projectId, now);
      return db
        .prepare(
          `
        INSERT INTO handoff
        SELECT ?, p.id, p.owner, ?, p.draft, p.input_version, MIN(p.guest_until, ?), 'pending'
        FROM project p
        WHERE p.id = ? AND p.owner = ? AND p.guest_until > ?
          AND p.draft = ? AND p.input_version = ?
          AND NOT EXISTS (SELECT 1 FROM handoff h WHERE h.project_id = p.id AND h.state = 'pending')
      `,
        )
        .run(id, destination, now + 60, projectId, guest, now, draft, inputVersion).changes;
    });
  }

  function save(projectId, actor, expected, text, now) {
    return db
      .prepare(
        `
      UPDATE project AS p SET brief = ?, input_version = input_version + 1
      WHERE p.id = ? AND p.owner = ? AND p.input_version = ?
        AND (p.guest_until IS NULL OR p.guest_until > ?)
        AND NOT EXISTS (
          SELECT 1 FROM handoff h WHERE h.project_id = p.id AND h.state = 'pending' AND h.until > ?
        )
    `,
      )
      .run(text, projectId, actor, expected, now, now).changes;
  }

  function apply(projectId, actor, expected, now) {
    // Only the revision pointer is represented here; #75 tests the immutable content insert.
    return db
      .prepare(
        `
      UPDATE project AS p SET draft = draft + 1
      WHERE p.id = ? AND p.owner = ? AND p.draft = ?
        AND (p.guest_until IS NULL OR p.guest_until > ?)
        AND NOT EXISTS (
          SELECT 1 FROM handoff h WHERE h.project_id = p.id AND h.state = 'pending' AND h.until > ?
        )
    `,
      )
      .run(projectId, actor, expected, now, now).changes;
  }

  function cancel(id, guest, now) {
    return db
      .prepare(
        `
      UPDATE handoff SET state = 'canceled' WHERE id = ? AND guest = ? AND state = 'pending' AND until > ?
    `,
      )
      .run(id, guest, now).changes;
  }

  function claim(id, projectId, guest, destination, now) {
    return tx(() => {
      const handoff = db
        .prepare(
          `
        SELECT * FROM handoff WHERE id = ? AND project_id = ? AND guest = ? AND destination = ?
          AND state = 'pending' AND until > ?
      `,
        )
        .get(id, projectId, guest, destination, now);
      if (!handoff) return 0;
      const change = db
        .prepare(
          `
        UPDATE project SET owner = ?, guest_until = NULL
        WHERE id = ? AND owner = ? AND guest_until > ? AND draft = ? AND input_version = ?
      `,
        )
        .run(destination, projectId, guest, now, handoff.draft, handoff.input_version);
      if (!change.changes) return 0;
      assert.equal(
        db
          .prepare("UPDATE handoff SET state = 'claimed' WHERE id = ? AND state = 'pending'")
          .run(id).changes,
        1,
      );
      return 1;
    });
  }

  function outcome(id, destination) {
    return db
      .prepare(
        `
      SELECT h.project_id, h.draft, h.input_version FROM handoff h JOIN project p ON p.id = h.project_id
      WHERE h.id = ? AND h.destination = ? AND h.state = 'claimed' AND p.owner = ?
    `,
      )
      .get(id, destination, destination);
  }

  return { db, snapshot, prepare, save, apply, cancel, claim, outcome };
}

test("a handoff freezes only the reviewed project and prevents competing prepares", (t) => {
  const f = fixture(t);
  assert.equal(f.prepare("wrong-version", 41, "guest:A", "member:A", 7, 2, 100), 0);
  assert.equal(f.prepare("first", 41, "guest:A", "member:A", 7, 3, 100), 1);
  assert.equal(f.prepare("second", 41, "guest:A", "member:B", 7, 3, 101), 0);
  assert.equal(f.save(41, "guest:A", 3, "Do not change during handoff", 101), 0);
  assert.equal(f.apply(41, "guest:A", 7, 101), 0);
  assert.equal(f.save(42, "guest:A", 5, "Other project stays editable", 101), 1);
  assert.equal(f.apply(42, "guest:A", 2, 101), 1);
  assert.equal(f.save(44, "guest:A", 3, "Not mine", 101), 0);
});

test("claim is scoped to the reviewed project and designated account; replay only recovers outcome", (t) => {
  const f = fixture(t);
  const existing = f.snapshot(43);
  assert.equal(f.prepare("first", 41, "guest:A", "member:A", 7, 3, 100), 1);
  assert.equal(f.claim("first", 44, "guest:B", "member:A", 101), 0);
  assert.equal(f.claim("first", 41, "guest:A", "member:B", 101), 0);
  assert.equal(f.claim("first", 41, "guest:B", "member:A", 101), 0);
  assert.equal(f.claim("first", 41, "guest:A", "member:A", 101), 1);
  assert.equal(f.claim("first", 41, "guest:A", "member:A", 102), 0);
  assert.equal(f.outcome("first", "member:B"), undefined);
  assert.equal(f.outcome("first", "guest:A"), undefined);
  assert.deepEqual(
    { ...f.outcome("first", "member:A") },
    { project_id: 41, draft: 7, input_version: 3 },
  );
  assert.deepEqual(f.snapshot(43), existing);
  assert.equal(f.snapshot(41).owner, "member:A");
  assert.equal(f.snapshot(41).live, null);
  assert.equal(f.snapshot(41).brief, "Fictional cafe");
  assert.equal(f.save(41, "guest:A", 3, "Old guest session", 103), 0);
});

test("cancel or short expiry unfreezes a still-eligible draft; old handoff cannot claim", (t) => {
  const f = fixture(t);
  assert.equal(f.prepare("cancel-me", 41, "guest:A", "member:A", 7, 3, 100), 1);
  assert.equal(f.cancel("cancel-me", "guest:B", 101), 0);
  assert.equal(f.cancel("cancel-me", "guest:A", 101), 1);
  assert.equal(f.claim("cancel-me", 41, "guest:A", "member:A", 102), 0);
  assert.equal(f.save(41, "guest:A", 3, "Recoverable brief", 102), 1);
  assert.equal(f.prepare("expires", 41, "guest:A", "member:A", 7, 4, 103), 1);
  assert.equal(f.claim("expires", 41, "guest:A", "member:A", 163), 0);
  assert.equal(f.save(41, "guest:A", 4, "Recovered after expiry", 163), 1);
  assert.equal(f.prepare("replacement", 41, "guest:A", "member:A", 7, 5, 163), 1);
});

test("handoff never outlives guest retention", (t) => {
  const f = fixture(t);
  assert.equal(f.prepare("late", 41, "guest:A", "member:A", 7, 3, 86399), 1);
  assert.equal(f.claim("late", 41, "guest:A", "member:A", 86400), 0);
  assert.equal(f.save(41, "guest:A", 3, "Too late", 86400), 0);
  assert.equal(f.snapshot(41).owner, "guest:A");
});

test("failure recording the outcome rolls back ownership transfer and preserves retry eligibility", (t) => {
  const f = fixture(t);
  assert.equal(f.prepare("first", 41, "guest:A", "member:A", 7, 3, 100), 1);
  f.db.exec(`
    CREATE TRIGGER fail_outcome BEFORE UPDATE OF state ON handoff WHEN new.state = 'claimed'
    BEGIN SELECT RAISE(ABORT, 'fixture outcome failure'); END;
  `);
  assert.throws(() => f.claim("first", 41, "guest:A", "member:A", 101), /fixture outcome failure/);
  assert.equal(f.snapshot(41).owner, "guest:A");
  assert.equal(f.outcome("first", "member:A"), undefined);
  f.db.exec("DROP TRIGGER fail_outcome");
  assert.equal(f.claim("first", 41, "guest:A", "member:A", 102), 1);
  assert.equal(f.cancel("first", "guest:A", 103), 0);
});
