// Local synthetic restore drill only; not an operator command or production migration.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const issuer = "https://accounts.google.com";
const subjectDigest = (subject) =>
  createHmac("sha256", "synthetic-test-key").update(subject).digest("hex");
const migration = (name) => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");

test("offline restore replay removes the exact synthetic account and revokes stale sessions", () => {
  const dir = mkdtempSync(join(tmpdir(), "lw-manual-restore-"));
  const source = join(dir, "source.sqlite");
  const snapshot = join(dir, "snapshot.sqlite");
  const restored = join(dir, "restored.sqlite");
  let db;
  // Test-only replay, with independent record supplied by the fixture.
  const replay = (record) => {
    const row = db.prepare("SELECT issuer,subject FROM auth_accounts WHERE id=?").get(record.id);
    if (!row) return true;
    if (row.issuer !== issuer || subjectDigest(row.subject) !== record.digest) return false;
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO public_account_closure_write VALUES (?)").run(record.id);
      // Simulate passage of the reviewed eligibility interval, without changing a live clock.
      db.prepare(
        "INSERT INTO public_account_erasure_write SELECT account_id FROM public_account_erasure_queue WHERE account_id=? AND eligible_at<=?",
      ).run(record.id, Math.floor(Date.now() / 1000) + 660);
      assert.equal(db.prepare("SELECT id FROM auth_accounts WHERE id=?").get(record.id), undefined);
      db.exec("COMMIT");
      return true;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const profile = (id) =>
    db.prepare("SELECT profile_json FROM auth_google_profiles WHERE account_id=?").get(id);
  const liveSessions = (id) =>
    db
      .prepare("SELECT COUNT(*) n FROM auth_account_sessions WHERE account_id=? AND revoked=0")
      .get(id).n;
  try {
    db = new DatabaseSync(source);
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(migration("0007_google_auth_test.sql"));
    db.exec(migration("0012_public_google_oauth.sql"));
    for (const id of ["fixture-a", "fixture-b"]) {
      db.prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)").run(id, issuer, id);
      db.prepare("INSERT INTO auth_google_profiles VALUES (?,?,?,?)").run(
        id,
        JSON.stringify({ name: id }),
        Date.now(),
        Date.now(),
      );
      for (const suffix of ["1", "2"]) {
        db.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(
          id + suffix,
          id,
          Date.now() + 3600000,
        );
      }
    }
    db.close();
    db = undefined;
    copyFileSync(source, snapshot);
    db = new DatabaseSync(source);
    db.exec("PRAGMA foreign_keys=ON");
    const record = { id: "fixture-a", digest: subjectDigest("fixture-a") };
    assert.equal(replay({ ...record, id: "fixture-b" }), false);
    assert.equal(liveSessions("fixture-b"), 2);
    assert.equal(replay(record), true);
    assert.equal(liveSessions("fixture-a"), 0);
    assert.equal(profile("fixture-a"), undefined);
    assert.equal(liveSessions("fixture-b"), 2);
    db.close();
    db = undefined;
    copyFileSync(snapshot, restored);
    db = new DatabaseSync(restored);
    db.exec("PRAGMA foreign_keys=ON");
    // Negative control: the old snapshot really resurrects the erased account.
    assert.equal(liveSessions("fixture-a"), 2);
    assert.ok(profile("fixture-a"));
    // The restored source stays offline. Invalidate all sessions and flows first.
    db.exec(
      "UPDATE auth_account_sessions SET revoked=1; UPDATE auth_google_flows SET phase=2,verifier='',nonce=''; UPDATE public_oauth_flows SET phase=3,verifier='',nonce=''; DELETE FROM public_account_reconfirmation;",
    );
    assert.equal(replay(record), true);
    assert.equal(replay(record), true);
    assert.equal(profile("fixture-a"), undefined);
    assert.equal(liveSessions("fixture-a"), 0);
    assert.equal(liveSessions("fixture-b"), 0);
    assert.equal(JSON.parse(profile("fixture-b").profile_json).name, "fixture-b");
    assert.equal(
      db.prepare("SELECT active FROM auth_accounts WHERE id=?").get("fixture-b").active,
      1,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
