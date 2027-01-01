import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BADGE_HTML, publishable } from "../src/badge.mjs";
import { createPageBuilder } from "../src/public-page.mjs";
import { LAUNCH_LIMITS } from "../src/publication-release.mjs";
import {
  accountSitesRemoved,
  artifactDigest,
  closeAccountSites,
  confirmRecorded,
  confirmServing,
  finishRecorded,
  forgetAccount,
  MAX_PUBLIC_BYTES,
  prepareArtifact,
  publicationStatus,
  requestChange,
  runChange,
  SCHEMA_OWNER,
  takedown,
  transferOwnership,
} from "../src/publication.mjs";
import { validPrivateDocument } from "../src/workspace/document.mjs";
import { auditServing, MAX_BUCKET_BYTES, reconcile, siteServing } from "../src/static-sites.mjs";
import { args, cloud, doc, ORIGIN, world } from "./fixtures/static-cloud.mjs";

// The publication core and static hosting joined, offline: what a customer is
// told must match what the (fake) public origin serves.

const limits = { accountSites: 9, totalSites: 20 };
const adapter = (conn) => ({
  async batch(statements) {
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
});

function joined(t, hooks = {}) {
  const w = world();
  const c = cloud({ hooks });
  const owner = new DatabaseSync(":memory:");
  owner.exec(SCHEMA_OWNER);
  t.after(() => owner.close());
  const db = adapter(owner);
  const projection = adapter(w.sqlite);
  const check = (site) => siteServing(w.db, site);
  let keys = 0;
  const project = (id, revisions, who = "alice") => {
    owner.prepare("INSERT INTO projects VALUES (?, ?)").run(id, who);
    for (const [rev, html] of Object.entries(revisions))
      owner.prepare("INSERT INTO revisions VALUES (?, ?, ?)").run(id, rev, html);
  };
  const request = async (projectId, kind, revisionId, expectedEpoch, build, who = "alice") => ({
    owner: who,
    projectId,
    kind,
    revisionId,
    expectedEpoch,
    opKey: "operation-key-" + String(++keys).padStart(6, "0"),
    reviewedDigest:
      kind === "publish"
        ? (await prepareArtifact(db, { owner: who, projectId, revisionId }, build)).digest
        : undefined,
    address: kind === "publish" && expectedEpoch === 0 ? "site-" + projectId : undefined,
  });
  return {
    w,
    c,
    db,
    owner,
    projection,
    check,
    project,
    request,
    run: (req, build) => runChange(db, projection, req, { build, limits }),
    deploy: () => reconcile(args(w, c)),
    confirm: (id) => confirmServing(db, id, check),
    status: (id, who = "alice") => publicationStatus(db, { owner: who, projectId: id }, check),
    async visit(siteId) {
      const res = await c.fetch(ORIGIN + "/" + siteId + "/");
      return res.status === 200 ? await res.text() : res.status;
    },
  };
}
const count = (conn, table) => conn.prepare("SELECT COUNT(*) n FROM " + table).get().n;

test("Live, Updating, Removing and Unpublished follow the public address, not the database", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A"), r2: doc("B") });
  assert.equal((await j.status("p1")).status, "not_published");

  const first = await j.run(await j.request("p1", "publish", "r1", 0));
  assert.equal(first.projectedLive, true);
  assert.equal(await j.visit(first.siteId), 404);
  assert.equal(await j.confirm("p1"), "pending");
  assert.equal((await j.status("p1")).status, "publishing");
  await j.deploy();
  assert.equal(await j.confirm("p1"), "confirmed");
  assert.equal(await j.visit(first.siteId), doc("A"));
  assert.equal((await j.status("p1")).status, "live");

  const update = await j.run(await j.request("p1", "publish", "r2", 1));
  assert.equal(update.siteId, first.siteId, "same address");
  let s = await j.status("p1");
  assert.deepEqual([s.status, s.lastConfirmed.revisionId], ["updating", "r1"]);
  assert.equal(await j.visit(first.siteId), doc("A"), "the old version still serves");
  await j.deploy();
  await j.confirm("p1");
  s = await j.status("p1");
  assert.deepEqual([s.status, s.lastConfirmed.revisionId], ["live", "r2"]);
  assert.equal(await j.visit(first.siteId), doc("B"));

  const gone = await j.run(await j.request("p1", "unpublish", undefined, 2));
  assert.equal(gone.projectedRemoved, true);
  assert.equal(await j.confirm("p1"), "pending");
  s = await j.status("p1");
  assert.deepEqual([s.status, s.lastConfirmed.state], ["removing", "live"]);
  assert.equal(await j.visit(first.siteId), doc("B"), "still visible while removing");
  await j.deploy();
  await j.confirm("p1");
  assert.equal((await j.status("p1")).status, "unpublished");
  assert.equal(await j.visit(first.siteId), 404);

  const back = await j.run(await j.request("p1", "publish", "r1", 3));
  await j.deploy();
  await j.confirm("p1");
  assert.equal(back.siteId, first.siteId);
  assert.equal((await j.status("p1")).status, "live");
});

test("an uncertain deploy is unconfirmed for the changing site and leaves a settled site alone", async (t) => {
  const hooks = {};
  const j = joined(t, hooks);
  j.project("p1", { r1: doc("A"), r2: doc("B") });
  j.project("p2", { r1: doc("C") });
  await j.run(await j.request("p1", "publish", "r1", 0));
  await j.run(await j.request("p2", "publish", "r1", 0));
  await j.deploy();
  await j.confirm("p1");
  await j.confirm("p2");
  for (const applied of [true, false]) {
    const epoch = (await j.status("p1")).epoch;
    const revision = applied ? "r2" : "r1";
    const before = (await j.status("p1")).lastConfirmed.revisionId;
    await j.run(await j.request("p1", "publish", revision, epoch));
    hooks.put = async (apply) => {
      if (applied) apply();
      throw Error("lost response");
    };
    assert.equal((await j.deploy()).state, "unknown");
    assert.equal(await j.confirm("p1"), "unknown");
    const s = await j.status("p1");
    assert.deepEqual([s.status, s.lastConfirmed.revisionId], ["unconfirmed", before]);
    assert.equal((await j.status("p2")).status, "live");
    delete hooks.put;
    await j.deploy();
    assert.equal(await j.confirm("p1"), "confirmed");
    assert.deepEqual(
      [(await j.status("p1")).status, (await j.status("p1")).lastConfirmed.revisionId],
      ["live", revision],
    );
  }
});

test("a full saved page that grows past 160,000 when built is published, deployed and served", async (t) => {
  const j = joined(t);
  const build = createPageBuilder({ planOf: async () => "free", badge: publishable });
  // Three bytes a character: the largest page a customer can save.
  const shell = doc("");
  const saved = doc("字".repeat(160000 - shell.length));
  assert.ok(validPrivateDocument({ documentContractVersion: 1, html: saved }));
  j.project("p1", { full: saved });
  const op = await j.run(await j.request("p1", "publish", "full", 0, build), build);
  assert.equal(op.projectedLive, true);
  assert.equal((await j.deploy()).state, "deployed");
  assert.equal(await j.confirm("p1"), "confirmed");
  assert.equal((await j.status("p1")).status, "live");
  const page = await j.visit(op.siteId);
  assert.ok(page.length > 160000);
  assert.ok(page.includes(BADGE_HTML));
});

test("a full launch of the largest pages still deploys, updates and removes", async (t) => {
  const j = joined(t);
  const build = createPageBuilder({ planOf: async () => "free", badge: publishable });
  const full = (name) => doc(name.padEnd(160000 - doc("").length, "字"));
  const settle = async () => {
    // A run may stop to stay inside its query budget; the next one continues.
    for (let n = 0; n < 6; n++) {
      const { state } = await j.deploy();
      if (state === "deployed") return;
    }
    assert.fail("the deploy never finished");
  };
  const ids = Array.from({ length: LAUNCH_LIMITS.totalSites }, (_, n) => "p" + n);
  const ops = [];
  for (const id of ids) {
    // One live website per account, as at launch.
    j.project(id, { r1: full(id + " one"), r2: full(id + " two") }, "owner-" + id);
    ops.push(await j.run(await j.request(id, "publish", "r1", 0, build, "owner-" + id), build));
  }
  await settle();
  for (const [n, id] of ids.entries()) {
    assert.ok((await j.visit(ops[n].siteId)).includes(id + " one"));
    assert.equal(await j.confirm(id), "confirmed");
  }
  await j.run(await j.request("p0", "publish", "r2", 1, build, "owner-p0"), build);
  await j.run(await j.request("p1", "unpublish", undefined, 1, build, "owner-p1"), build);
  await settle();
  assert.ok((await j.visit(ops[0].siteId)).includes("p0 two"));
  assert.equal(await j.visit(ops[1].siteId), 404);
  assert.ok((await j.visit(ops[2].siteId)).includes("p2 one"));
  assert.equal(await j.confirm("p0"), "confirmed");
  assert.equal(await j.confirm("p1"), "confirmed");
});

test("the largest pages every launch site can hold fit in one upload bucket", () => {
  assert.ok(LAUNCH_LIMITS.totalSites * MAX_PUBLIC_BYTES < MAX_BUCKET_BYTES);
});

test("an unpublishable page is refused before anything is recorded", async (t) => {
  const j = joined(t);
  j.project("p1", { bad: "<html><body>no doctype</body></html>", ok: doc("fine") });
  const reviewedDigest = await artifactDigest("<html><body>no doctype</body></html>");
  const good = await j.request("p1", "publish", "ok", 0);
  await assert.rejects(j.run({ ...good, revisionId: "bad", reviewedDigest }), {
    code: "invalid_document",
  });
  // A page that differs from the reviewed one is refused the same way.
  await assert.rejects(
    j.run(good, (html) => html.replace("fine", "changed")),
    { code: "review_changed" },
  );
  for (const table of ["publications", "publication_ops", "publication_artifacts"])
    assert.equal(count(j.owner, table), 0, table);
  // The same operation ID is still usable once the page is right.
  assert.equal((await j.run(good)).projectedLive, true);
});

test("a retry publishes the stored reviewed page, never a rebuild", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A"), r2: doc("B") });
  const badge = (html) => html.replace("</body>", "<p>Made with Liveward</p></body>");
  const req = await j.request("p1", "publish", "r1", 0, badge);
  // The projection is down after the operation is accepted.
  const down = { ...j.projection, batch: async () => Promise.reject(Error("down")) };
  await assert.rejects(runChange(j.db, down, req, { build: badge, limits }), /down/);
  assert.equal(count(j.owner, "publication_artifacts"), 1);
  // The plan changed meanwhile: a rebuild would drop the line, and is not used.
  const out = await j.run(req, () => assert.fail("a replay must not rebuild"));
  assert.equal(out.epoch, 1);
  await j.deploy();
  assert.equal(await j.visit(out.siteId), badge(doc("A")));
  // Reusing the operation ID for another page is a conflict.
  await assert.rejects(j.run({ ...req, reviewedDigest: await artifactDigest(doc("A")) }), {
    code: "idempotency_conflict",
  });
  // A newer change drops the old stored page; replaying the old operation is superseded.
  await j.run(await j.request("p1", "unpublish", undefined, 1));
  assert.equal(count(j.owner, "publication_artifacts"), 0);
  const old = await j.run(req);
  assert.deepEqual([old.projectedLive, old.servingEpoch], [false, 2]);
  // A tampered stored page is never published.
  const next = await j.request("p1", "publish", "r2", 2);
  await assert.rejects(runChange(j.db, down, next, { limits }), /down/);
  j.owner.prepare("UPDATE publication_artifacts SET html = ?").run(doc("tampered"));
  await assert.rejects(j.run(next), { code: "integrity" });
});

test("takedown and transfer settle from the public address too", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A") });
  j.project("p2", { r1: doc("B") });
  const a = await j.run(await j.request("p1", "publish", "r1", 0));
  await j.run(await j.request("p2", "publish", "r1", 0));
  await j.deploy();
  await j.confirm("p1");
  await j.confirm("p2");
  const founder = { role: "founder" };
  await takedown(j.db, j.projection, founder, "p1");
  let s = await j.status("p1");
  assert.deepEqual([s.status, s.settled], ["taken_down", false], "removal not confirmed yet");
  await transferOwnership(j.db, j.projection, founder, "p2", "carol", "transfer-key-000001");
  await assert.rejects(j.status("p2"), { code: "not_found" });
  await j.deploy();
  await j.confirm("p1");
  await j.confirm("p2");
  s = await j.status("p1");
  assert.deepEqual([s.status, s.settled], ["taken_down", true]);
  assert.equal(await j.visit(a.siteId), 404);
  assert.equal((await j.status("p2", "carol")).status, "live");
  // Another account gets the same answer as for a missing project.
  await assert.rejects(j.status("p1", "mallory"), { code: "not_found" });
  await assert.rejects(j.status("nope"), { code: "not_found" });
});

test("a publish withdrawn before it was ever deployed is confirmed removed", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A") });
  await j.deploy();
  await j.run(await j.request("p1", "publish", "r1", 0));
  await j.run(await j.request("p1", "unpublish", undefined, 1));
  assert.equal(await j.confirm("p1"), "confirmed");
  assert.equal((await j.status("p1")).status, "unpublished");
  assert.equal((await auditServing({ store: j.w.db, origin: ORIGIN, fetch: j.c.fetch })).ok, true);
});

test("removal is never stranded by an unknown publish or update, and a late original can't restore the site", async (t) => {
  for (const kind of ["first publish", "update"])
    for (const landed of [true, false])
      for (const by of ["owner", "founder"]) {
        const label = [kind, landed ? "landed" : "lost", by].join(", ");
        const hooks = {};
        const j = joined(t, hooks);
        j.project("p1", { r1: doc("A"), r2: doc("B") });
        let epoch = 0;
        if (kind === "update") {
          await j.run(await j.request("p1", "publish", "r1", epoch++));
          await j.deploy();
          await j.confirm("p1");
        }
        const original = await j.request("p1", "publish", "r2", epoch++);
        const { siteId } = await j.run(original);
        hooks.put = async (apply) => {
          if (landed) apply();
          throw Error("lost response");
        };
        await j.deploy();
        assert.equal((await j.status("p1")).status, "unconfirmed", label);
        delete hooks.put;
        if (by === "owner") await j.run(await j.request("p1", "unpublish", undefined, epoch));
        else await takedown(j.db, j.projection, { role: "founder" }, "p1");
        assert.equal((await j.status("p1")).settled, false, label + ": not claimed yet");
        await j.run(original); // a late retry of the original operation
        await j.deploy();
        assert.equal(await j.confirm("p1"), "confirmed", label);
        assert.equal(await j.visit(siteId), 404, label);
        const s = await j.status("p1");
        assert.deepEqual(
          [s.status, s.settled],
          [by === "owner" ? "unpublished" : "taken_down", true],
          label,
        );
      }
});

test("a slot is released only once removal is confirmed at the public address", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A") });
  j.project("p2", { r1: doc("B") });
  const one = { limits: { accountSites: 1, totalSites: 20 } };
  const second = await j.request("p2", "publish", "r1", 0);
  const publishSecond = () => runChange(j.db, j.projection, second, one);
  await j.run(await j.request("p1", "publish", "r1", 0));
  await j.deploy();
  await j.confirm("p1");
  await assert.rejects(publishSecond(), { code: "site_limit" });
  await j.run(await j.request("p1", "unpublish", undefined, 1));
  await j.confirm("p1");
  await assert.rejects(publishSecond(), { code: "site_limit" }, "still visible");
  await j.deploy();
  await j.confirm("p1");
  assert.equal((await publishSecond()).projectedLive, true);
  // Republishing the first site now needs a slot again; its address is kept.
  const again = await j.request("p1", "publish", "r1", 2);
  await assert.rejects(runChange(j.db, j.projection, again, one), { code: "site_limit" });
  assert.equal((await j.run(again)).siteId, "site-p1");
});

const founder = { role: "founder" };
const system = { role: "system" };
const down = {
  batch: async () => {
    throw Error("projection unavailable");
  },
  first: async () => {
    throw Error("projection unavailable");
  },
};

test("the server finishes a publish, update and unpublish whose request died, with no customer action", async (t) => {
  const j = joined(t);
  j.project("p1", { r1: doc("A"), r2: doc("B") });
  const job = async () => {
    assert.deepEqual((await finishRecorded(j.db, j.projection)).failed, []);
    await j.deploy();
    return confirmRecorded(j.db, j.check);
  };
  // Accepted, then the request dies before the projection.
  await requestChange(j.db, await j.request("p1", "publish", "r1", 0), { limits });
  assert.equal((await j.status("p1")).status, "publishing");
  assert.deepEqual(await job(), { confirmed: 1, pending: 0, unknown: 0 });
  assert.equal((await j.status("p1")).status, "live");
  assert.equal(await j.visit("site-p1"), doc("A"));
  // Two accepted changes: only the newest is ever applied.
  await requestChange(j.db, await j.request("p1", "publish", "r2", 1), { limits });
  await requestChange(j.db, await j.request("p1", "unpublish", undefined, 2));
  assert.deepEqual(await finishRecorded(j.db, down), { finished: 0, failed: ["unavailable"] });
  assert.deepEqual(await job(), { confirmed: 1, pending: 0, unknown: 0 });
  assert.equal((await j.status("p1")).status, "unpublished");
  assert.equal(await j.visit("site-p1"), 404);
  assert.deepEqual(
    j.owner
      .prepare("SELECT status FROM publication_ops ORDER BY epoch")
      .all()
      .map((o) => o.status),
    ["applied", "superseded", "applied"],
  );
  // Nothing left: the job is a no-op and creates no operation.
  assert.deepEqual(await finishRecorded(j.db, j.projection), { finished: 0, failed: [] });
  assert.deepEqual(await confirmRecorded(j.db, j.check), { confirmed: 0, pending: 0, unknown: 0 });
  assert.equal(count(j.owner, "publication_ops"), 3);
});

test("the server finishes a takedown and a transfer that died between the stores", async (t) => {
  const j = joined(t);
  for (const id of ["p1", "p2"]) {
    j.project(id, { r1: doc(id) });
    await j.run(await j.request(id, "publish", "r1", 0));
  }
  await j.deploy();
  await assert.rejects(takedown(j.db, down, founder, "p1"));
  await assert.rejects(transferOwnership(j.db, down, founder, "p2", "bob", "transfer-key-000001"));
  // A takedown that hasn't landed can't be frozen by a transfer.
  await assert.rejects(
    transferOwnership(j.db, j.projection, founder, "p1", "bob", "transfer-key-000002"),
    { code: "not_transferable" },
  );
  assert.deepEqual(await finishRecorded(j.db, j.projection), { finished: 2, failed: [] });
  await j.deploy();
  await confirmRecorded(j.db, j.check);
  assert.equal(await j.visit("site-p1"), 404);
  assert.equal((await j.status("p1")).status, "taken_down");
  assert.equal(await j.visit("site-p2"), doc("p2"));
  assert.equal((await j.status("p2", "bob")).status, "live");
});

test("a change that keeps failing doesn't hold up other sites", async (t) => {
  const j = joined(t);
  let clock = 0;
  const now = () => ++clock;
  for (const id of ["p1", "p2"]) {
    j.project(id, { r1: doc(id) });
    await requestChange(j.db, await j.request(id, "publish", "r1", 0), { limits });
  }
  j.owner.exec("UPDATE publication_artifacts SET html = 'tampered' WHERE project_id = 'p1'");
  const one = { limit: 1, now };
  assert.deepEqual(await finishRecorded(j.db, j.projection, one), {
    finished: 0,
    failed: ["integrity"],
  });
  assert.deepEqual(await finishRecorded(j.db, j.projection, one), { finished: 1, failed: [] });
  await j.deploy();
  assert.equal(await j.visit("site-p2"), doc("p2"));
  assert.equal(await j.visit("site-p1"), 404);
});

test("closing an account removes its sites first; its data is erasable only after that is confirmed", async (t) => {
  const j = joined(t);
  for (const id of ["p1", "p2", "p3", "p4", "p5"]) j.project(id, { r1: doc(id), r2: doc("new") });
  j.project("b1", { r1: doc("bob") }, "bob");
  for (const id of ["p1", "p2", "p3"]) await j.run(await j.request(id, "publish", "r1", 0));
  const bobs = await j.request("b1", "publish", "r1", 0, undefined, "bob");
  await j.run(bobs);
  await j.run(await j.request("p2", "unpublish", undefined, 1));
  await j.deploy();
  await confirmRecorded(j.db, j.check);
  // In flight when the account closes: an accepted update and a first publish.
  const update = await j.request("p1", "publish", "r2", 1);
  await requestChange(j.db, update, { limits });
  const first = await j.request("p4", "publish", "r1", 0);
  await requestChange(j.db, first, { limits });
  const late = await j.request("p5", "publish", "r1", 0);

  for (const actor of [undefined, founder, { role: "owner" }])
    await assert.rejects(closeAccountSites(j.db, j.projection, actor, "alice"), {
      code: "forbidden",
    });
  assert.equal(await accountSitesRemoved(j.db, "alice"), false, "still open");
  // The projection is down: recorded, not ready, and nothing new is accepted.
  const start = await closeAccountSites(j.db, down, system, "alice");
  assert.deepEqual([start.ready, start.failed.length], [false, 3]);
  for (const request of [update, first, late, await j.request("p3", "unpublish", undefined, 1)])
    await assert.rejects(j.run(request), { code: "account_closed" });
  await assert.rejects(
    transferOwnership(j.db, j.projection, founder, "p1", "bob", "transfer-key-000003"),
    { code: "not_transferable" },
  );
  await assert.rejects(
    transferOwnership(j.db, j.projection, founder, "b1", "alice", "transfer-key-000004"),
    { code: "not_transferable" },
  );

  assert.deepEqual(await finishRecorded(j.db, j.projection), { finished: 3, failed: [] });
  assert.equal(await j.visit("site-p1"), doc("p1"), "still public until the deploy");
  assert.equal((await closeAccountSites(j.db, j.projection, system, "alice")).ready, false);
  assert.equal(await forgetAccount(j.db, "alice"), false);
  await j.deploy();
  await confirmRecorded(j.db, j.check);
  assert.deepEqual(await closeAccountSites(j.db, j.projection, system, "alice"), {
    ready: true,
    failed: [],
  });
  for (const id of ["p1", "p2", "p3", "p4"]) assert.equal(await j.visit("site-" + id), 404);
  assert.equal(await j.visit("site-b1"), doc("bob"), "other accounts are untouched");
  const p2 = j.owner.prepare("SELECT epoch FROM publications WHERE project_id = 'p2'").get();
  assert.equal(p2.epoch, 2, "an already removed site is left alone");

  // Erasure: projects go first, then the publication records lose the owner.
  assert.equal(await forgetAccount(j.db, "alice"), false, "projects remain");
  j.owner.exec("DELETE FROM projects WHERE owner = 'alice'");
  assert.equal(await forgetAccount(j.db, "alice"), true);
  assert.equal(await forgetAccount(j.db, "alice"), true, "repeatable");
  for (const table of [
    "publications",
    "publication_ops",
    "publication_artifacts",
    "ownership_transfers",
    "publication_closures",
  ])
    assert.doesNotMatch(JSON.stringify(j.owner.prepare("SELECT * FROM " + table).all()), /alice/);
  const steal = { ...(await j.request("b1", "publish", "r1", 0, undefined, "bob")) };
  j.project("b2", { r1: doc("bob") }, "bob");
  await assert.rejects(j.run({ ...steal, projectId: "b2", address: "site-p1" }), {
    code: "address_taken",
  });
});

test("an idle schedule reads an index, not every site ever published", async (t) => {
  const j = joined(t);
  const plans = [];
  const db = {
    ...j.db,
    batch(statements) {
      for (const { sql, params } of statements)
        plans.push(...j.owner.prepare("EXPLAIN QUERY PLAN " + sql).all(...params));
      return j.db.batch(statements);
    },
  };
  await finishRecorded(db, j.projection);
  await confirmRecorded(db, j.check);
  assert.deepEqual(
    plans.map((p) => /USING (?:COVERING )?INDEX (\w+)/.exec(p.detail)?.[1]),
    ["publications_unfinished", "publications_unserved"],
  );
});
