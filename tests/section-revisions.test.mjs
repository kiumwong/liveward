// Section revisions on local Workerd/D1 (Miniflare), on #114's account and
// project authority. Synthetic accounts and sessions only.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import {
  contractRevisionId,
  createRevisionStore,
  MAX_REVISIONS,
  storageRevisionId,
} from "../src/workspace/revisions.mjs";
import { previewEdit } from "../src/section.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import {
  checkWorkspaceAccounting,
  checkWorkspacePointers,
} from "../src/workspace/accounting-reconcile.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import {
  captureRevisionEvidence,
  verifyRevisionEvidence,
} from "../src/workspace/restore-evidence.mjs";

const now = 1_800_000_000_000;
const uid = () => crypto.randomUUID();
const ctx = (c) => ({ sessionDigest: c.repeat(43), now });
const rev = (title = "Cafe") => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    { id: "hero", kind: "hero", fields: { title, ctaLabel: "Visit", ctaTarget: "contact" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});

async function localD1(t) {
  const root = await mkdtemp(join(tmpdir(), "liveward-revisions-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "revisions-test",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "revisions-test" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  await db.batch(
    [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema].map((sql) =>
      db.prepare(sql),
    ),
  );
  for (const [id, active] of [
    ["account-A", 1],
    ["account-B", 1],
    ["disabled", 0],
  ])
    await db
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,?)")
      .bind(id, id, active)
      .run();
  const seed = (context, owner, expires = now + 1000, revoked = 0) =>
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
      .bind(context.sessionDigest, owner, expires, revoked)
      .run();
  await seed(ctx("a"), "account-A");
  await seed(ctx("b"), "account-B");
  await seed(ctx("d"), "disabled");
  await seed(ctx("e"), "account-A", now);
  await seed(ctx("r"), "account-A", now + 1000, 1);
  const workspace = createD1WorkspaceStore(db);
  const created = await workspace.create({
    ...ctx("a"),
    operationId: uid(),
    title: "Cafe",
    brief: "A cafe",
  });
  assert.equal(created.status, "ok");
  return { db, projectId: created.project.id };
}

test("section revisions on local D1", async (t) => {
  const { db, projectId } = await localD1(t);
  const a = ctx("a");
  const store = createRevisionStore(db);
  const other = createRevisionStore(db);
  const apply = (base, version, title, extra = {}) =>
    store.apply({
      ...a,
      projectId,
      operationId: uid(),
      baseRevisionId: base,
      draftVersion: version,
      revision: rev(title),
      ...extra,
    });
  let first;
  let second;

  await t.test("apply advances the one draft pointer; undo goes back", async () => {
    assert.deepEqual(await store.current({ ...a, projectId }), {
      status: "ok",
      revisionId: null,
      draftVersion: 0,
      revision: null,
    });
    first = await apply(null, 0, "Cafe");
    assert.equal(first.status, "ok");
    assert.equal(first.draftVersion, 1);
    const current = await store.current({ ...a, projectId });
    assert.equal(current.revisionId, first.revisionId);
    // Storage and API use bare UUIDs; the section contract gets "rev-".
    assert.equal(current.revision.id, contractRevisionId(first.revisionId));
    assert.equal(storageRevisionId(current.revision.id), first.revisionId);
    const edited = previewEdit(
      current.revision,
      { revisionId: current.revision.id, sectionId: "hero" },
      {
        revisionId: current.revision.id,
        sectionId: "hero",
        changes: { title: "Cafe & bakery" },
      },
    );
    second = await store.apply({
      ...a,
      projectId,
      operationId: uid(),
      baseRevisionId: first.revisionId,
      draftVersion: 1,
      revision: edited,
    });
    assert.deepEqual(second, { status: "ok", revisionId: second.revisionId, draftVersion: 2 });
    const undone = await store.undo({
      ...a,
      projectId,
      operationId: uid(),
      revisionId: second.revisionId,
      draftVersion: 2,
    });
    assert.deepEqual(undone, { status: "ok", revisionId: first.revisionId, draftVersion: 3 });
    // Nothing before the first revision: an explicit outcome, not a conflict (#69).
    assert.equal(
      (
        await store.undo({
          ...a,
          projectId,
          operationId: uid(),
          revisionId: first.revisionId,
          draftVersion: 3,
        })
      ).status,
      "nothing_to_undo",
    );
    // The brief's input_version is separate and unchanged.
    const brief = await createD1WorkspaceStore(db).read({ ...a, projectId });
    assert.equal(brief.project.inputVersion, 1);
  });

  await t.test(
    "an old tab can't apply after Apply then Undo returns to its revision ID",
    async () => {
      // The pointer is back at `first`, as the old tab last saw it, but the
      // version moved from 1 to 3: the ID-only check would have passed.
      assert.equal((await store.current({ ...a, projectId })).revisionId, first.revisionId);
      assert.deepEqual(await apply(first.revisionId, 1, "Old tab"), { status: "conflict" });
      const undoStale = await store.undo({
        ...a,
        projectId,
        operationId: uid(),
        revisionId: second.revisionId,
        draftVersion: 2,
      });
      assert.deepEqual(undoStale, { status: "conflict" });
      const fresh = await apply(first.revisionId, 3, "Fresh tab");
      assert.equal(fresh.status, "ok");
      assert.equal(fresh.draftVersion, 4);
      second = fresh;
    },
  );

  await t.test("two writers at the same version have one winner", async () => {
    const [x, y] = await Promise.all([
      apply(second.revisionId, 4, "Tab X"),
      other.apply({
        ...a,
        projectId,
        operationId: uid(),
        baseRevisionId: second.revisionId,
        draftVersion: 4,
        revision: rev("Tab Y"),
      }),
    ]);
    const statuses = [x.status, y.status].sort();
    assert.deepEqual(statuses, ["conflict", "ok"]);
    second = x.status === "ok" ? x : y;
    assert.equal(second.draftVersion, 5);
  });

  await t.test("replay returns the operation's own outcome, even after newer edits", async () => {
    const operationId = uid();
    const input = {
      ...a,
      projectId,
      operationId,
      baseRevisionId: second.revisionId,
      draftVersion: 5,
      revision: rev("Replayed"),
    };
    const done = await store.apply(input);
    assert.equal(done.status, "ok");
    const newer = await apply(done.revisionId, done.draftVersion, "Newer");
    assert.equal(newer.status, "ok");
    // Same request, same operation: the stored outcome, not the pointer now.
    assert.deepEqual(await other.apply(input), done);
    // Reusing the operation ID for a different request is a conflict.
    assert.deepEqual(await store.apply({ ...input, revision: rev("Different") }), {
      status: "conflict",
    });
    // Undo replays the same way.
    const undoInput = {
      ...a,
      projectId,
      operationId: uid(),
      revisionId: newer.revisionId,
      draftVersion: newer.draftVersion,
    };
    const undone = await store.undo(undoInput);
    assert.deepEqual(undone, {
      status: "ok",
      revisionId: done.revisionId,
      draftVersion: newer.draftVersion + 1,
    });
    const later = await apply(done.revisionId, undone.draftVersion, "Later");
    assert.equal(later.status, "ok");
    assert.deepEqual(await store.undo(undoInput), undone);
    second = later;
  });

  await t.test("a lost acknowledgement is unconfirmed, then settles by replay", async () => {
    // The batch commits, then the response is lost.
    const lossy = createRevisionStore({
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        await db.batch(statements);
        throw Error("connection reset");
      },
    });
    const input = {
      ...a,
      projectId,
      operationId: uid(),
      baseRevisionId: second.revisionId,
      draftVersion: second.draftVersion,
      revision: rev("Lost ack"),
    };
    assert.deepEqual(await lossy.apply(input), { status: "outcome_unconfirmed" });
    const settled = await store.apply(input);
    assert.equal(settled.status, "ok");
    assert.equal(settled.draftVersion, second.draftVersion + 1);
    const current = await store.current({ ...a, projectId });
    assert.equal(current.revisionId, settled.revisionId);
    assert.equal(current.revision.sections[0].fields.title, "Lost ack");
    // A malformed batch result is unconfirmed too, never "conflict".
    const odd = createRevisionStore({
      prepare: (sql) => db.prepare(sql),
      batch: async () => [{ success: true }],
    });
    assert.deepEqual(await odd.apply({ ...input, operationId: uid() }), {
      status: "outcome_unconfirmed",
    });
    second = settled;
  });

  await t.test("authority is rechecked in every statement", async () => {
    const before = await store.current({ ...a, projectId });
    // Another account sees the same answer as for a project that doesn't exist.
    const b = ctx("b");
    const theirs = await store.apply({
      ...b,
      projectId,
      operationId: uid(),
      baseRevisionId: before.revisionId,
      draftVersion: before.draftVersion,
      revision: rev("B"),
    });
    assert.deepEqual(theirs, { status: "not_found" });
    assert.deepEqual(await store.current({ ...b, projectId }), { status: "not_found" });
    for (const c of ["d", "e", "r", "z"]) {
      assert.deepEqual(
        await store.apply({
          ...ctx(c),
          projectId,
          operationId: uid(),
          baseRevisionId: before.revisionId,
          draftVersion: before.draftVersion,
          revision: rev("X"),
        }),
        { status: "session_ended" },
        c,
      );
      assert.deepEqual(await store.current({ ...ctx(c), projectId }), { status: "session_ended" });
    }
    // An outcome lookup after the session ends doesn't reveal the outcome.
    const operationId = uid();
    const input = {
      ...a,
      projectId,
      operationId,
      baseRevisionId: before.revisionId,
      draftVersion: before.draftVersion,
      revision: rev("Then revoked"),
    };
    assert.equal((await store.apply(input)).status, "ok");
    await db
      .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
      .bind(a.sessionDigest)
      .run();
    assert.deepEqual(await store.apply(input), { status: "session_ended" });
    await db
      .prepare("UPDATE auth_account_sessions SET revoked=0 WHERE digest=?")
      .bind(a.sessionDigest)
      .run();
    // The first Apply on a new project needs the session too.
    const workspace = createD1WorkspaceStore(db);
    const fresh = await workspace.create({ ...a, operationId: uid(), title: "New", brief: "x" });
    assert.deepEqual(
      await store.apply({
        ...ctx("e"),
        projectId: fresh.project.id,
        operationId: uid(),
        baseRevisionId: null,
        draftVersion: 0,
        revision: rev(),
      }),
      { status: "session_ended" },
    );
  });

  await t.test("inputs are validated and history is immutable but deletable", async () => {
    const cur = await store.current({ ...a, projectId });
    for (const change of [
      { baseRevisionId: contractRevisionId(cur.revisionId) },
      { baseRevisionId: null },
      { draftVersion: -1 },
      { draftVersion: 1.5 },
      { operationId: "op-1" },
      { revision: { ...rev(), sections: [] } },
    ])
      assert.deepEqual(
        await store.apply({
          ...a,
          projectId,
          operationId: uid(),
          baseRevisionId: cur.revisionId,
          draftVersion: cur.draftVersion,
          revision: rev(),
          ...change,
        }),
        { status: "invalid" },
        JSON.stringify(Object.keys(change)),
      );
    await assert.rejects(
      db.prepare("UPDATE workspace_revisions SET content='{}'").run(),
      /immutable/,
    );
    // No pending content is kept on the operation rows once committed.
    const pending = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM workspace_draft_operations WHERE pending_content IS NOT NULL",
      )
      .first();
    assert.equal(pending.n, 0);
    // Deleting the project removes its history and operations (cascade).
    await db.prepare("PRAGMA foreign_keys=ON").run();
    await db.prepare("DELETE FROM workspace_operations WHERE project_id=?").bind(projectId).run();
    await db.prepare("DELETE FROM workspace_projects WHERE id=?").bind(projectId).run();
    const left = await db
      .prepare(
        "SELECT (SELECT COUNT(*) FROM workspace_revisions WHERE project_id=?1) + (SELECT COUNT(*) FROM workspace_draft_operations WHERE project_id=?1) AS n",
      )
      .bind(projectId)
      .first();
    assert.equal(left.n, 0);
  });
});

test("history is bounded per project", async (t) => {
  const { db, projectId } = await localD1(t);
  const a = ctx("a");
  const store = createRevisionStore(db);
  // Fill to the bound directly, then the next Apply reports capacity.
  await db.batch(
    Array.from({ length: MAX_REVISIONS }, (_, i) =>
      db
        .prepare("INSERT INTO workspace_revisions VALUES (?1, ?2, 'account-A', NULL, ?3, '{}', ?4)")
        .bind(uid(), projectId, "0".repeat(64), i),
    ),
  );
  assert.deepEqual(
    await store.apply({
      ...a,
      projectId,
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      revision: rev(),
    }),
    { status: "capacity" },
  );
});

test("document budgets are atomic across projects and accounts and preserve replay", async (t) => {
  const { db, projectId } = await localD1(t);
  const workspace = createD1WorkspaceStore(db);
  const makeProject = async (c) => {
    const result = await workspace.create({
      ...ctx(c),
      operationId: uid(),
      title: "Other site",
      brief: "x",
    });
    assert.equal(result.status, "ok");
    return result.project.id;
  };
  const otherProject = await makeProject("a");
  const otherOwner = await makeProject("b");
  const document = { documentContractVersion: 1, html: "<html><body>界🍵</body></html>" };
  const bytes = new TextEncoder().encode(JSON.stringify(document)).byteLength;
  const input = (c, id, base = null, version = 0) => ({
    ...ctx(c),
    projectId: id,
    operationId: uid(),
    baseRevisionId: base,
    draftVersion: version,
    revision: { id: "draft", ...document },
  });
  const limits = {
    projectBytes: bytes * 2,
    accountBytes: bytes * 2,
    databaseBytes: bytes * 2,
    documentsPerProject: 2,
  };
  const store = createRevisionStore(db, { limits });
  const first = input("a", projectId);
  const receipt = await store.apply(first);
  assert.equal(receipt.status, "ok");
  const second = input("a", otherProject);
  const third = input("b", otherOwner);
  const competing = await Promise.all([
    createRevisionStore(db, { limits }).apply(second),
    createRevisionStore(db, { limits }).apply(third),
  ]);
  assert.deepEqual(competing.map((x) => x.status).sort(), ["capacity", "ok"]);
  assert.deepEqual(await store.apply(first), receipt);
  const global = await db
    .prepare("SELECT content_bytes,documents FROM workspace_revision_usage WHERE scope='database'")
    .first();
  assert.equal(global.content_bytes, bytes * 2);
  assert.equal(global.documents, 2);
  assert.deepEqual(
    await store.apply(input("a", projectId, receipt.revisionId, receipt.draftVersion)),
    { status: "capacity" },
  );
  const current = await store.current({ ...ctx("a"), projectId });
  assert.equal(current.revisionId, receipt.revisionId);
  assert.equal(current.revision.html, document.html);

  // A failed transaction cannot release counters or delete the current draft.
  await assert.rejects(
    db.batch([
      db.prepare("DELETE FROM workspace_projects WHERE id=?").bind(projectId),
      db.prepare("INSERT INTO workspace_revision_usage VALUES ('bad','bad',-1,0)"),
    ]),
  );
  assert.equal((await store.current({ ...ctx("a"), projectId })).revisionId, receipt.revisionId);
  assert.deepEqual(
    await db
      .prepare(
        "SELECT content_bytes,documents FROM workspace_revision_usage WHERE scope='database'",
      )
      .first(),
    global,
  );

  // Committed owner-scoped project deletion releases logical usage, not
  // necessarily physical D1 pages. The winning other project is unchanged.
  await db.prepare("DELETE FROM workspace_projects WHERE id=?").bind(projectId).run();
  const after = await db
    .prepare("SELECT content_bytes,documents FROM workspace_revision_usage WHERE scope='database'")
    .first();
  assert.equal(after.content_bytes, bytes);
  assert.equal(after.documents, 1);
  const missing = await db
    .prepare("SELECT scope_id FROM workspace_revision_usage WHERE scope='project' AND scope_id=?")
    .bind(projectId)
    .first();
  assert.equal(missing, null);
  const winner = competing[0].status === "ok" ? second : third;
  assert.equal((await store.current(winner)).revision.html, document.html);
});

test("each project, account and document-count cap independently denies writes", async (t) => {
  const { db, projectId } = await localD1(t);
  const document = { documentContractVersion: 1, html: "<html><body>one</body></html>" };
  const bytes = new TextEncoder().encode(JSON.stringify(document)).byteLength;
  const first = {
    ...ctx("a"),
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: { id: "draft", ...document },
  };
  const generous = {
    projectBytes: bytes * 10,
    accountBytes: bytes * 10,
    databaseBytes: bytes * 10,
    documentsPerProject: 8,
  };
  const receipt = await createRevisionStore(db, { limits: generous }).apply(first);
  assert.equal(receipt.status, "ok");
  for (const limits of [
    { ...generous, projectBytes: bytes },
    { ...generous, accountBytes: bytes },
    { ...generous, documentsPerProject: 1 },
  ]) {
    const store = createRevisionStore(db, { limits });
    assert.deepEqual(
      await store.apply({
        ...first,
        operationId: uid(),
        baseRevisionId: receipt.revisionId,
        draftVersion: 1,
      }),
      { status: "capacity" },
    );
    assert.deepEqual(await store.apply(first), receipt);
  }
  assert.equal((await createRevisionStore(db).current(first)).revisionId, receipt.revisionId);
});

test("restored accounting refuses missing, extra and wrong usage without changing drafts", async (t) => {
  const { db, projectId } = await localD1(t);
  const store = createRevisionStore(db);
  const input = {
    ...ctx("a"),
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: {
      id: "draft",
      documentContractVersion: 1,
      html: "<html><body>Restore fixture 🍵</body></html>",
    },
  };
  const receipt = await store.apply(input);
  assert.equal(receipt.status, "ok");
  const check = () => checkWorkspaceAccounting(db, { mode: "test" });
  assert.deepEqual(await checkWorkspaceAccounting(db), { status: "disabled" });
  assert.deepEqual(await check(), { status: "consistent" });
  await db
    .prepare(
      "UPDATE workspace_revision_usage SET content_bytes=content_bytes+1 WHERE scope='database'",
    )
    .run();
  assert.deepEqual(await check(), { status: "frozen" });
  await db
    .prepare(
      "UPDATE workspace_revision_usage SET content_bytes=content_bytes-1 WHERE scope='database'",
    )
    .run();
  await db.prepare("INSERT INTO workspace_revision_usage VALUES ('account','extra',1,0)").run();
  assert.deepEqual(await check(), { status: "frozen" });
  await db.prepare("DELETE FROM workspace_revision_usage WHERE scope_id='extra'").run();
  assert.deepEqual(await check(), { status: "consistent" });
  await db
    .prepare("DELETE FROM workspace_revision_usage WHERE scope='project' AND scope_id=?")
    .bind(projectId)
    .run();
  assert.deepEqual(await check(), { status: "frozen" });
  const current = await store.current(input);
  assert.equal(current.revisionId, receipt.revisionId);
  assert.equal(current.revision.html, input.revision.html);
  assert.deepEqual(
    await checkWorkspaceAccounting(
      {
        prepare: () => {
          throw Error("unavailable");
        },
      },
      { mode: "test" },
    ),
    { status: "unavailable" },
  );
});

test("restore pointer check rejects damage even when accounting balances", async (t) => {
  const { db, projectId } = await localD1(t);
  const store = createRevisionStore(db);
  const workspace = createD1WorkspaceStore(db);
  const input = {
    ...ctx("a"),
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: rev(),
  };
  const first = await store.apply(input);
  assert.equal(first.status, "ok");
  const second = await store.apply({
    ...input,
    operationId: uid(),
    baseRevisionId: first.revisionId,
    draftVersion: first.draftVersion,
  });
  assert.equal(second.status, "ok");
  const undo = await store.undo({
    ...ctx("a"),
    projectId,
    operationId: uid(),
    revisionId: second.revisionId,
    draftVersion: second.draftVersion,
  });
  assert.equal(undo.status, "ok");
  const foreign = await workspace.create({
    ...ctx("b"),
    operationId: uid(),
    title: "Foreign fixture",
    brief: "Synthetic",
  });
  assert.equal(foreign.status, "ok");
  const foreignRevision = await store.apply({
    ...input,
    ...ctx("b"),
    projectId: foreign.project.id,
    operationId: uid(),
  });
  assert.equal(foreignRevision.status, "ok");
  const check = () => checkWorkspacePointers(db, { mode: "test" });
  assert.deepEqual(await checkWorkspacePointers(db), { status: "disabled" });
  assert.deepEqual(await check(), { status: "consistent" });
  for (const bad of [uid(), foreignRevision.revisionId, second.revisionId]) {
    await db
      .prepare("UPDATE workspace_projects SET revision_id=? WHERE id=?")
      .bind(bad, projectId)
      .run();
    assert.deepEqual(await checkWorkspaceAccounting(db, { mode: "test" }), {
      status: "consistent",
    });
    assert.deepEqual(await check(), { status: "frozen" });
  }
  await db
    .prepare("UPDATE workspace_projects SET revision_id=? WHERE id=?")
    .bind(undo.revisionId, projectId)
    .run();
  assert.deepEqual(await check(), { status: "consistent" });
  assert.equal((await store.current(input)).revisionId, undo.revisionId);
  assert.equal(
    (await store.current({ ...ctx("b"), projectId: foreign.project.id })).revisionId,
    foreignRevision.revisionId,
  );

  // The current pointer and byte counts can still be correct even though
  // recovery of an older committed operation has been lost in a restore.
  await db
    .prepare("DELETE FROM workspace_draft_operations WHERE project_id=? AND committed_version=1")
    .bind(projectId)
    .run();
  assert.deepEqual(await checkWorkspaceAccounting(db, { mode: "test" }), {
    status: "consistent",
  });
  assert.equal((await store.current(input)).revisionId, undo.revisionId);
  assert.deepEqual(await check(), { status: "frozen" });
});

test("trusted restore evidence detects altered noncurrent bytes", async (t) => {
  const { db, projectId } = await localD1(t);
  const store = createRevisionStore(db);
  const options = { mode: "test", owner: "account-A" };
  const input = {
    ...ctx("a"),
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: rev("Alpha"),
  };
  const first = await store.apply(input);
  assert.equal(first.status, "ok");
  const second = await store.apply({
    ...input,
    operationId: uid(),
    baseRevisionId: first.revisionId,
    draftVersion: 1,
    revision: rev("Current"),
  });
  assert.equal(second.status, "ok");
  const expected = await captureRevisionEvidence(db, options);
  assert.equal(expected.status, "captured");
  assert.equal(expected.count, 2);
  assert.match(expected.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected }), {
    status: "consistent",
  });
  assert.deepEqual(await verifyRevisionEvidence(db, options), { status: "unavailable" });
  assert.deepEqual(await captureRevisionEvidence(db), { status: "disabled" });

  // Simulate a damaged isolated restoration, bypassing the immutable trigger.
  const original = await db
    .prepare("SELECT content FROM workspace_revisions WHERE id=?")
    .bind(first.revisionId)
    .first();
  const changed = original.content.replace("Alpha", "Omega");
  assert.notEqual(changed, original.content);
  assert.equal(changed.length, original.content.length);
  await db.prepare("DROP TRIGGER workspace_revisions_no_update").run();
  await db
    .prepare("UPDATE workspace_revisions SET content=? WHERE id=?")
    .bind(changed, first.revisionId)
    .run();
  assert.deepEqual(await captureRevisionEvidence(db, options), { status: "frozen" });
  // Even if the damaged backup contains matching rewritten internal hashes,
  // the independent pre-backup digest must still detect the change.
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(changed))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  await db.batch([
    db
      .prepare("UPDATE workspace_revisions SET content_hash=? WHERE id=?")
      .bind(hash, first.revisionId),
    db
      .prepare("UPDATE workspace_draft_operations SET content_hash=? WHERE revision_id=?")
      .bind(hash, first.revisionId),
  ]);
  assert.deepEqual(await checkWorkspaceAccounting(db, { mode: "test" }), {
    status: "consistent",
  });
  assert.deepEqual(await checkWorkspacePointers(db, { mode: "test" }), {
    status: "consistent",
  });
  assert.equal((await store.current(input)).revisionId, second.revisionId);
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected }), {
    status: "frozen",
  });
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, owner: "account-B", expected }), {
    status: "frozen",
  });
  // A missing historical row must also fail the external count/digest comparison.
  await db.prepare("DELETE FROM workspace_revisions WHERE id=?").bind(first.revisionId).run();
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected }), {
    status: "frozen",
  });
});

test("trusted restore evidence binds a consistent pointer and brief, not just revision bytes", async (t) => {
  const { db, projectId } = await localD1(t);
  const store = createRevisionStore(db);
  const context = { ...ctx("a"), projectId };
  const first = await store.apply({
    ...context,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: rev("First"),
  });
  const second = await store.apply({
    ...context,
    operationId: uid(),
    baseRevisionId: first.revisionId,
    draftVersion: 1,
    revision: rev("Second"),
  });
  const beforeUndo = await captureRevisionEvidence(db, { mode: "test", owner: "account-A" });
  assert.equal(beforeUndo.status, "captured");
  const undone = await store.undo({
    ...context,
    operationId: uid(),
    revisionId: second.revisionId,
    draftVersion: 2,
  });
  assert.equal(undone.status, "ok");
  const options = { mode: "test", owner: "account-A" };
  const expected = await captureRevisionEvidence(db, options);
  assert.equal(expected.count, beforeUndo.count);
  assert.notEqual(expected.digest, beforeUndo.digest);
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected }), {
    status: "consistent",
  });

  // Simulate restoring a consistent pre-Undo snapshot with the same revision
  // history. No revision payloads changed, yet the visible website is wrong.
  await db.batch([
    db
      .prepare("DELETE FROM workspace_draft_operations WHERE project_id=? AND committed_version=3")
      .bind(projectId),
    db
      .prepare("UPDATE workspace_projects SET revision_id=?,draft_version=2 WHERE id=?")
      .bind(second.revisionId, projectId),
  ]);
  assert.deepEqual(await checkWorkspaceAccounting(db, { mode: "test" }), { status: "consistent" });
  assert.deepEqual(await checkWorkspacePointers(db, { mode: "test" }), { status: "consistent" });
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected }), {
    status: "frozen",
  });
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected: beforeUndo }), {
    status: "consistent",
  });

  // A damaged brief or stale evidence format also cannot authorize reopening.
  await db
    .prepare("UPDATE workspace_projects SET brief=? WHERE id=?")
    .bind("Stale brief", projectId)
    .run();
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected: beforeUndo }), {
    status: "frozen",
  });
  assert.deepEqual(
    await verifyRevisionEvidence(db, { ...options, expected: { ...beforeUndo, version: 1 } }),
    { status: "unavailable" },
  );
});

test("default private document cap preserves eighth revision and denies ninth", async (t) => {
  const { db, projectId } = await localD1(t);
  const store = createRevisionStore(db);
  let receipt = { revisionId: null, draftVersion: 0 };
  for (let n = 1; n <= 8; n++) {
    const result = await store.apply({
      ...ctx("a"),
      projectId,
      operationId: uid(),
      baseRevisionId: receipt.revisionId,
      draftVersion: receipt.draftVersion,
      revision: {
        id: "draft",
        documentContractVersion: 1,
        html:
          "<!doctype html><html><head><title>Fixture</title></head><body>Version " +
          n +
          "</body></html>",
      },
    });
    assert.equal(result.status, "ok");
    receipt = result;
  }
  const ninth = await store.apply({
    ...ctx("a"),
    projectId,
    operationId: uid(),
    baseRevisionId: receipt.revisionId,
    draftVersion: receipt.draftVersion,
    revision: {
      id: "draft",
      documentContractVersion: 1,
      html: "<!doctype html><html><head><title>Fixture</title></head><body>Ninth</body></html>",
    },
  });
  assert.deepEqual(ninth, { status: "capacity" });
  const current = await store.current({ ...ctx("a"), projectId });
  assert.equal(current.revisionId, receipt.revisionId);
  assert.match(current.revision.html, /Version 8/);
  const global = await db
    .prepare("SELECT documents FROM workspace_revision_usage WHERE scope='database'")
    .first();
  assert.equal(global.documents, 8);
});
