// Real local D1 (workerd via Miniflare) for the #62 publication core: two
// separate databases (owner store and public projection), persisted state,
// D1 batch() atomicity and numbered-parameter binding. No credentials,
// network or inference.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  SCHEMA_OWNER,
  SCHEMA_PROJECTION,
  requestChange,
  applyToProjection,
  runChange,
  servePublic,
  takedown,
} from "../src/publication.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-pub-d1-"));
const start = () =>
  new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "d1-publication",
          compatibilityDate: "2025-05-05",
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
const pub = (rev, k, expectedEpoch) => ({
  owner: "alice",
  projectId: "p1",
  opKey: key(k),
  kind: "publish",
  revisionId: rev,
  expectedEpoch,
});
const siteId = (n) => "site-" + String(n).padStart(12, "0");
const S1 = siteId(1);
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
  let n = 0;
  const ids = () => siteId(++n);

  // Projection database holds no owner identity.
  const columns = (await publicD1.prepare("PRAGMA table_info(public_sites)").all()).results.map(
    (c) => c.name,
  );
  assert.deepEqual(columns.sort(), ["epoch", "html", "revision_id", "site_id", "state"]);

  const first = await runChange(db, projection, pub("r1", "a", 0), ids);
  assert.deepEqual([first.siteId, first.epoch, first.live], [S1, 1, true]);
  // Cross-tenant: bob's project cannot be published by alice.
  await assert.rejects(
    requestChange(db, { ...pub("r1", "x", 0), projectId: "p2" }, ids),
    (e) => e.code === "not_found",
  );

  // Owner commit, then process loss before the projection apply.
  const pending = await requestChange(db, pub("r2", "b", 1), ids);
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
  const removed = await runChange(
    db,
    projection,
    { owner: "alice", projectId: "p1", opKey: key("c"), kind: "unpublish", expectedEpoch: 2 },
    ids,
  );
  assert.equal(removed.removed, true);
  assert.equal((await applyToProjection(projection, pending, DOC("two"))).outcome, "superseded");
  const replay = await runChange(db, projection, pub("r2", "b", 1), ids);
  assert.deepEqual([replay.live, replay.status], [false, "superseded"]);
  assert.equal((await servePublic(projection, S1, CSP)).status, 410);
  // A stale tab based on epoch 2 is refused.
  await assert.rejects(
    requestChange(db, pub("r2", "stale", 2), ids),
    (e) => e.code === "stale_version",
  );

  // Republish keeps the stable URL with a newer epoch.
  const back = await runChange(db, projection, pub("r2", "d", 3), ids);
  assert.deepEqual([back.siteId, back.epoch, back.live], [S1, 4, true]);
  const res = await servePublic(projection, S1, CSP);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /two/);

  // Replaying the applied first publish now reports current truth, not history.
  const old = await runChange(db, projection, pub("r1", "a", 0), ids);
  assert.deepEqual([old.status, old.live, old.servingEpoch], ["applied", false, 4]);

  // Founder takedown blocks the site and every later owner change.
  const down = await takedown(db, projection, { role: "founder" }, "p1", ids);
  assert.deepEqual([down.siteId, down.epoch], [S1, 5]);
  await assert.rejects(requestChange(db, pub("r1", "e", 5), ids), (e) => e.code === "taken_down");
  const gone = await servePublic(projection, S1, CSP);
  assert.equal(gone.status, 410);
  assert.equal(gone.headers.get("Cache-Control"), "no-store");

  // Ownership transfer fences the previous owner's replays.
  await ownerD1.prepare("UPDATE projects SET owner = 'carol' WHERE project_id = 'p1'").run();
  await assert.rejects(
    runChange(db, projection, pub("r2", "d", 3), ids),
    (e) => e.code === "not_found",
  );
  console.log(
    "PASS: local D1 publication core — two databases, batch binding, cross-tenant, restart, tombstone fence, stale tab, replay truth, takedown, transfer fence and stable URL",
  );
} finally {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
