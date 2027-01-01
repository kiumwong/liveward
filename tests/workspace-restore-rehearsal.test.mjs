import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import {
  checkWorkspaceAccounting,
  checkWorkspacePointers,
} from "../src/workspace/accounting-reconcile.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import {
  captureRevisionEvidence,
  verifyRevisionEvidence,
} from "../src/workspace/restore-evidence.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createRollingAutosaveStore } from "../src/workspace/rolling-autosave.mjs";
import { rollingAutosaveSchema } from "./fixtures/rolling-autosave-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";

// Local logical backup only: materialize a synthetic snapshot in a second
// SQLite instance. No deployed D1, hosted backup, or operator route is used.
const schema = [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema];
const tables = [
  "auth_accounts",
  "auth_account_sessions",
  "workspace_projects",
  "workspace_operations",
  "workspace_revisions",
  "workspace_revision_usage",
  "workspace_draft_operations",
];
const testMode = { mode: "test" };
const now = 1_800_000_000_000;
const actor = (key) => ({ sessionDigest: key.repeat(43), now });
const operationId = () => crypto.randomUUID();

function transaction(sql, fn) {
  sql.exec("BEGIN");
  try {
    const result = fn();
    sql.exec("COMMIT");
    return result;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

function adapter(sql) {
  const statement = (query, values = []) => {
    const prepared = sql.prepare(query);
    const args = /\?\d/.test(query)
      ? [Object.fromEntries(values.map((value, index) => [String(index + 1), value]))]
      : values;
    const all = () => ({ success: true, results: prepared.all(...args) });
    return {
      bind: (...bound) => statement(query, bound),
      first: async () => prepared.get(...args) ?? null,
      all: async () => all(),
      read: all,
    };
  };
  return {
    prepare: statement,
    batch: async (statements) => transaction(sql, () => statements.map((entry) => entry.read())),
  };
}

function fixture(t, snapshot, extraSchema = [], extraTables = []) {
  const schemaFor = [...schema, ...extraSchema];
  const tablesFor = [...tables, ...extraTables];
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  const isTrigger = (statement) => statement.startsWith("CREATE TRIGGER");
  transaction(sql, () => {
    for (const statement of schemaFor.filter((entry) => !isTrigger(entry))) sql.exec(statement);
    if (snapshot) {
      for (const table of tablesFor) {
        for (const row of snapshot[table]) {
          const values = Object.values(row);
          const placeholders = values.map(() => "?").join(",");
          sql.prepare("INSERT INTO " + table + " VALUES (" + placeholders + ")").run(...values);
        }
      }
    }
    // Restore committed rows without replaying their insert-side effects.
    for (const statement of schemaFor.filter(isTrigger)) sql.exec(statement);
  });
  return { sql, db: adapter(sql) };
}

function eraseSyntheticOwner(sql, owner) {
  // Candidate-scope rehearsal, not production account erasure. Project
  // deletion uses actual FK cascades/counter triggers, in the same transaction.
  transaction(sql, () => {
    sql.prepare("DELETE FROM workspace_projects WHERE owner=?").run(owner);
    sql.prepare("DELETE FROM auth_account_sessions WHERE account_id=?").run(owner);
    sql.prepare("DELETE FROM auth_accounts WHERE id=?").run(owner);
  });
}

function erasedOwnerAbsent(sql, owner) {
  const scoped = [
    ["auth_accounts", "id"],
    ["auth_account_sessions", "account_id"],
    ["workspace_projects", "owner"],
    ["workspace_operations", "owner"],
    ["workspace_revisions", "owner"],
    ["workspace_draft_operations", "owner"],
  ];
  return (
    scoped.every(
      ([table, column]) =>
        !sql.prepare("SELECT 1 FROM " + table + " WHERE " + column + "=?").get(owner),
    ) &&
    !sql
      .prepare("SELECT 1 FROM workspace_revision_usage WHERE scope='account' AND scope_id=?")
      .get(owner)
  );
}

test("synthetic backup stays frozen until owner erase is replayed and surviving history verifies", async (t) => {
  const source = fixture(t);
  const workspace = createD1WorkspaceStore(source.db);
  const revisions = createRevisionStore(source.db);
  const ownerA = "synthetic-erased";
  const ownerB = "synthetic-survivor";
  const a = actor("a");
  const b = actor("b");
  async function seed(owner, context, drafts) {
    source.sql
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .run(owner, owner);
    source.sql
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .run(context.sessionDigest, owner, now + 1_000);
    const created = await workspace.create({
      ...context,
      operationId: operationId(),
      title: "Synthetic project",
      brief: "Restore test",
    });
    assert.equal(created.status, "ok");
    const project = { ...context, projectId: created.project.id };
    let baseRevisionId = null;
    let draftVersion = 0;
    const saved = [];
    for (const html of drafts) {
      const input = {
        ...project,
        operationId: operationId(),
        baseRevisionId,
        draftVersion,
        revision: { id: "draft", documentContractVersion: 1, html: "<html>" + html + "</html>" },
      };
      const receipt = await revisions.apply(input);
      assert.equal(receipt.status, "ok");
      saved.push({ input, receipt });
      baseRevisionId = receipt.revisionId;
      draftVersion = receipt.draftVersion;
    }
    return { project, saved };
  }
  const erased = await seed(ownerA, a, ["<main>Erased café</main>"]);
  const survivor = await seed(ownerB, b, [
    "<main>Surviving older café ☕</main>",
    "<main>Surviving current café 🥐</main>",
  ]);
  const survivorOriginal = await revisions.current(survivor.project);
  assert.equal(survivorOriginal.status, "ok");
  const snapshot = () =>
    Object.fromEntries(
      tables.map((table) => [table, source.sql.prepare("SELECT * FROM " + table).all()]),
    );
  const olderBackup = snapshot();
  const brief = "Updated brief without a new HTML revision";
  const briefSave = await workspace.saveBrief({
    ...survivor.project,
    operationId: operationId(),
    expectedInputVersion: 1,
    brief,
  });
  assert.equal(briefSave.status, "ok");
  assert.deepEqual(await revisions.current(survivor.project), survivorOriginal);
  const evidence = await captureRevisionEvidence(source.db, { ...testMode, owner: ownerB });
  assert.equal(evidence.status, "captured");
  assert.equal(evidence.version, 2);
  assert.equal(evidence.projectCount, 1);
  assert.equal(evidence.count, 2);
  const backup = snapshot();
  // Evidence and the post-backup erasure record are independent of the snapshot.
  eraseSyntheticOwner(source.sql, ownerA);
  assert.equal(erasedOwnerAbsent(source.sql, ownerA), true);
  const deletionRecord = { owner: ownerA };
  const restored = fixture(t, backup);
  const restoredRevisions = createRevisionStore(restored.db);
  const verify = (expected, target = restored) =>
    verifyRevisionEvidence(target.db, { ...testMode, owner: ownerB, expected });
  const mayReopen = async (expected, target = restored) =>
    erasedOwnerAbsent(target.sql, deletionRecord.owner) &&
    (await checkWorkspaceAccounting(target.db, testMode)).status === "consistent" &&
    (await checkWorkspacePointers(target.db, testMode)).status === "consistent" &&
    (await verify(expected, target)).status === "consistent";

  // Balanced pointers and byte counts don't notice the reintroduced owner.
  assert.equal((await checkWorkspaceAccounting(restored.db, testMode)).status, "consistent");
  assert.equal((await checkWorkspacePointers(restored.db, testMode)).status, "consistent");
  assert.equal((await verify(evidence)).status, "consistent");
  assert.equal(erasedOwnerAbsent(restored.sql, deletionRecord.owner), false);
  assert.equal(await mayReopen(evidence), false);
  eraseSyntheticOwner(restored.sql, deletionRecord.owner);
  eraseSyntheticOwner(restored.sql, deletionRecord.owner); // Idempotent replay.
  assert.equal(erasedOwnerAbsent(restored.sql, deletionRecord.owner), true);
  assert.equal(await mayReopen(undefined), false);
  assert.equal(await mayReopen(evidence), true);

  // Replaying the same erasure on a valid older backup can't recover a later brief.
  const olderRestored = fixture(t, olderBackup);
  eraseSyntheticOwner(olderRestored.sql, deletionRecord.owner);
  assert.equal(erasedOwnerAbsent(olderRestored.sql, deletionRecord.owner), true);
  assert.equal((await checkWorkspaceAccounting(olderRestored.db, testMode)).status, "consistent");
  assert.equal((await checkWorkspacePointers(olderRestored.db, testMode)).status, "consistent");
  assert.deepEqual(
    await createRevisionStore(olderRestored.db).current(survivor.project),
    survivorOriginal,
  );
  assert.equal(
    (await createD1WorkspaceStore(olderRestored.db).read(survivor.project)).project.brief,
    "Restore test",
  );
  assert.equal((await verify(evidence, olderRestored)).status, "frozen");
  assert.equal(await mayReopen(evidence, olderRestored), false);

  assert.deepEqual(await restoredRevisions.current(survivor.project), survivorOriginal);
  assert.equal(
    (await createD1WorkspaceStore(restored.db).read(survivor.project)).project.brief,
    brief,
  );
  const older = survivor.saved[0];
  assert.equal(
    restored.sql
      .prepare("SELECT content FROM workspace_revisions WHERE id=?")
      .get(older.receipt.revisionId).content,
    JSON.stringify({ documentContractVersion: 1, html: older.input.revision.html }),
  );
  assert.deepEqual(await restoredRevisions.current(erased.project), { status: "session_ended" });
  assert.deepEqual(await restoredRevisions.current({ ...b, projectId: erased.project.projectId }), {
    status: "not_found",
  });
  assert.deepEqual(
    await restoredRevisions.current({ ...a, projectId: survivor.project.projectId }),
    { status: "session_ended" },
  );

  // Synthetic exact operation status after restore; no replay.
  const statusInput = { ...survivor.project, operationId: older.input.operationId };
  const dump = (target) =>
    Object.fromEntries(
      tables.map((table) => [table, target.sql.prepare("SELECT * FROM " + table).all()]),
    );
  const before = dump(restored);
  assert.deepEqual(await restoredRevisions.operationStatus(statusInput), {
    status: "recorded",
    revisionId: older.receipt.revisionId,
    draftVersion: older.receipt.draftVersion,
  });
  assert.deepEqual(dump(restored), before);

  // Independent restore lacking only the earlier operation receipt.
  const withoutReceipt = fixture(t, {
    ...backup,
    workspace_draft_operations: backup.workspace_draft_operations.filter(
      (row) => row.operation_id !== older.input.operationId,
    ),
  });
  eraseSyntheticOwner(withoutReceipt.sql, deletionRecord.owner);
  const missingStore = createRevisionStore(withoutReceipt.db);
  const missingBefore = dump(withoutReceipt);
  assert.equal(
    before.workspace_draft_operations.length - missingBefore.workspace_draft_operations.length,
    1,
  );
  assert.equal((await verify(evidence, withoutReceipt)).status, "consistent");
  assert.deepEqual(await missingStore.operationStatus(statusInput), { status: "not_recorded" });
  assert.deepEqual(await missingStore.current(survivor.project), survivorOriginal);
  assert.deepEqual(dump(withoutReceipt), missingBefore);

  // A row lost during materialization still freezes reopening after replay.
  restored.sql.prepare("DELETE FROM workspace_revisions WHERE id=?").run(older.receipt.revisionId);
  assert.equal((await checkWorkspaceAccounting(restored.db, testMode)).status, "consistent");
  assert.equal((await verify(evidence)).status, "frozen");
  assert.equal(await mayReopen(evidence), false);
});

test("rolling backup evidence includes exact private slot and erasure replay, not only immutable versions", async (t) => {
  const extraSchema = await rollingAutosaveSchema();
  const extraTables = [
    "workspace_rolling_drafts",
    "workspace_rolling_promote_commands",
    "workspace_rolling_daily_budget",
  ];
  const source = fixture(t, null, extraSchema, extraTables);
  const projects = createD1WorkspaceStore(source.db);
  const revisions = createRevisionStore(source.db);
  const store = createRollingAutosaveStore(source.db, { mode: "test" });
  async function seed(owner, ctx) {
    source.sql
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .run(owner, owner);
    source.sql
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .run(ctx.sessionDigest, owner, now + 1000);
    const created = await projects.create({
      ...ctx,
      operationId: operationId(),
      title: "Synthetic rolling",
      brief: "Local restore rehearsal",
    });
    assert.equal(created.status, "ok");
    const projectId = created.project.id;
    const save = await revisions.apply({
      ...ctx,
      projectId,
      operationId: operationId(),
      baseRevisionId: null,
      draftVersion: 0,
      revision: {
        id: "draft",
        documentContractVersion: 1,
        html: "<html><body>Saved</body></html>",
      },
    });
    assert.equal(save.status, "ok");
    const head = { ...ctx, projectId, baseRevisionId: save.revisionId, draftVersion: 1 };
    const put = await store.put({
      ...head,
      operationId: operationId(),
      expectedToken: null,
      html: "<html><body>Rolling A</body></html>",
    });
    assert.equal(put.status, "ok");
    return { head, token: put.token };
  }
  const erased = await seed("synthetic-erased", actor("a"));
  const survivor = await seed("synthetic-survivor", actor("b"));
  const opts = { mode: "test", owner: "synthetic-survivor", includeRolling: true };
  const snap = () =>
    Object.fromEntries(
      [...tables, ...extraTables].map((table) => [
        table,
        source.sql.prepare("SELECT * FROM " + table).all(),
      ]),
    );
  const older = snap();
  const nextToken = operationId();
  const fresh = await store.put({
    ...survivor.head,
    operationId: nextToken,
    expectedToken: survivor.token,
    html: "<html><body>Rolling B</body></html>",
  });
  assert.equal(fresh.status, "ok");
  const expected = await captureRevisionEvidence(source.db, opts);
  assert.equal(expected.status, "captured");
  assert.equal(expected.version, 4);
  assert.equal(expected.count, 1);
  assert.equal(expected.rollingCount, 1);
  // Deliberate refusal: v2 cannot bless a schema containing private rolling bytes.
  assert.deepEqual(await captureRevisionEvidence(source.db, { mode: "test", owner: opts.owner }), {
    status: "unavailable",
  });
  const currentBackup = snap();
  const restored = fixture(t, currentBackup, extraSchema, extraTables);
  const oldRestored = fixture(t, older, extraSchema, extraTables);
  for (const target of [source, restored, oldRestored]) {
    eraseSyntheticOwner(target.sql, "synthetic-erased");
    assert.equal(erasedOwnerAbsent(target.sql, "synthetic-erased"), true);
    assert.equal(
      target.sql
        .prepare("SELECT count(*) AS n FROM workspace_rolling_drafts WHERE project_id=?")
        .get(erased.head.projectId).n,
      0,
    );
    assert.equal(
      target.sql.prepare("SELECT count(*) AS n FROM workspace_rolling_promote_commands").get().n,
      0,
    );
    assert.equal(
      (await checkWorkspaceAccounting(target.db, { mode: "test", rollingAutosave: true })).status,
      "consistent",
    );
    assert.equal((await checkWorkspacePointers(target.db, { mode: "test" })).status, "consistent");
  }
  assert.deepEqual(await verifyRevisionEvidence(restored.db, { ...opts, expected }), {
    status: "consistent",
  });
  // Both backups are internally consistent with the same immutable head,
  // but only the latest exact private working copy is eligible.
  assert.deepEqual(await verifyRevisionEvidence(oldRestored.db, { ...opts, expected }), {
    status: "frozen",
  });
  assert.equal(
    restored.sql.prepare("SELECT accepted_writes FROM workspace_rolling_daily_budget").get()
      .accepted_writes,
    3,
  );
  // Same version/working bytes but older shared budget must not be released.
  restored.sql.exec("UPDATE workspace_rolling_daily_budget SET accepted_writes=2");
  assert.deepEqual(await verifyRevisionEvidence(restored.db, { ...opts, expected }), {
    status: "frozen",
  });
  restored.sql.exec("UPDATE workspace_rolling_daily_budget SET accepted_writes=3");
  const reader = createRollingAutosaveStore(restored.db, { mode: "test" });
  const copy = await reader.read({ ...survivor.head });
  assert.equal(copy.rolling.token, nextToken);
  assert.equal(copy.rolling.html, "<html><body>Rolling B</body></html>");
});
