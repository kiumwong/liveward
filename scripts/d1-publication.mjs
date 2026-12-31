// Real local D1 (workerd via Miniflare) for the #62 publication core: two
// separate databases (owner store and public projection), persisted state,
// D1 batch() atomicity and numbered-parameter binding. No credentials,
// network or inference.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  SCHEMA_OWNER,
  SCHEMA_PROJECTION,
  requestChange as coreRequestChange,
  applyToProjection,
  runChange as coreRunChange,
  servePublic,
  takedown,
  transferOwnership,
} from "../src/publication.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-pub-d1-"));
const start = () =>
  new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "d1-publication",
          compatibilityDate: "2026-03-24",
          env: {
            OWNER: { type: "d1", id: "owner-local" },
            PUBLIC: { type: "d1", id: "public-local" },
          },
          manifest: {
            mainModule: "m.mjs",
            modules: {
              "m.mjs": { type: "esm", contents: "export default{fetch(){return new Response()}}" },
            },
          },
        },
      },
    ],
    cf: false,
  });
const adapter = (d1) => ({
  async batch(statements) {
    const results = await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...s.params)));
    return results.map((r) => r.results ?? []);
  },
  async first(sql, params = []) {
    return (
      (await d1
        .prepare(sql)
        .bind(...params)
        .first()) ?? null
    );
  },
});
const schema = (sql) =>
  sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
const key = (s) => (s + "-operation-key-000000").slice(0, 24);
// The digest of the page each fixture revision builds to.
const TEXT = { r1: "one", r2: "two", q1: "q1", q2: "q2", e1: "e1", e2: "e2" };
const reviewed = (rev) =>
  rev &&
  createHash("sha256")
    .update(`<!doctype html><html><body>${TEXT[rev]}</body></html>`)
    .digest("hex");
const pub = (rev, k, expectedEpoch) => ({
  owner: "alice",
  projectId: "p1",
  opKey: key(k),
  kind: "publish",
  revisionId: rev,
  expectedEpoch,
  reviewedDigest: reviewed(rev),
  ...(expectedEpoch === 0 && { address: S1 }),
});
const siteId = (n) => "site-" + String(n).padStart(12, "0");
const S1 = siteId(1);
const limits = { accountSites: 5, totalSites: 20 };
const requestChange = (db, request) => coreRequestChange(db, request, { limits });
// Adds the address a first publish must name: one per fixture project.
const runChange = (db, projection, request) =>
  coreRunChange(
    db,
    projection,
    request.kind === "publish" && request.expectedEpoch === 0
      ? { address: "site-" + request.projectId, ...request }
      : request,
    { limits },
  );
const DOC = (text) => `<!doctype html><html><body>${text}</body></html>`;
const CSP = "sandbox; default-src 'none'";

let mf = start();
try {
  let ownerD1 = await mf.getD1Database("OWNER");
  let publicD1 = await mf.getD1Database("PUBLIC");
  await ownerD1.batch(schema(SCHEMA_OWNER).map((s) => ownerD1.prepare(s)));
  await publicD1.batch(schema(SCHEMA_PROJECTION).map((s) => publicD1.prepare(s)));
  await ownerD1.batch([
    ownerD1.prepare("INSERT INTO projects VALUES ('p1','alice'),('p2','bob')"),
    ownerD1.prepare(
      "INSERT INTO revisions VALUES ('p1','r1','<!doctype html><html><body>one</body></html>'),('p1','r2','<!doctype html><html><body>two</body></html>')",
    ),
  ]);
  let db = adapter(ownerD1);
  let projection = adapter(publicD1);

  // Projection database holds no owner identity.
  const columns = (await publicD1.prepare("PRAGMA table_info(public_sites)").all()).results.map(
    (c) => c.name,
  );
  assert.deepEqual(columns.sort(), [
    "epoch",
    "fenced_from",
    "html",
    "revision_id",
    "site_id",
    "state",
  ]);

  const first = await runChange(db, projection, pub("r1", "a", 0));
  assert.deepEqual([first.siteId, first.epoch, first.projectedLive], [S1, 1, true]);
  // Cross-tenant: bob's project cannot be published by alice.
  await assert.rejects(
    requestChange(db, { ...pub("r1", "x", 0), projectId: "p2" }),
    (e) => e.code === "not_found",
  );

  // Owner commit, then process loss before the projection apply.
  const pending = await requestChange(db, pub("r2", "b", 1));
  await mf.dispose();
  mf = start();
  ownerD1 = await mf.getD1Database("OWNER");
  publicD1 = await mf.getD1Database("PUBLIC");
  db = adapter(ownerD1);
  projection = adapter(publicD1);
  assert.equal(
    (await db.first("SELECT confirmed_revision FROM publications")).confirmed_revision,
    "r1",
  );
  assert.match(await (await servePublic(projection, S1, CSP)).text(), /one/);

  // An unpublish lands first; the delayed publish must not resurrect the site.
  const removed = await runChange(db, projection, {
    owner: "alice",
    projectId: "p1",
    opKey: key("c"),
    kind: "unpublish",
    expectedEpoch: 2,
  });
  assert.equal(removed.projectedRemoved, true);
  assert.equal((await applyToProjection(projection, pending, DOC("two"))).outcome, "superseded");
  const replay = await runChange(db, projection, pub("r2", "b", 1));
  assert.deepEqual([replay.projectedLive, replay.status], [false, "superseded"]);
  assert.equal((await servePublic(projection, S1, CSP)).status, 410);
  // A stale tab based on epoch 2 is refused.
  await assert.rejects(requestChange(db, pub("r2", "stale", 2)), (e) => e.code === "stale_version");

  // Republish keeps the stable URL with a newer epoch.
  const back = await runChange(db, projection, pub("r2", "d", 3));
  assert.deepEqual([back.siteId, back.epoch, back.projectedLive], [S1, 4, true]);
  const res = await servePublic(projection, S1, CSP);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /two/);

  // Replaying the applied first publish now reports current truth, not history.
  const old = await runChange(db, projection, pub("r1", "a", 0));
  assert.deepEqual([old.status, old.projectedLive, old.servingEpoch], ["applied", false, 4]);

  // Founder takedown blocks the site and every later owner change.
  const down = await takedown(db, projection, { role: "founder" }, "p1");
  assert.deepEqual([down.siteId, down.epoch], [S1, 5]);
  await assert.rejects(requestChange(db, pub("r1", "e", 5)), (e) => e.code === "taken_down");
  const gone = await servePublic(projection, S1, CSP);
  assert.equal(gone.status, 410);
  assert.equal(gone.headers.get("Cache-Control"), "no-store");

  // Ownership transfer fences the previous owner's replays.
  const moved = await transferOwnership(
    db,
    projection,
    { role: "founder" },
    "p1",
    "carol",
    "transfer-key-d1-0000001",
  );
  assert.deepEqual([moved.epoch, (await servePublic(projection, S1, CSP)).status], [6, 410]);
  await assert.rejects(runChange(db, projection, pub("r2", "d", 3)), (e) => e.code === "not_found");
  // Reverse direction on D1: an applied unpublish replayed after a republish.
  await ownerD1.batch([
    ownerD1.prepare("INSERT INTO projects VALUES ('p3','dana')"),
    ownerD1.prepare(
      "INSERT INTO revisions VALUES ('p3','q1','<!doctype html><html><body>q1</body></html>'),('p3','q2','<!doctype html><html><body>q2</body></html>')",
    ),
  ]);
  const dana = (kind, k, expectedEpoch, revisionId) => ({
    owner: "dana",
    projectId: "p3",
    opKey: key(k),
    kind,
    revisionId,
    expectedEpoch,
    reviewedDigest: reviewed(revisionId),
  });
  await runChange(db, projection, dana("publish", "p3a", 0, "q1"));
  await runChange(db, projection, dana("unpublish", "p3b", 1));
  await runChange(db, projection, dana("publish", "p3c", 2, "q2"));
  const oldUnpub = await runChange(db, projection, dana("unpublish", "p3b", 1));
  assert.deepEqual(
    [oldUnpub.status, oldUnpub.projectedRemoved, oldUnpub.servingEpoch],
    ["applied", false, 3],
  );

  // Independent contenders: a second workerd runtime on the same persisted
  // databases races the first one (LW62-PUBLICATION-02).
  const mf2 = start();
  // Two local runtimes share SQLite files, so a contender can get SQLITE_BUSY.
  // That is fail-closed (nothing committed); the contract is to replay the
  // same key, which must then converge or report stale_version.
  const contend = async (run) => {
    for (let i = 0; ; i++) {
      try {
        return { ok: true, value: await run() };
      } catch (e) {
        if (/SQLITE_BUSY/.test(e.message) && i < 10) {
          busy++;
          await new Promise((r) => setTimeout(r, 20 * (i + 1)));
          continue;
        }
        return { ok: false, code: e.code, message: e.message };
      }
    }
  };
  let busy = 0;
  try {
    const db2 = adapter(await mf2.getD1Database("OWNER"));
    const projection2 = adapter(await mf2.getD1Database("PUBLIC"));
    await ownerD1.batch([
      ownerD1.prepare("INSERT INTO projects VALUES ('p4','erin')"),
      ownerD1.prepare(
        "INSERT INTO revisions VALUES ('p4','e1','<!doctype html><html><body>e1</body></html>'),('p4','e2','<!doctype html><html><body>e2</body></html>')",
      ),
    ]);
    const erin = (kind, k, expectedEpoch, revisionId) => ({
      owner: "erin",
      projectId: "p4",
      opKey: key(k),
      kind,
      revisionId,
      expectedEpoch,
      reviewedDigest: reviewed(revisionId),
    });
    // Two runtimes race the first publish: exactly one wins, the other is stale.
    const first = await Promise.all([
      contend(() => runChange(db, projection, erin("publish", "e-a", 0, "e1"))),
      contend(() => runChange(db2, projection2, erin("publish", "e-b", 0, "e2"))),
    ]);
    const won = first.filter((r) => r.ok);
    assert.equal(won.length, 1, JSON.stringify(first));
    assert.equal(first.find((r) => !r.ok).code, "stale_version");
    const site = won[0].value.siteId;
    // Publish and unpublish race from the same base epoch: one wins, and the
    // served state matches the winner's report.
    const race = await Promise.all([
      contend(() => runChange(db, projection, erin("publish", "e-c", 1, "e2"))),
      contend(() => runChange(db2, projection2, erin("unpublish", "e-d", 1))),
    ]);
    const winner = race.filter((r) => r.ok);
    assert.equal(winner.length, 1, JSON.stringify(race));
    assert.equal(race.find((r) => !r.ok).code, "stale_version");
    const status = (await servePublic(projection2, site, CSP)).status;
    assert.equal(status, winner[0].value.kind === "publish" ? 200 : 410);
    assert.equal(
      winner[0].value.kind === "publish"
        ? winner[0].value.projectedLive
        : winner[0].value.projectedRemoved,
      true,
    );
    // Concurrent replays of the same key from both runtimes converge on one epoch.
    const replays = await Promise.all([
      contend(() => runChange(db, projection, erin("publish", "e-e", 2, "e1"))),
      contend(() => runChange(db2, projection2, erin("publish", "e-e", 2, "e1"))),
    ]);
    assert.ok(
      replays.every((r) => r.ok),
      JSON.stringify(replays),
    );
    assert.deepEqual(
      replays.map((r) => [r.value.epoch, r.value.projectedLive]),
      [
        [3, true],
        [3, true],
      ],
    );
    assert.equal(
      (await db2.first("SELECT epoch FROM publications WHERE project_id = 'p4'")).epoch,
      3,
    );
    console.log("  two-runtime contention: " + busy + " SQLITE_BUSY refusal(s) replayed by key");
  } finally {
    await mf2.dispose();
  }
  // The read-only sites Worker itself on workerd, bound only to the public
  // projection database (same persisted state), serving what the core wrote.
  const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const sitesMf = new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "liveward-sites-local",
          compatibilityDate: "2026-03-24",
          env: { PUBLIC: { type: "d1", id: "public-local" } },
          manifest: {
            mainModule: "src/sites-worker.mjs",
            modules: {
              "src/sites-worker.mjs": { type: "esm", contents: source("src/sites-worker.mjs") },
              "src/site-csp.mjs": { type: "esm", contents: source("src/site-csp.mjs") },
              "public/content-csp.js": { type: "esm", contents: source("public/content-csp.js") },
            },
          },
        },
      },
    ],
    cf: false,
  });
  try {
    const p4 = await db.first("SELECT site_id FROM publications WHERE project_id = 'p4'");
    const served = await sitesMf.dispatchFetch("http://sites.local/" + p4.site_id);
    assert.equal(served.status, 200);
    assert.match(await served.text(), /e1/);
    assert.match(
      served.headers.get("Content-Security-Policy"),
      /^sandbox allow-forms; .*frame-ancestors 'none'$/,
    );
    assert.equal(served.headers.get("Set-Cookie"), null);
    const blocked = await sitesMf.dispatchFetch("http://sites.local/" + S1);
    assert.equal(blocked.status, 410);
    await blocked.arrayBuffer();
    const post = await sitesMf.dispatchFetch("http://sites.local/" + p4.site_id, {
      method: "POST",
    });
    assert.equal(post.status, 405);
    await post.arrayBuffer();
    const other = await sitesMf.dispatchFetch("http://sites.local/api/generate");
    assert.equal(other.status, 404);
    await other.arrayBuffer();

    // Database cost per public view (LW62-CAPACITY evidence): servePublic's
    // own query, metered by D1. One primary-key lookup, never a write, on
    // every path; a malformed ID never reaches the database. This bounds D1
    // use only; each view still counts as a Worker invocation.
    const cost = { queries: 0, read: 0, written: 0 };
    const metered = {
      async first(sql, params = []) {
        const r = await publicD1
          .prepare(sql)
          .bind(...params)
          .all();
        cost.queries++;
        cost.read += r.meta.rows_read;
        cost.written += r.meta.rows_written;
        return r.results[0] ?? null;
      },
    };
    const views = {};
    for (const [label, site] of [
      ["live", p4.site_id],
      ["blocked", S1],
      ["missing", "site-never-published-0001"],
      ["malformed", "x"],
    ]) {
      Object.assign(cost, { queries: 0, read: 0, written: 0 });
      await (await servePublic(metered, site, CSP)).arrayBuffer();
      views[label] = { ...cost };
    }
    assert.deepEqual(views, {
      live: { queries: 1, read: 1, written: 0 },
      blocked: { queries: 1, read: 1, written: 0 },
      missing: { queries: 1, read: 0, written: 0 },
      malformed: { queries: 0, read: 0, written: 0 },
    });
    console.log("  D1 cost per public view (queries/rows read/written): " + JSON.stringify(views));
  } finally {
    await sitesMf.dispose();
  }
  console.log(
    "PASS: local D1 publication core — two databases, batch binding, cross-tenant, restart, tombstone fence, stale tab, replay truth, takedown, transfer fence, both replay directions, two-runtime contenders, sites Worker on workerd, D1 cost per view and stable URL",
  );
} finally {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
