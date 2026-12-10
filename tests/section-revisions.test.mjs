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
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";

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
    // Nothing before the first revision.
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
      "conflict",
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
