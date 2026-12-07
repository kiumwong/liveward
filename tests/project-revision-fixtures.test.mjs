import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Exploratory SQLite contract only. No runtime import, migration, or D1 call.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "liveward-project-"));
  const path = join(root, "fixture.sqlite");
  const db = new DatabaseSync(path);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER,
      input_version INTEGER NOT NULL, brief TEXT NOT NULL,
      draft INTEGER NOT NULL, live INTEGER
    ) STRICT;
    CREATE TABLE revisions (
      project INTEGER NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL,
      PRIMARY KEY (project, revision)
    ) STRICT;
    INSERT INTO projects VALUES (1, 'guest-fixture', 86400, 1, 'Fictional cafe', 1, NULL);
    INSERT INTO revisions VALUES (1, 1, 'Original opening hours');
  `);
  return { db, path };
}

const guest = "guest-fixture";
const member = "member-fixture";
const project = (db) => db.prepare("SELECT * FROM projects WHERE id = 1").get();
const revision = (db, id) =>
  db.prepare("SELECT content FROM revisions WHERE project = 1 AND revision = ?").get(id)?.content;

function saveBrief(db, owner, expected, text) {
  return db
    .prepare(
      `
    UPDATE projects SET brief = ?, input_version = input_version + 1
    WHERE id = 1 AND owner = ? AND input_version = ?
  `,
    )
    .run(text, owner, expected).changes;
}

function apply(db, owner, expected, content) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db
      .prepare(
        `
      UPDATE projects SET draft = draft + 1
      WHERE id = 1 AND owner = ? AND draft = ?
    `,
      )
      .run(owner, expected).changes;
    if (changed) db.prepare("INSERT INTO revisions VALUES (1, ?, ?)").run(expected + 1, content);
    db.exec("COMMIT");
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function claim(db, from, to, expectedDraft, expectedInputs, now) {
  // Identity and one-use handoff token validation are outside this storage fixture.
  return db
    .prepare(
      `
    UPDATE projects SET owner = ?, expires = NULL
    WHERE id = 1 AND owner = ? AND draft = ? AND input_version = ? AND expires > ?
  `,
    )
    .run(to, from, expectedDraft, expectedInputs, now).changes;
}

test("working brief is durable across reopen without changing draft or live", (t) => {
  const { db, path } = fixture(t);
  assert.equal(saveBrief(db, guest, 1, "Fictional cafe, new menu"), 1);
  const reopened = new DatabaseSync(path);
  t.after(() => reopened.close());
  const current = project(reopened);
  assert.equal(current.brief, "Fictional cafe, new menu");
  assert.equal(current.draft, 1);
  assert.equal(current.live, null);
  assert.equal(revision(reopened, 1), "Original opening hours");
});

test("two editors holding the same base cannot both write it", (t) => {
  const { db, path } = fixture(t);
  const second = new DatabaseSync(path);
  t.after(() => second.close());
  const firstBase = project(db).draft;
  const secondBase = project(second).draft;
  assert.equal(apply(db, guest, firstBase, "Saturday opens at 8:30"), 1);
  assert.equal(apply(second, guest, secondBase, "Sunday opens at 9"), 0);
  assert.equal(revision(second, 2), "Saturday opens at 8:30");
  assert.equal(revision(second, 3), undefined);
  assert.equal(saveBrief(db, guest, 1, "New note"), 1);
  assert.equal(saveBrief(second, guest, 1, "Stale note"), 0);
});

test("claim requires current inputs and draft, preserves content, and does not publish", (t) => {
  const { db } = fixture(t);
  assert.equal(saveBrief(db, guest, 1, "Preserve input edited before signup"), 1);
  assert.equal(apply(db, guest, 1, "Reviewed hours"), 1);
  assert.equal(claim(db, guest, member, 2, 1, 100), 0);
  assert.equal(claim(db, guest, member, 1, 2, 100), 0);
  assert.equal(claim(db, guest, member, 2, 2, 100), 1);
  assert.equal(claim(db, guest, member, 2, 2, 101), 0);
  const after = project(db);
  assert.equal(after.owner, member);
  assert.equal(after.brief, "Preserve input edited before signup");
  assert.equal(after.draft, 2);
  assert.equal(after.live, null);
  assert.equal(after.expires, null);
  assert.equal(revision(db, 2), "Reviewed hours");
});

test("expired guest project does not become claimable at the 24-hour boundary", (t) => {
  const { db } = fixture(t);
  assert.equal(claim(db, guest, member, 1, 1, 86400), 0);
  assert.equal(project(db).owner, guest);
});

function prune(db) {
  db.prepare(
    `
    DELETE FROM revisions
    WHERE project = 1
      AND revision NOT IN (
        SELECT revision FROM revisions WHERE project = 1 ORDER BY revision DESC LIMIT 10
      )
      AND revision IS NOT (SELECT live FROM projects WHERE id = 1)
  `,
  ).run();
}

test("latest ten snapshots and a distinct live snapshot survive pruning", (t) => {
  const { db } = fixture(t);
  db.prepare("UPDATE projects SET live = draft WHERE id = 1").run();
  for (let n = 1; n < 13; n++) assert.equal(apply(db, guest, n, "Draft edit " + n), 1);
  prune(db);
  const ids = db.prepare("SELECT revision FROM revisions ORDER BY revision").all();
  assert.deepEqual(
    ids.map((row) => row.revision),
    [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  );
  assert.equal(revision(db, 1), "Original opening hours");
  assert.equal(project(db).live, 1);
  assert.equal(project(db).draft, 13);
});

test("retention remains bounded when the project has never been published", (t) => {
  const { db } = fixture(t);
  for (let n = 1; n < 13; n++) assert.equal(apply(db, guest, n, "Draft edit " + n), 1);
  prune(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM revisions").get().count, 10);
  assert.equal(revision(db, 1), undefined);
  assert.equal(project(db).live, null);
});
