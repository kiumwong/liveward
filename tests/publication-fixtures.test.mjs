import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  SCHEMA_OWNER,
  SCHEMA_PROJECTION,
  requestChange as coreRequestChange,
  applyToProjection,
  confirm,
  runChange as coreRunChange,
  takedown,
  transferOwnership,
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
  let n = 100;
  return {
    db: adapter(conns[0]),
    peer: adapter(conns[1]),
    projection: adapter(conns[2]),
    ids: () => siteId(++n),
    publicRow: (site) =>
      conns[2].prepare("SELECT * FROM public_sites WHERE site_id = ?").get(site) ?? null,
    conn: conns[0],
    transfer: (project, owner) =>
      conns[0].prepare("UPDATE projects SET owner = ? WHERE project_id = ?").run(owner, project),
    ownerRow: (project) =>
      conns[0].prepare("SELECT * FROM publications WHERE project_id = ?").get(project) ?? null,
  };
}

const key = (s) => (s + "-operation-key-000000").slice(0, 24);
const siteId = (n) => "site-" + String(n).padStart(12, "0");
const S1 = siteId(1);
// Each fixture project publishes at its own address. Limits stay out of the way here.
const ADDRESSES = { p1: S1, p2: siteId(2), nope: siteId(3) };
const limits = { accountSites: 9, totalSites: 99 };
const requestChange = (db, request) => coreRequestChange(db, request, { limits });
const runChange = (db, projection, request) => coreRunChange(db, projection, request, { limits });
const TK = key("transfer");
// The page a customer reviewed for each fixture revision.
const digestOf = (html) => createHash("sha256").update(html).digest("hex");
const TEXT = { r1: "one", r2: "two", b1: "bob" };
const pub = (rev, k, expectedEpoch, owner = "alice", projectId = "p1") => ({
  owner,
  projectId,
  opKey: key(k),
  kind: "publish",
  revisionId: rev,
  expectedEpoch,
  reviewedDigest: digestOf(DOC(TEXT[rev])),
  ...(expectedEpoch === 0 && { address: ADDRESSES[projectId] }),
});
const unpub = (k, expectedEpoch, owner = "alice", projectId = "p1") => ({
  owner,
  projectId,
  opKey: key(k),
  kind: "unpublish",
  expectedEpoch,
});
const DOC = (text) => `<!doctype html><html><body>${text}</body></html>`;
const CSP = "sandbox; default-src 'none'";
const code = (c) => (e) => {
  assert.ok(e instanceof PublicationError, e.message);
  assert.equal(e.code, c);
  return true;
};

test("first publish allocates one stable site ID server-side and serves it", async (t) => {
  const f = fixture(t);
  const a = await runChange(f.db, f.projection, pub("r1", "a", 0));
  assert.deepEqual(
    { siteId: a.siteId, epoch: a.epoch, projectedLive: a.projectedLive, status: a.status },
    { siteId: S1, epoch: 1, projectedLive: true, status: "applied" },
  );
  const b = await runChange(f.db, f.projection, pub("r2", "b", 1));
  assert.equal(b.siteId, S1, "stable URL per project");
  assert.equal(b.epoch, 2);
  const res = await servePublic(f.projection, S1, CSP);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /two/);
  assert.equal(res.headers.get("Content-Security-Policy"), CSP);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(f.ownerRow("p1").confirmed_revision, "r2");
});

test("a first publish needs a valid address, which is then permanent and never reused", async (t) => {
  const f = fixture(t);
  const first = pub("r1", "a", 0);
  for (const address of [
    undefined,
    null,
    ["sunrise"],
    "ab",
    "a".repeat(64),
    "Sunrise",
    "sun_rise",
    "sun rise",
    "-sun",
    "sun-",
    "sun--rise",
    "xn--sun",
    "sun.rise",
    "../sun",
    "www",
    "404",
    "index",
    "liveward",
  ])
    await assert.rejects(
      requestChange(f.db, { ...first, address }),
      code("invalid_address"),
      String(address),
    );
  const a = await runChange(f.db, f.projection, { ...first, address: "sunrise-bakery" });
  assert.equal(a.siteId, "sunrise-bakery");
  // Retrying with another address is a conflict; later requests can't name one.
  await assert.rejects(
    requestChange(f.db, { ...first, address: "sunset-bakery" }),
    code("idempotency_conflict"),
  );
  for (const later of [pub("r2", "b", 1), unpub("c", 1)])
    await assert.rejects(
      requestChange(f.db, { ...later, address: "sunset-bakery" }),
      code("address_fixed"),
    );
  // Another project can't have it, live or after unpublish.
  const bob = { ...pub("b1", "bob", 0, "bob", "p2"), address: "sunrise-bakery" };
  await assert.rejects(requestChange(f.db, bob), code("address_taken"));
  await runChange(f.db, f.projection, unpub("d", 1));
  await assert.rejects(requestChange(f.db, bob), code("address_taken"));
  assert.equal(f.ownerRow("p2"), null, "nothing recorded");
  assert.equal(
    (await runChange(f.db, f.projection, { ...bob, address: "bobs" })).siteId,
    "bobs",
    "the same operation works with a free address",
  );
});

test("limits are required and server-supplied; a request can't raise them", async (t) => {
  const f = fixture(t);
  for (const bad of [undefined, {}, { accountSites: 1 }, { accountSites: -1, totalSites: 5 }])
    await assert.rejects(
      coreRequestChange(f.db, pub("r1", "a", 0), { limits: bad }),
      code("unavailable"),
    );
  await assert.rejects(
    coreRequestChange(
      f.db,
      { ...pub("r1", "a", 0), limits: { accountSites: 9, totalSites: 9 } },
      { limits: { accountSites: 0, totalSites: 9 } },
    ),
    code("site_limit"),
  );
  assert.equal(f.ownerRow("p1"), null);
});

test("two tabs racing for the last slot: one wins, and updates and removal still work", async (t) => {
  const f = fixture(t);
  f.conn.exec("INSERT INTO projects VALUES ('p3', 'alice')");
  f.conn.prepare("INSERT INTO revisions VALUES ('p3', 'r1', ?)").run(DOC("one"));
  for (const [one, refusal] of [
    [{ accountSites: 1, totalSites: 9 }, "site_limit"],
    [{ accountSites: 9, totalSites: 1 }, "publishing_full"],
  ]) {
    f.conn.exec("DELETE FROM publications; DELETE FROM publication_ops");
    f.conn.exec("DELETE FROM publication_artifacts");
    const p3 = { ...pub("r1", "z", 0, "alice", "p3"), address: "third" };
    const results = await Promise.allSettled([
      coreRequestChange(f.db, pub("r1", "x", 0), { limits: one }),
      coreRequestChange(f.peer, p3, { limits: one }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const lost = results.findIndex((r) => r.status === "rejected");
    assert.equal(results[lost].reason.code, refusal);
    // The winner can update and unpublish at the limit, or after a downgrade to none.
    const winner = lost === 0 ? "p3" : "p1";
    const none = { limits: { accountSites: 0, totalSites: 0 } };
    await coreRequestChange(f.db, pub("r1", "u", 1, "alice", winner), none);
    await coreRequestChange(f.db, unpub("v", 2, "alice", winner));
    // Accepting the removal does not free the slot.
    const loser = lost === 0 ? pub("r1", "w", 0) : { ...p3, opKey: key("w") };
    await assert.rejects(coreRequestChange(f.db, loser, { limits: one }), code(refusal));
  }
});

test("concurrent first publishes from two tabs: one wins, the other is stale", async (t) => {
  const f = fixture(t);
  const results = await Promise.allSettled([
    requestChange(f.db, pub("r1", "x", 0)),
    requestChange(f.peer, pub("r2", "y", 0)),
  ]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason.code, "stale_version");
  assert.equal(f.ownerRow("p1").epoch, 1);
  assert.equal(f.ownerRow("p1").site_id, won[0].value.site_id);
});

test("a stale tab cannot silently overwrite a newer change", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  await runChange(f.db, f.projection, pub("r2", "b", 1));
  // A tab that loaded at epoch 1 tries to publish r1 again.
  await assert.rejects(requestChange(f.db, pub("r1", "c", 1)), code("stale_version"));
  await assert.rejects(requestChange(f.db, unpub("d", 1)), code("stale_version"));
  assert.equal(f.publicRow(S1).revision_id, "r2");
  assert.equal(f.ownerRow("p1").epoch, 2);
});

test("cross-tenant requests are refused with the same answer as a missing project", async (t) => {
  const f = fixture(t);
  const bob = await runChange(f.db, f.projection, pub("b1", "bob", 0, "bob", "p2"));
  for (const request of [
    pub("b1", "steal", 1, "alice", "p2"),
    unpub("drop", 1, "alice", "p2"),
    pub("r1", "ghost", 0, "alice", "nope"),
  ]) {
    await assert.rejects(requestChange(f.db, request), code("not_found"));
  }
  // A revision from another project cannot be published under this one.
  await assert.rejects(requestChange(f.db, pub("b1", "mix", 0)), code("revision_not_found"));
  assert.equal(f.publicRow(bob.siteId).state, "live");
  assert.equal(f.ownerRow("p1"), null);
});

test("an owner change in the projects table alone fences requests, replays and revision reads", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const pending = await requestChange(f.db, unpub("u", 1));
  f.transfer("p1", "carol");
  // Replaying alice's recorded operation no longer returns it.
  await assert.rejects(runChange(f.db, f.projection, unpub("u", 1)), code("not_found"));
  await assert.rejects(runChange(f.db, f.projection, pub("r1", "a", 0)), code("not_found"));
  assert.equal(f.publicRow(S1).state, "live");
  // A publish recorded before the transfer cannot read revisions afterwards.
  f.transfer("p1", "alice");
  const late = await requestChange(f.db, pub("r2", "late", 2));
  f.transfer("p1", "carol");
  await assert.rejects(runChange(f.db, f.projection, pub("r2", "late", 2)), code("not_found"));
  assert.equal(late.epoch, 3);
  assert.equal(pending.epoch, 2);
  // The new owner continues from the current epoch.
  const c = await runChange(f.db, f.projection, pub("r2", "carol", 3, "carol"));
  assert.deepEqual([c.siteId, c.epoch, c.projectedLive], [S1, 4, true]);
});

test("unpublish is acknowledged only after the tombstone is applied", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const op = await requestChange(f.db, unpub("u", 1));
  // Owner store records intent, but nothing is acknowledged yet.
  assert.equal(f.ownerRow("p1").desired_revision, null);
  assert.equal(f.ownerRow("p1").confirmed_state, "live");
  assert.equal((await servePublic(f.projection, op.site_id, CSP)).status, 200);
  const done = await runChange(f.db, f.projection, unpub("u", 1));
  assert.equal(done.projectedRemoved, true);
  assert.equal((await servePublic(f.projection, op.site_id, CSP)).status, 410);
  assert.equal(f.publicRow(op.site_id).html, null);
  assert.equal(f.ownerRow("p1").confirmed_state, "revoked");
});

test("a stale publish or repair never resurrects a site after a newer unpublish", async (t) => {
  const f = fixture(t);
  const stale = await requestChange(f.db, pub("r1", "slow", 0));
  await runChange(f.db, f.projection, unpub("u", 1));
  // The delayed apply of the older publish arrives after the tombstone.
  const { outcome } = await applyToProjection(f.projection, stale, DOC("old"));
  assert.equal(outcome, "superseded");
  assert.equal(await confirm(f.db, stale, outcome), "superseded");
  // A later repair replay of the same key is also fenced.
  const replay = await runChange(f.db, f.projection, pub("r1", "slow", 0));
  assert.deepEqual(
    [replay.projectedLive, replay.status, replay.servingEpoch],
    [false, "superseded", 2],
  );
  assert.equal(f.publicRow(stale.site_id).state, "revoked");
  assert.equal(f.ownerRow("p1").confirmed_state, "revoked");
});

test("replaying an applied operation after a newer one reports current truth", async (t) => {
  const f = fixture(t);
  // Publish A applied, then unpublish B: replaying A must not claim live.
  const a = await runChange(f.db, f.projection, pub("r1", "a", 0));
  assert.equal(a.projectedLive, true);
  await runChange(f.db, f.projection, unpub("b", 1));
  const replayA = await runChange(f.db, f.projection, pub("r1", "a", 0));
  assert.deepEqual(
    [replayA.status, replayA.projectedLive, replayA.servingEpoch],
    ["applied", false, 2],
    "historical status is kept, but it is not reported as live",
  );
  // Unpublish B applied, then republish C: replaying B must not claim removed.
  await runChange(f.db, f.projection, pub("r2", "c", 2));
  const replayB = await runChange(f.db, f.projection, unpub("b", 1));
  assert.deepEqual(
    [replayB.status, replayB.projectedRemoved, replayB.servingEpoch],
    ["applied", false, 3],
  );
  assert.equal((await servePublic(f.projection, S1, CSP)).status, 200);
});

test("a delayed acknowledgment racing a newer change is not reported as current", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  // B's caller applies its tombstone; before B confirms, C publishes and lands.
  let raced = false;
  const racing = {
    ...f.projection,
    async batch(statements) {
      const out = await f.projection.batch(statements);
      if (!raced) {
        raced = true;
        await runChange(f.db, f.projection, pub("r2", "c", 2));
      }
      return out;
    },
  };
  const b = await runChange(f.db, racing, unpub("b", 1));
  // What B's original caller sees: its recorded outcome, and a fresh
  // observation showing C, so B does not claim the site is removed.
  assert.equal(b.status, "applied");
  assert.equal(b.projectedRemoved, false);
  assert.deepEqual([b.observed.epoch, b.observed.state, b.servingEpoch], [3, "live", 3]);
  assert.equal(typeof b.observed.at, "number");
  // B's late confirmation never moves the confirmed version backwards.
  assert.deepEqual(
    [f.ownerRow("p1").confirmed_epoch, f.ownerRow("p1").confirmed_state],
    [3, "live"],
  );
});

test("an unavailable observation is reported as unknown, never as live or removed", async (t) => {
  const f = fixture(t);
  const blind = {
    ...f.projection,
    async first() {
      throw Error("projection read unavailable");
    },
  };
  const a = await runChange(f.db, blind, pub("r1", "a", 0));
  assert.deepEqual(
    [a.status, a.projectedLive, a.projectedRemoved, a.observed, a.servingEpoch],
    ["applied", null, null, null, null],
  );
  assert.equal(f.publicRow(S1).state, "live", "the change itself was applied");
});

test("an equal-epoch replay verifies state, revision and content", async (t) => {
  const f = fixture(t);
  const op = await requestChange(f.db, pub("r1", "a", 0));
  assert.equal((await applyToProjection(f.projection, op, DOC("one"))).outcome, "applied");
  assert.equal((await applyToProjection(f.projection, op, DOC("one"))).outcome, "applied");
  await assert.rejects(applyToProjection(f.projection, op, DOC("tampered")), code("integrity"));
  await assert.rejects(
    applyToProjection(f.projection, { ...op, revision_id: "r2" }, DOC("one")),
    code("integrity"),
  );
  await assert.rejects(
    applyToProjection(f.projection, { ...op, kind: "unpublish", revision_id: null }, null),
    code("integrity"),
  );
  assert.equal(f.publicRow(op.site_id).state, "live");
});

test("founder takedown is permanent for the owner and fences stale applies", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const stale = await requestChange(f.db, pub("r2", "b", 1));
  await assert.rejects(
    takedown(f.db, f.projection, { role: "member" }, "p1", f.ids),
    code("forbidden"),
  );
  const down = await takedown(f.db, f.projection, { role: "founder" }, "p1", f.ids);
  assert.deepEqual(down, { siteId: S1, epoch: 3, blocked: true });
  // Replaying the takedown is idempotent.
  assert.deepEqual(await takedown(f.db, f.projection, { role: "founder" }, "p1", f.ids), down);
  // The earlier pending publish cannot land, and the owner cannot republish or unpublish.
  assert.equal((await applyToProjection(f.projection, stale, DOC("two"))).outcome, "superseded");
  await assert.rejects(requestChange(f.db, pub("r2", "c", 3)), code("taken_down"));
  await assert.rejects(requestChange(f.db, unpub("d", 3)), code("taken_down"));
  const gone = await servePublic(f.projection, S1, CSP);
  assert.equal(gone.status, 410);
  assert.equal(f.publicRow(S1).state, "blocked");
  assert.equal(f.ownerRow("p1").confirmed_state, "blocked");
  // A never-published project can be blocked before its first publish.
  const pre = await takedown(f.db, f.projection, { role: "founder" }, "p2", f.ids);
  assert.equal(pre.epoch, 1);
  await assert.rejects(requestChange(f.db, pub("b1", "e", 0, "bob", "p2")), code("taken_down"));
});

test("a crash at each cross-store boundary is reconciled by replaying the key", async (t) => {
  const f = fixture(t);
  const request = pub("r1", "crash", 0);
  // 1. Crash before the owner commit: nothing recorded, replay creates it.
  f.db.failAt(1);
  await assert.rejects(runChange(f.db, f.projection, request), /injected/);
  assert.equal(f.ownerRow("p1"), null);
  // 2. Owner committed, crash before projection apply.
  f.projection.failAt(1);
  await assert.rejects(runChange(f.db, f.projection, request), /injected/);
  assert.equal(f.ownerRow("p1").confirmed_epoch, 0, "owner commit is not a live success");
  const site = f.ownerRow("p1").site_id;
  assert.equal(f.publicRow(site), null);
  // 3. Projection applied, crash before confirmation.
  f.db.failAt(2);
  await assert.rejects(runChange(f.db, f.projection, request), /injected/);
  assert.equal(f.publicRow(site).state, "live");
  assert.equal(f.ownerRow("p1").confirmed_epoch, 0);
  // Reconcile: the same key converges without a second operation or epoch.
  const done = await runChange(f.db, f.projection, request);
  assert.deepEqual(
    [done.siteId, done.epoch, done.projectedLive, done.status],
    [site, 1, true, "applied"],
  );
  assert.equal(f.ownerRow("p1").epoch, 1);
  assert.equal(f.ownerRow("p1").confirmed_epoch, 1);
});

test("a lost acknowledgment replays to the recorded result; a reused key conflicts", async (t) => {
  const f = fixture(t);
  const first = await runChange(f.db, f.projection, pub("r1", "k", 0));
  const again = await runChange(f.db, f.projection, pub("r1", "k", 0));
  // Same result apart from the observation time.
  assert.deepEqual(
    { ...again, observed: { ...again.observed, at: 0 } },
    { ...first, observed: { ...first.observed, at: 0 } },
  );
  assert.equal(f.ownerRow("p1").epoch, 1);
  await assert.rejects(requestChange(f.db, pub("r2", "k", 0)), code("idempotency_conflict"));
  await assert.rejects(requestChange(f.db, pub("r1", "k", 1)), code("idempotency_conflict"));
  await assert.rejects(requestChange(f.db, unpub("k", 0)), code("idempotency_conflict"));
  assert.equal(f.publicRow(S1).revision_id, "r1");
});

test("republish after unpublish keeps the URL with a newer epoch", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  await runChange(f.db, f.projection, unpub("b", 1));
  const back = await runChange(f.db, f.projection, pub("r2", "c", 2));
  assert.deepEqual([back.siteId, back.epoch, back.projectedLive], [S1, 3, true]);
  assert.equal((await servePublic(f.projection, S1, CSP)).status, 200);
});

test("documents are validated before they reach the projection", async (t) => {
  const f = fixture(t);
  const op = await requestChange(f.db, pub("r1", "a", 0));
  for (const bad of [
    null,
    42,
    "<html>no doctype</html>",
    "<!doctype html><html><body>unterminated",
    "<!doctype html>" + "x".repeat(160001) + "</html>",
  ]) {
    await assert.rejects(applyToProjection(f.projection, op, bad), code("invalid_document"));
  }
  assert.equal(f.publicRow(op.site_id), null);
});

test("input validation fails closed before any write", async (t) => {
  const f = fixture(t);
  for (const bad of [
    { ...pub("r1", "v", 0), owner: "" },
    { ...pub("r1", "v", 0), owner: ["alice"] },
    { ...pub("r1", "v", 0), projectId: "../p1" },
    { ...pub("r1", "v", 0), projectId: ["p1"] },
    { ...pub("r1", "v", 0), opKey: "short" },
    { ...pub("r1", "v", 0), opKey: { toString: () => key("v") } },
    { ...pub("r1", "v", 0), revisionId: "r 1" },
    { ...pub("r1", "v", 0), revisionId: undefined },
    { ...pub("r1", "v", 0), kind: "delete" },
    { ...pub("r1", "v", 0), reviewedDigest: undefined },
    { ...pub("r1", "v", 0), reviewedDigest: "abc" },
    { ...pub("r1", "v", 0), expectedEpoch: undefined },
    { ...pub("r1", "v", 0), expectedEpoch: -1 },
    { ...pub("r1", "v", 0), expectedEpoch: "0" },
  ]) {
    await assert.rejects(requestChange(f.db, bad), PublicationError);
  }
  await assert.rejects(requestChange(f.db, unpub("never", 0)), code("not_published"));
  assert.equal(f.ownerRow("p1"), null);
});

test("every public response carries the same security headers", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  await runChange(f.db, f.projection, pub("b1", "b", 0, "bob", "p2"));
  await runChange(f.db, f.projection, unpub("c", 1, "bob", "p2"));
  const responses = {
    200: await servePublic(f.projection, S1, CSP),
    410: await servePublic(f.projection, siteId(2), CSP),
    404: await servePublic(f.projection, "missing-site-0000000", CSP),
    "404-shape": await servePublic(f.projection, "../x", CSP),
  };
  for (const [label, res] of Object.entries(responses)) {
    assert.equal(String(res.status), label.slice(0, 3));
    assert.equal(res.headers.get("Cache-Control"), "no-store", label);
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff", label);
    assert.equal(res.headers.get("Referrer-Policy"), "no-referrer", label);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow", label);
    assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin", label);
    assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin", label);
    assert.ok(res.headers.get("Content-Security-Policy"), label);
  }
  assert.equal(responses[404].headers.get("Content-Type"), "text/plain; charset=utf-8");
  assert.equal(
    responses[404].headers.get("Content-Security-Policy"),
    "default-src 'none'; frame-ancestors 'none'",
  );
});

test("a founder transfer supersedes pending publish and unpublish and fences the projection", async (t) => {
  const f = fixture(t);
  const founder = { role: "founder" };
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const pendingUnpub = await requestChange(f.db, unpub("u", 1));
  await assert.rejects(
    transferOwnership(f.db, f.projection, { role: "member" }, "p1", "carol", TK),
    code("forbidden"),
  );
  const moved = await transferOwnership(f.db, f.projection, founder, "p1", "carol", TK);
  assert.deepEqual(moved, {
    owner: "carol",
    transferKey: TK,
    siteId: S1,
    epoch: 3,
    fenced: true,
    frozen: { state: "live", revisionId: "r1", fromEpoch: 1 },
    supersededBy: null,
  });
  // Alice's pending unpublish is superseded in the owner store ...
  assert.equal(
    f.conn.prepare("SELECT status FROM publication_ops WHERE op_key = ?").get(key("u")).status,
    "superseded",
  );
  // ... cannot land on the projection, and its late confirmation changes nothing.
  const late = await applyToProjection(f.projection, pendingUnpub, null);
  assert.equal(late.outcome, "superseded");
  assert.equal(await confirm(f.db, pendingUnpub, late.outcome), "superseded");
  assert.deepEqual([f.publicRow(S1).state, f.publicRow(S1).epoch], ["live", 3]);
  assert.deepEqual(
    [f.ownerRow("p1").confirmed_epoch, f.ownerRow("p1").confirmed_state],
    [3, "live"],
  );
  // Replays by the previous owner are refused; the new owner continues.
  await assert.rejects(runChange(f.db, f.projection, unpub("u", 1)), code("not_found"));
  const c = await runChange(f.db, f.projection, unpub("cu", 3, "carol"));
  assert.deepEqual([c.epoch, c.projectedRemoved], [4, true]);
  // Replaying the transfer is idempotent: it keeps its own epoch, reports the
  // newer change that followed it and does not advance anything.
  const replay = await transferOwnership(f.db, f.projection, founder, "p1", "carol", TK);
  assert.deepEqual([replay.epoch, replay.frozen, replay.supersededBy], [3, null, 4]);
  assert.equal(f.ownerRow("p1").epoch, 4);
  // A new key for the owner the project already has records nothing.
  await assert.rejects(
    transferOwnership(f.db, f.projection, founder, "p1", "carol", key("again")),
    code("already_owner"),
  );
  // The same key with other inputs is a conflict, not a second transfer.
  await assert.rejects(
    transferOwnership(f.db, f.projection, founder, "p1", "dave", TK),
    code("idempotency_conflict"),
  );
});

test("a publish that wins the race before the fence is frozen and recorded as served", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const stale = await requestChange(f.db, pub("r2", "b", 1));
  // The apply lands before the transfer's projection fence.
  assert.equal((await applyToProjection(f.projection, stale, DOC("two"))).outcome, "applied");
  const moved = await transferOwnership(f.db, f.projection, { role: "founder" }, "p1", "carol", TK);
  assert.equal(moved.epoch, 3);
  assert.deepEqual([f.publicRow(S1).epoch, f.publicRow(S1).revision_id], [3, "r2"]);
  // The owner store records what is actually served, not the stale op.
  assert.deepEqual(
    [f.ownerRow("p1").confirmed_epoch, f.ownerRow("p1").confirmed_revision],
    [3, "r2"],
  );
  assert.equal(await confirm(f.db, stale, "applied"), "superseded");
});

test("a crash between the transfer's owner commit and projection fence is reconciled by replay", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const pending = await requestChange(f.db, pub("r2", "b", 1));
  f.projection.failAt(1);
  await assert.rejects(
    transferOwnership(f.db, f.projection, { role: "founder" }, "p1", "carol", TK),
    /injected/,
  );
  // Not acknowledged; replay completes the fence at the same epoch.
  const moved = await transferOwnership(f.db, f.projection, { role: "founder" }, "p1", "carol", TK);
  assert.equal(moved.epoch, 3);
  assert.equal(f.publicRow(S1).epoch, 3);
  assert.equal((await applyToProjection(f.projection, pending, DOC("two"))).outcome, "superseded");
});

test("a transfer of a reserved, never-served site leaves a durable non-serving fence", async (t) => {
  const f = fixture(t);
  // First publish recorded (site reserved, epoch 1) but never applied.
  const pending = await requestChange(f.db, pub("r1", "a", 0));
  assert.equal(f.publicRow(S1), null);
  const moved = await transferOwnership(f.db, f.projection, { role: "founder" }, "p1", "carol", TK);
  assert.deepEqual(moved, {
    owner: "carol",
    transferKey: TK,
    siteId: S1,
    epoch: 2,
    fenced: true,
    frozen: { state: "revoked", revisionId: null, fromEpoch: null },
    supersededBy: null,
  });
  // The fence row exists at the transfer's own epoch and serves nothing.
  assert.deepEqual(
    [f.publicRow(S1).epoch, f.publicRow(S1).state, f.publicRow(S1).html],
    [2, "revoked", null],
  );
  // The old owner's pending first publish can no longer land.
  assert.equal((await applyToProjection(f.projection, pending, DOC("one"))).outcome, "superseded");
  assert.equal((await servePublic(f.projection, S1, CSP)).status, 410);
  assert.deepEqual(
    [f.ownerRow("p1").confirmed_epoch, f.ownerRow("p1").confirmed_state],
    [2, "revoked"],
  );
  // The new owner publishes from the fence epoch; the fence marker clears.
  const c = await runChange(f.db, f.projection, pub("r2", "c", 2, "carol"));
  assert.deepEqual([c.epoch, c.projectedLive], [3, true]);
  assert.equal(f.publicRow(S1).fenced_from, null);
});

test("a fenced served row records the epoch it was served from", async (t) => {
  const f = fixture(t);
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const moved = await transferOwnership(f.db, f.projection, { role: "founder" }, "p1", "carol", TK);
  assert.deepEqual(moved.frozen, { state: "live", revisionId: "r1", fromEpoch: 1 });
  assert.deepEqual([f.publicRow(S1).epoch, f.publicRow(S1).fenced_from], [2, 1]);
  // A replay of the pre-fence publish is distinguishable: not current.
  f.transfer("p1", "alice");
  const replay = await runChange(f.db, f.projection, pub("r1", "a", 0));
  assert.deepEqual(
    [replay.status, replay.projectedLive, replay.servingEpoch],
    ["applied", false, 2],
  );
});

test("a lost transfer acknowledgment followed by a newer change replays at the transfer's own epoch", async (t) => {
  const f = fixture(t);
  const founder = { role: "founder" };
  await runChange(f.db, f.projection, pub("r1", "a", 0));
  const stale = await requestChange(f.db, pub("r2", "b", 1));
  // The owner store commits the transfer at epoch 3; the projection fence is lost.
  f.projection.failAt(1);
  await assert.rejects(
    transferOwnership(f.db, f.projection, founder, "p1", "carol", TK),
    /injected/,
  );
  assert.equal(f.publicRow(S1).epoch, 1);
  // The new owner publishes and is served at epoch 4 before the transfer is replayed.
  const c = await runChange(f.db, f.projection, pub("r2", "c", 3, "carol"));
  assert.deepEqual([c.epoch, c.projectedLive], [4, true]);
  const before = { owner: f.ownerRow("p1"), site: f.publicRow(S1) };
  // Replay fences at the recorded epoch 3, not the project's current epoch 4,
  // and leaves the newer desired, served and confirmed records untouched.
  const replay = await transferOwnership(f.db, f.projection, founder, "p1", "carol", TK);
  assert.deepEqual(
    [replay.epoch, replay.fenced, replay.frozen, replay.supersededBy],
    [3, true, null, 4],
  );
  assert.deepEqual(f.ownerRow("p1"), before.owner);
  assert.deepEqual(f.publicRow(S1), before.site);
  assert.deepEqual(
    [f.ownerRow("p1").epoch, f.ownerRow("p1").confirmed_epoch, f.ownerRow("p1").desired_revision],
    [4, 4, "r2"],
  );
  // The old owner's pending publish still cannot land or confirm.
  assert.equal((await applyToProjection(f.projection, stale, DOC("two"))).outcome, "superseded");
  assert.equal(await confirm(f.db, stale, "superseded"), "superseded");
  assert.equal(f.publicRow(S1).epoch, 4);
  // The transfer record is immutable: one row, its own epoch.
  assert.deepEqual(
    f.conn
      .prepare("SELECT from_owner, to_owner, epoch, state FROM ownership_transfers")
      .all()
      .map((r) => ({ ...r })),
    [{ from_owner: "alice", to_owner: "carol", epoch: 3, state: "recorded" }],
  );
});

test("a transfer of a never-published project records no site and needs no fence", async (t) => {
  const f = fixture(t);
  const moved = await transferOwnership(f.db, f.projection, { role: "founder" }, "p2", "carol", TK);
  assert.deepEqual([moved.siteId, moved.epoch, moved.fenced], [null, null, true]);
  assert.equal(f.ownerRow("p2"), null);
  await assert.rejects(
    transferOwnership(f.db, f.projection, { role: "founder" }, "p9", "carol", key("missing")),
    code("not_found"),
  );
  await assert.rejects(
    transferOwnership(f.db, f.projection, { role: "founder" }, "p2", "dave", "short"),
    code("invalid"),
  );
});
