import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { initClaim, claim } from "./fixtures/claim-fixture.mjs";
const now = 1800000000000;
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initClaim(db);
  db.exec(`INSERT INTO admissions VALUES('g',1,${now + 60000});
    INSERT INTO sessions VALUES('old','guest','g',${now + 60000},0);
    INSERT INTO projects VALUES('p','guest','g','rev7',3,NULL),('other','guest','g','rev2',1,NULL),('existing','account','a','rev1',1,'rev1');
    INSERT INTO handoffs VALUES('handoff','old','p','rev7',3,${now + 30000},'pending');`);
  const input = {
    verified: {
      status: "identity_verified",
      identity: { issuer: "https://accounts.google.com", subject: "synthetic" },
      sessionDigest: "old",
      handoffId: "handoff",
    },
    previousDigest: "old",
    newDigest: "new",
    accountId: "a",
    now,
    expiresAt: now + 60000,
  };
  const row = (table, id) =>
    db.prepare(`SELECT * FROM ${table} WHERE ${table === "sessions" ? "digest" : "id"}=?`).get(id);
  const snapshot = () =>
    ["identities", "sessions", "projects", "handoffs", "outcomes"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    );
  return { db, input, row, snapshot };
}
test("verified signup transfers exactly one frozen draft, rotates session, never publishes", (t) => {
  const f = fixture(t);
  const other = f.row("projects", "other");
  const existing = f.row("projects", "existing");
  assert.equal(claim(f.db, f.input), true);
  assert.equal(f.row("projects", "p").owner, "a");
  assert.equal(f.row("projects", "p").draft, "rev7");
  assert.equal(f.row("projects", "p").live, null);
  assert.deepEqual(f.row("projects", "other"), other);
  assert.deepEqual(f.row("projects", "existing"), existing);
  assert.equal(f.row("sessions", "old").revoked, 1);
  assert.equal(f.row("sessions", "new").kind, "account");
  assert.equal(f.row("outcomes", "handoff").account, "a");
  assert.equal(claim(f.db, { ...f.input, newDigest: "newer" }), false);
});
test("existing verified identity wins over fresh account candidate", (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO identities VALUES('https://accounts.google.com','synthetic','member',1)");
  assert.equal(claim(f.db, f.input), true);
  assert.equal(f.row("projects", "p").owner, "member");
});
test("wrong callback binding and unverified identity cannot mutate state", (t) => {
  const f = fixture(t);
  const before = f.snapshot();
  for (const verified of [
    { ...f.input.verified, status: "restart_required" },
    { ...f.input.verified, sessionDigest: "wrong" },
    { ...f.input.verified, handoffId: "wrong" },
  ])
    assert.equal(claim(f.db, { ...f.input, verified }), false);
  assert.deepEqual(f.snapshot(), before);
});
for (const [label, sql] of [
  ["revoked admission", "UPDATE admissions SET active=0"],
  ["expired session", `UPDATE sessions SET expires=${now}`],
  ["stale version", "UPDATE projects SET version=4 WHERE id='p'"],
  ["canceled handoff", "UPDATE handoffs SET state='canceled'"],
  ["expired handoff", `UPDATE handoffs SET expires=${now}`],
  [
    "inactive identity",
    "INSERT INTO identities VALUES('https://accounts.google.com','synthetic','member',0)",
  ],
]) {
  test(`${label} fails closed`, (t) => {
    const f = fixture(t);
    f.db.exec(sql);
    const before = f.snapshot();
    assert.equal(claim(f.db, f.input), false);
    assert.deepEqual(f.snapshot(), before);
  });
}
test("outcome write failure rolls back account, ownership and session rotation", (t) => {
  const f = fixture(t);
  const before = f.snapshot();
  f.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON outcomes BEGIN SELECT RAISE(ABORT,'fixture failure'); END",
  );
  assert.throws(() => claim(f.db, f.input), /fixture failure/);
  assert.deepEqual(f.snapshot(), before);
});
