import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  SCHEMA_OWNER,
  SCHEMA_PROJECTION,
  requestChange,
  applyToProjection,
  confirm,
  runChange,
  servePublic,
  PublicationError,
} from "../src/publication.mjs";

// Offline fixtures for #62 (LW62-ARCH-02). Local SQLite stands in for two
// separate D1 databases. Two connections to the same file stand in for
// competing requests; this is not proof of parallel D1 behavior.

function adapter(conn) {
  let failBefore = Infinity;
  let calls = 0;
  return {
    conn,
    failAt(n) {
      failBefore = calls + n;
    },
    async batch(statements) {
      if (++calls >= failBefore) {
        failBefore = Infinity;
        throw Error("injected crash before batch");
      }
      conn.exec("BEGIN IMMEDIATE");
      try {
        const out = statements.map(({ sql, params = [] }) => conn.prepare(sql).all(...params));
        conn.exec("COMMIT");
        return out;
      } catch (e) {
        conn.exec("ROLLBACK");
        throw e;
      }
    },
    async first(sql, params = []) {
      return conn.prepare(sql).get(...params) ?? null;
    },
  };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "liveward-publication-"));
  const ownerPath = join(root, "owner.sqlite");
  const publicPath = join(root, "public.sqlite");
  const conns = [
    new DatabaseSync(ownerPath),
    new DatabaseSync(ownerPath),
    new DatabaseSync(publicPath),
  ];
  t.after(() => {
    for (const c of conns) c.close();
    rmSync(root, { recursive: true, force: true });
  });
  conns[0].exec(SCHEMA_OWNER);
  conns[2].exec(SCHEMA_PROJECTION);
  conns[0].exec(`
    INSERT INTO projects VALUES ('p1', 'alice'), ('p2', 'bob');
    INSERT INTO revisions VALUES
      ('p1', 'r1', '<!doctype html><html><body>one</body></html>'),
      ('p1', 'r2', '<!doctype html><html><body>two</body></html>'),
      ('p2', 'b1', '<!doctype html><html><body>bob</body></html>');
  `);
  let n = 0;
  return {
    db: adapter(conns[0]),
    peer: adapter(conns[1]),
    projection: adapter(conns[2]),
    ids: () => "site" + ++n,
    publicRow: (site) =>
      conns[2].prepare("SELECT * FROM public_sites WHERE site_id = ?").get(site) ?? null,
    ownerRow: (project) =>
      conns[0].prepare("SELECT * FROM publications WHERE project_id = ?").get(project) ?? null,
  };
}

const key = (s) => (s + "-operation-key-000000").slice(0, 24);
const pub = (rev, k, owner = "alice", projectId = "p1") => ({
  owner,
  projectId,
  opKey: key(k),
  kind: "publish",
  revisionId: rev,
});
const unpub = (k, owner = "alice", projectId = "p1") => ({
  owner,
  projectId,
  opKey: key(k),
  kind: "unpublish",
});
const CSP = "sandbox; default-src 'none'";

test("first publish allocates one stable site ID server-side and serves it", async (t) => {
  const f = fixture(t);
  const a = await runChange(f.db, f.projection, pub("r1", "a"), f.ids);
  assert.deepEqual(
    { siteId: a.siteId, epoch: a.epoch, live: a.live, status: a.status },
    { siteId: "site1", epoch: 1, live: true, status: "applied" },
  );
  const b = await runChange(f.db, f.projection, pub("r2", "b"), f.ids);
  assert.equal(b.siteId, "site1", "stable URL per project");
  assert.equal(b.epoch, 2);
  const res = await servePublic(f.projection, "site1", CSP);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /two/);
  assert.equal(res.headers.get("Content-Security-Policy"), CSP);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(f.ownerRow("p1").confirmed_revision, "r2");
});

test("concurrent first publishes on two connections share one identity", async (t) => {
  const f = fixture(t);
  const [x, y] = await Promise.all([
    requestChange(f.db, pub("r1", "x"), f.ids),
    requestChange(f.peer, pub("r2", "y"), f.ids),
  ]);
  assert.equal(x.site_id, y.site_id);
  assert.deepEqual([x.epoch, y.epoch].sort(), [1, 2]);
  assert.equal(f.ownerRow("p1").epoch, 2);
});

test("cross-tenant requests are refused with the same answer as a missing project", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("b1", "bob", "bob", "p2"), f.ids);
  for (const request of [
    pub("b1", "steal", "alice", "p2"),
    unpub("drop", "alice", "p2"),
    pub("r1", "ghost", "alice", "nope"),
  ]) {
    await assert.rejects(requestChange(f.db, request, f.ids), (e) => {
      assert.equal(e.code, "not_found");
      return true;
    });
  }
  // A revision from another project cannot be published under this one.
  await assert.rejects(requestChange(f.db, pub("b1", "mix"), f.ids), /Revision not found/);
  assert.equal(f.publicRow("site1").state, "live");
  assert.equal(f.ownerRow("p1"), null);
});

test("unpublish is acknowledged only after the tombstone is applied", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a"), f.ids);
  const op = await requestChange(f.db, unpub("u"), f.ids);
  // Owner store records intent, but nothing is acknowledged yet.
  assert.equal(f.ownerRow("p1").desired_revision, null);
  assert.equal(f.ownerRow("p1").confirmed_state, "live");
  assert.equal((await servePublic(f.projection, op.site_id, CSP)).status, 200);
  const done = await runChange(f.db, f.projection, unpub("u"), f.ids);
  assert.equal(done.removed, true);
  assert.equal((await servePublic(f.projection, op.site_id, CSP)).status, 410);
  assert.equal(f.publicRow(op.site_id).html, null);
  assert.equal(f.ownerRow("p1").confirmed_state, "revoked");
});

test("a stale publish or repair never resurrects a site after a newer unpublish", async (t) => {
  const f = fixture(t);
  const stale = await requestChange(f.db, pub("r1", "slow"), f.ids);
  await runChange(f.db, f.projection, unpub("u"), f.ids);
  // The delayed apply of the older publish arrives after the tombstone.
  const outcome = await applyToProjection(f.projection, stale, "<html>old</html>");
  assert.equal(outcome, "superseded");
  assert.equal(await confirm(f.db, "alice", stale, outcome), "superseded");
  // A later repair replay of the same key is also fenced.
  const replay = await runChange(f.db, f.projection, pub("r1", "slow"), f.ids);
  assert.equal(replay.live, false);
  assert.equal(replay.status, "superseded");
  assert.equal(f.publicRow(stale.site_id).state, "revoked");
  assert.equal(f.ownerRow("p1").confirmed_state, "revoked");
});

test("a crash at each cross-store boundary is reconciled by replaying the key", async (t) => {
  const f = fixture(t);
  const request = pub("r1", "crash");
  // 1. Crash before the owner commit: nothing recorded, replay creates it.
  f.db.failAt(1);
  await assert.rejects(runChange(f.db, f.projection, request, f.ids), /injected/);
  assert.equal(f.ownerRow("p1"), null);
  // 2. Owner committed, crash before projection apply.
  f.projection.failAt(1);
  await assert.rejects(runChange(f.db, f.projection, request, f.ids), /injected/);
  assert.equal(f.ownerRow("p1").confirmed_epoch, 0, "owner commit is not a live success");
  const site = f.ownerRow("p1").site_id;
  assert.equal(f.publicRow(site), null);
  // 3. Projection applied, crash before confirmation.
  f.db.failAt(2);
  await assert.rejects(runChange(f.db, f.projection, request, f.ids), /injected/);
  assert.equal(f.publicRow(site).state, "live");
  assert.equal(f.ownerRow("p1").confirmed_epoch, 0);
  // Reconcile: the same key converges without a second operation or epoch.
  const done = await runChange(f.db, f.projection, request, f.ids);
  assert.deepEqual([done.siteId, done.epoch, done.live, done.status], [site, 1, true, "applied"]);
  assert.equal(f.ownerRow("p1").epoch, 1);
  assert.equal(f.ownerRow("p1").confirmed_epoch, 1);
});

test("a lost acknowledgment replays to the recorded result; a reused key conflicts", async (t) => {
  const f = fixture(t);
  const first = await runChange(f.db, f.projection, pub("r1", "k"), f.ids);
  const again = await runChange(f.db, f.projection, pub("r1", "k"), f.ids);
  assert.deepEqual(again, first);
  assert.equal(f.ownerRow("p1").epoch, 1);
  await assert.rejects(requestChange(f.db, pub("r2", "k"), f.ids), (e) => {
    assert.ok(e instanceof PublicationError);
    assert.equal(e.code, "idempotency_conflict");
    return true;
  });
  await assert.rejects(requestChange(f.db, unpub("k"), f.ids), /reused/);
  assert.equal(f.publicRow("site1").revision_id, "r1");
});

test("republish after unpublish keeps the URL with a newer epoch", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a"), f.ids);
  await runChange(f.db, f.projection, unpub("b"), f.ids);
  const back = await runChange(f.db, f.projection, pub("r2", "c"), f.ids);
  assert.deepEqual([back.siteId, back.epoch, back.live], ["site1", 3, true]);
  assert.equal((await servePublic(f.projection, "site1", CSP)).status, 200);
});

test("input validation fails closed before any write", async (t) => {
  const f = fixture(t);
  for (const bad of [
    { ...pub("r1", "v"), owner: "" },
    { ...pub("r1", "v"), projectId: "../p1" },
    { ...pub("r1", "v"), opKey: "short" },
    { ...pub("r1", "v"), revisionId: "r 1" },
    { ...pub("r1", "v"), kind: "delete" },
  ]) {
    await assert.rejects(requestChange(f.db, bad, f.ids), PublicationError);
  }
  await assert.rejects(requestChange(f.db, unpub("never"), f.ids), /Nothing is published/);
  assert.equal(f.ownerRow("p1"), null);
  assert.equal((await servePublic(f.projection, "../x", CSP)).status, 404);
  assert.equal((await servePublic(f.projection, "missing", CSP)).status, 404);
});
