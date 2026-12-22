// Disposable local integration rehearsal; not an operator runbook or migration.
// Keep the source and independent closure ledger separate; no real identities,
// hosted D1, provider calls, production flags, or unfreeze of a restored source.
import assert from "node:assert/strict";
import { verifyWorkspaceDrain } from "./lib/workspace-drain-evidence.mjs";
import {
  checkPinnedWorkspaceSchema,
  workspaceFixtureSchemaDigest,
} from "./lib/workspace-schema-review.mjs";
import {
  assessStagedLegacyProvenance,
  legacyProvenanceEvidenceSchema,
} from "./lib/workspace-legacy-provenance.mjs";
import { verifyWorkspaceRestoreEvidenceBundle } from "./lib/workspace-restore-evidence-bundle.mjs";
import {
  digestLegacyReceiptCut,
  legacyCutStagingSchema,
  stageLegacyReceiptCut,
} from "./lib/workspace-legacy-cut.mjs";
import {
  createWorkspaceClosureLedger,
  workspaceClosureLedgerSchema,
} from "./lib/workspace-closure-ledger.mjs";
import { dispatchClosureSchedule, closureSchedules } from "../src/auth/closure-schedule.mjs";
import { freezeWorkspaceLifecycle } from "./lib/workspace-lifecycle-freeze.mjs";
import {
  reviewWorkspaceReceiptHorizon,
  retentionInventoryCandidateSchema,
} from "./lib/workspace-retention-horizon.mjs";
import {
  disposeUnopenedWorkspaceBackup,
  matchesVerifiedWorkspaceBackup,
  openVerifiedWorkspaceBackup,
  digestStoppedWorkspaceBackup,
  stageVerifiedWorkspaceBackup,
} from "./lib/workspace-backup-artifact.mjs";
import {
  checkWorkspaceAccounting,
  checkWorkspacePointers,
} from "../src/workspace/accounting-reconcile.mjs";
import {
  replayFrozenWorkspacePage,
  verifyFrozenWorkspaceSweep,
  workspaceRestoreSweepLedgerSchema,
  workspaceRestoreCandidateSchema,
  workspaceRestoreLedgerCandidateSchema,
} from "./lib/workspace-restore-candidate.mjs";
import {
  eraseWorkspaceClosedAccount,
  workspaceErasureCandidateSchema,
  workspaceErasureAuthoritySchema,
} from "./lib/workspace-erasure-candidate.mjs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { digestToken } from "../src/auth/session.mjs";
import {
  closePublicAccountResult,
  eraseClosedPublicAccounts,
  closeWorkspacePublicAccountResult,
} from "../src/auth/public-account-closure.mjs";
import { createClosureRestoreLedger } from "../src/auth/closure-restore-ledger.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import {
  captureRevisionEvidence,
  verifyRevisionEvidence,
} from "../src/workspace/restore-evidence.mjs";
import {
  reserveFreeOperation,
  claimFreeDispatch,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

function splitSql(sql) {
  const out = [];
  let pending = "",
    trigger = false;
  for (const raw of sql.split("\n")) {
    const line = raw.replace(/--.*$/, "");
    if (!line.trim()) continue;
    pending += line + "\n";
    if (/^\s*CREATE TRIGGER/i.test(line)) trigger = true;
    if (trigger ? /^\s*END;\s*$/i.test(line) : /;\s*$/.test(line)) {
      out.push(pending.trim());
      pending = "";
      trigger = false;
    }
  }
  assert.equal(pending.trim(), "");
  return out;
}
async function schema(db, path) {
  const sql = await readFile(new URL("../" + path, import.meta.url), "utf8");
  await db.batch(splitSql(sql).map((q) => db.prepare(q)));
}
const root = await mkdtemp(join(tmpdir(), "lw-workspace-lifecycle-"));
const start = (name, data, id) =>
  new Miniflare({
    resourcePersistencePath: data,
    unsafeDevRegistryPath: join(root, name),
    workers: [
      {
        config: {
          name,
          compatibilityDate: "2026-03-24",
          env: { DB: { type: "d1", id } },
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
const sourcePath = join(root, "source");
const unsettledPath = join(root, "unsettled");
const terminalPath = join(root, "terminal");
let sourceRuntime = start("source", sourcePath, "source-db");
const ledgerRuntime = start("ledger", join(root, "ledger"), "ledger-db");
const legacyRuntime = start("legacy-ledger", join(root, "legacy-ledger"), "legacy-ledger-db");
const custodyRuntime = start(
  "history-custody",
  join(root, "history-custody"),
  "history-custody-db",
);
const referenceRuntime = start("reference", join(root, "reference"), "reference-db");
const expectedSourceId = crypto.randomUUID();
const uid = () => crypto.randomUUID();
const mode = { mode: "test" };
const sql = (db, q, ...args) => db.prepare(q).bind(...args);
const rows = async (db, q, ...args) => (await sql(db, q, ...args).all()).results;
const one = (db, q, ...args) => sql(db, q, ...args).first();
const execute = (db, q, ...args) => sql(db, q, ...args).run();
const shared = (db) => rows(db, "SELECT day,count FROM generation_quota ORDER BY day");
const allOps = (db) => rows(db, "SELECT * FROM account_operations ORDER BY account_id,op_key");
async function seed(db, n) {
  const accountId = uid(),
    subject = "synthetic-subject-" + n,
    state = uid();
  const sessionDigest = await digestToken(Buffer.alloc(32, n).toString("base64url"));
  const now = Date.now(),
    sec = Math.floor(now / 1000);
  await db.batch([
    sql(
      db,
      "INSERT INTO auth_accounts VALUES (?,?,?,1)",
      accountId,
      "https://accounts.google.com",
      subject,
    ),
    sql(
      db,
      "INSERT INTO auth_account_sessions VALUES (?,?,?,0)",
      sessionDigest,
      accountId,
      now + 300000,
    ),
    sql(
      db,
      "INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)",
      state,
      uid(),
      uid(),
      uid(),
      "",
      "",
      now,
      now + 60000,
    ),
    sql(db, "INSERT INTO public_oauth_session_links VALUES (?,?)", state, sessionDigest),
    sql(
      db,
      "INSERT INTO auth_google_profiles VALUES (?,?,?,?)",
      accountId,
      JSON.stringify({ name: "Synthetic" }),
      now,
      now,
    ),
    sql(
      db,
      "INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)",
      sessionDigest,
      uid(),
      subject,
      "",
      "",
      sec,
      sec + 300,
    ),
  ]);
  return { accountId, subject, sessionDigest };
}
function closureContext(who) {
  return {
    sessionDigest: who.sessionDigest,
    verifiedSubject: who.subject,
    protectedSubject: "fixture-protected",
    approved: true,
    confirmed: true,
  };
}
async function saveProject(db, who) {
  const store = createD1WorkspaceStore(db, { expectedAccountId: who.accountId });
  const revisions = createRevisionStore(db, { expectedAccountId: who.accountId });
  const ctx = { sessionDigest: who.sessionDigest, now: Date.now() };
  const created = await store.create({
    ...ctx,
    operationId: uid(),
    title: "Synthetic project",
    brief: "Private test",
  });
  assert.equal(created.status, "ok");
  const projectId = created.project.id;
  let baseRevisionId = null,
    draftVersion = 0;
  for (const html of [
    "<html><body>First synthetic revision</body></html>",
    "<html><body>Second synthetic revision</body></html>",
  ]) {
    const result = await revisions.apply({
      ...ctx,
      projectId,
      operationId: uid(),
      baseRevisionId,
      draftVersion,
      revision: { id: "draft", documentContractVersion: 1, html },
    });
    assert.equal(result.status, "ok");
    baseRevisionId = result.revisionId;
    draftVersion = result.draftVersion;
  }
  return { projectId, baseRevisionId, draftVersion };
}
async function operation(db, who, outcome) {
  const req = {
    sessionDigest: who.sessionDigest,
    accountId: who.accountId,
    opKey: uid(),
    receipt: uid(),
    kind: "generation",
    fingerprint: "a".repeat(64),
    units: 25,
    claimKey: uid(),
  };
  assert.equal((await reserveFreeOperation(db, req)).status, "reserved");
  assert.equal((await claimFreeDispatch(db, req)).status, "claimed");
  assert.equal((await settleFreeDispatch(db, req, outcome)).status, "settled");
  return req;
}
try {
  let source = await sourceRuntime.getD1Database("DB");
  const ledger = await ledgerRuntime.getD1Database("DB");
  const legacyLedger = await legacyRuntime.getD1Database("DB");
  const custody = await custodyRuntime.getD1Database("DB");
  for (const name of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0012_public_google_oauth.sql",
  ])
    await schema(source, "migrations/" + name);
  await schema(legacyLedger, "ledger-migrations/0001_closure_ledger.sql");
  await ledger.batch(workspaceClosureLedgerSchema.map((q) => ledger.prepare(q)));
  await execute(source, "INSERT INTO deployment_identity VALUES (1,?,1)", expectedSourceId);
  await execute(
    legacyLedger,
    "INSERT INTO closure_lifecycle_control VALUES (1,?,0)",
    expectedSourceId,
  );
  await execute(legacyLedger, "INSERT INTO closure_reconcile_cursor(singleton) VALUES (1)");
  await execute(
    ledger,
    "INSERT INTO workspace_lifecycle_control VALUES (1,?,0,'workspace_receipt_ledger')",
    expectedSourceId,
  );
  let receipt = createWorkspaceClosureLedger({ mode: "test", source, ledger, expectedSourceId });
  const legacyReceipt = createClosureRestoreLedger({
    source,
    ledger: legacyLedger,
    expectedSourceId,
  });
  const control = await seed(source, 3);
  assert.equal(
    await closePublicAccountResult(source, closureContext(control), legacyReceipt),
    "closed",
  );
  await execute(
    source,
    "UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1 WHERE account_id=?",
    control.accountId,
  );
  assert.equal(await eraseClosedPublicAccounts(source, legacyReceipt), true);
  assert.equal(
    (await one(source, "SELECT COUNT(*) AS n FROM auth_accounts WHERE id=?", control.accountId)).n,
    0,
  );
  // Fixture-only curated import of one verified old legacy receipt. There is
  // no live migration/import path or dual write in this draft.
  await execute(
    legacyLedger,
    `UPDATE closure_restore_ledger SET closed_at=unixepoch()-800000,
    erased_at=unixepoch()-790000 WHERE account_id=?`,
    control.accountId,
  );
  const legacyCut = await one(
    legacyLedger,
    "SELECT closed_at,erased_at FROM closure_restore_ledger WHERE account_id=?",
    control.accountId,
  );
  assert.ok(legacyCut?.erased_at);
  const pendingLegacy = uid();
  await execute(
    legacyLedger,
    "INSERT INTO closure_restore_ledger(account_id,closed_at) VALUES (?,unixepoch()-120)",
    pendingLegacy,
  );
  await ledger.batch(legacyCutStagingSchema.map((q) => ledger.prepare(q)));
  await execute(source, "UPDATE deployment_identity SET restore_ready=0 WHERE singleton=1");
  await execute(legacyLedger, "UPDATE closure_lifecycle_control SET frozen=1 WHERE singleton=1");
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1");
  // This synthetic cut is captured once before any attempt, and pinned outside
  // the staging transaction. No receipt is trusted merely because it exists.
  const captured = await rows(
    legacyLedger,
    "SELECT account_id,closed_at,erased_at FROM closure_restore_ledger ORDER BY account_id",
  );
  const importRun = uid(),
    cutDigest = digestLegacyReceiptCut(captured);
  assert.ok(cutDigest);
  const importPlan = {
    mode: "test",
    sourceId: expectedSourceId,
    runId: importRun,
    cutDigest,
    expectedCount: captured.length,
    isolated: true,
    exclusiveOperator: true,
  };
  await execute(
    ledger,
    "INSERT INTO workspace_legacy_import_pin VALUES(1,?,?,?,?)",
    expectedSourceId,
    importRun,
    cutDigest,
    captured.length,
  );
  assert.deepEqual(
    await stageLegacyReceiptCut(legacyLedger, ledger, { ...importPlan, expectedCount: 1 }),
    { status: "held", reason: "legacy_cut" },
  );
  assert.deepEqual(
    await stageLegacyReceiptCut(legacyLedger, ledger, { ...importPlan, runId: uid() }),
    { status: "held", reason: "staging_scope" },
  );
  assert.deepEqual(await rows(ledger, "SELECT * FROM workspace_legacy_staged_receipts"), []);
  let stagedWrites = 0;
  const lostImportAck = {
    prepare(query) {
      const stmt = ledger.prepare(query);
      if (!query.includes("INSERT INTO workspace_legacy_staged_receipts")) return stmt;
      return {
        bind(...values) {
          return {
            async run() {
              stagedWrites++;
              await stmt.bind(...values).run();
              throw Error("synthetic staging acknowledgement lost after commit");
            },
          };
        },
      };
    },
  };
  const stagedResult = { status: "historical_review_only", staged: 2 };
  assert.deepEqual(
    await stageLegacyReceiptCut(legacyLedger, lostImportAck, importPlan),
    stagedResult,
  );
  assert.equal(stagedWrites, 1);
  assert.deepEqual(await stageLegacyReceiptCut(legacyLedger, ledger, importPlan), stagedResult);
  assert.deepEqual(
    await rows(
      ledger,
      "SELECT account_id,closed_at,erased_at FROM workspace_legacy_staged_receipts ORDER BY account_id",
    ),
    captured,
  );
  assert.deepEqual(await rows(ledger, "SELECT * FROM workspace_closure_receipts"), []);
  assert.deepEqual(
    await rows(
      legacyLedger,
      "SELECT account_id,closed_at,erased_at FROM closure_restore_ledger ORDER BY account_id",
    ),
    captured,
  );
  // Exercise conflict rollback on a separately pinned synthetic staging run.
  // Historical Workspace status must come from separate custody, not
  // timestamps in either database or absence of an old login record.
  const artifactRefForHistory = uid();
  const provenancePlan = { ...importPlan, artifactRef: artifactRefForHistory };
  await custody.batch(legacyProvenanceEvidenceSchema.map((q) => custody.prepare(q)));
  await execute(
    custody,
    "INSERT INTO workspace_history_proof_control VALUES (1,?,?,?,?,?,'workspace_history_custody',1)",
    expectedSourceId,
    importRun,
    artifactRefForHistory,
    cutDigest,
    captured.length,
  );
  const assess = (plan = provenancePlan) => assessStagedLegacyProvenance(ledger, custody, plan);
  assert.deepEqual(await assess(), {
    status: "frozen",
    provenanceComplete: false,
    reason: "custody_cut",
  });
  for (const row of captured) {
    const isClosedOnly = row.erased_at === null;
    await execute(
      custody,
      "INSERT INTO workspace_history_owner_proofs VALUES (?,?,?,?,?,?,1,0,0)",
      importRun,
      row.account_id,
      row.closed_at,
      row.erased_at,
      isClosedOnly ? "closure_only" : "workspace_absence_verified",
      row.erased_at ?? row.closed_at,
    );
  }
  assert.deepEqual(await assess(), {
    status: "frozen",
    provenanceComplete: false,
    reason: "historical_scope",
  });
  await execute(
    custody,
    "UPDATE workspace_history_owner_proofs SET scope='legacy_only_verified',verified_through=erased_at-1 WHERE erased_at IS NOT NULL",
  );
  assert.deepEqual(await assess(), {
    status: "frozen",
    provenanceComplete: false,
    reason: "historical_scope",
  });
  await execute(
    custody,
    "UPDATE workspace_history_owner_proofs SET verified_through=erased_at WHERE erased_at IS NOT NULL",
  );
  const provenancePass = {
    status: "frozen",
    provenanceComplete: true,
    closedOnly: 1,
    legacyScoped: 1,
    workspaceScoped: 0,
  };
  assert.deepEqual(await assess(), provenancePass);
  await execute(
    custody,
    "UPDATE workspace_history_owner_proofs SET verified_through=unixepoch()+900 WHERE erased_at IS NOT NULL",
  );
  assert.deepEqual(await assess(), {
    status: "frozen",
    provenanceComplete: false,
    reason: "custody_cut",
  });
  await execute(
    custody,
    "UPDATE workspace_history_owner_proofs SET verified_through=erased_at WHERE erased_at IS NOT NULL",
  );

  assert.deepEqual(await assess({ ...provenancePlan, artifactRef: uid() }), {
    status: "frozen",
    provenanceComplete: false,
    reason: "custody_cut",
  });
  assert.deepEqual(await assess(), provenancePass);
  assert.deepEqual(await rows(ledger, "SELECT * FROM workspace_closure_receipts"), []);
  assert.deepEqual(
    await rows(
      legacyLedger,
      "SELECT account_id,closed_at,erased_at FROM closure_restore_ledger ORDER BY account_id",
    ),
    captured,
  );
  console.log(
    "PASS independent staged history review: unproven Workspace erasure refused, complete legacy-only evidence recognized, no promotion or traffic",
  );
  const conflictRun = uid();
  await execute(
    ledger,
    "UPDATE workspace_legacy_import_pin SET run_id=? WHERE singleton=1",
    conflictRun,
  );
  await execute(
    ledger,
    "INSERT INTO workspace_legacy_staged_receipts VALUES (?,?,?,?)",
    conflictRun,
    control.accountId,
    legacyCut.closed_at - 1,
    legacyCut.erased_at,
  );
  assert.deepEqual(
    await stageLegacyReceiptCut(legacyLedger, ledger, { ...importPlan, runId: conflictRun }),
    { status: "held", reason: "staging_scope" },
  );
  assert.equal(
    (
      await one(
        ledger,
        "SELECT count(*) AS n FROM workspace_legacy_staged_receipts WHERE run_id=?",
        conflictRun,
      )
    ).n,
    1,
  );
  // Resume only the disposable fixture. The staging operator has no unfreeze or promotion.
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
  await execute(legacyLedger, "UPDATE closure_lifecycle_control SET frozen=0 WHERE singleton=1");
  await execute(source, "UPDATE deployment_identity SET restore_ready=1 WHERE singleton=1");
  console.log(
    "PASS exact frozen legacy history staged for review only: lost ack, wrong pin and atomic conflict, no source/legacy/operational receipt changes",
  );
  await execute(
    ledger,
    "INSERT INTO workspace_closure_receipts VALUES (?,?,?)",
    control.accountId,
    legacyCut.closed_at,
    legacyCut.erased_at,
  );
  const legacyEnv = {
    DB: source,
    CLOSURE_LEDGER: legacyLedger,
    CLOSURE_SOURCE_ID: expectedSourceId,
    ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
  };
  const candidateBefore = await rows(
    ledger,
    "SELECT * FROM workspace_closure_receipts ORDER BY account_id",
  );
  const cron = { cron: closureSchedules.reconcile };
  assert.equal((await dispatchClosureSchedule(cron, legacyEnv)).status, "completed");
  assert.equal(
    await one(
      legacyLedger,
      "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
      control.accountId,
    ),
    null,
  );
  assert.ok(
    (
      await one(
        legacyLedger,
        "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
        pendingLegacy,
      )
    ).erased_at,
  );
  assert.deepEqual(
    await rows(ledger, "SELECT * FROM workspace_closure_receipts ORDER BY account_id"),
    candidateBefore,
  );
  assert.deepEqual(await dispatchClosureSchedule(cron, { ...legacyEnv, CLOSURE_LEDGER: ledger }), {
    status: "frozen",
  });
  assert.deepEqual(
    await dispatchClosureSchedule(
      { cron: closureSchedules.erase },
      { ...legacyEnv, CLOSURE_LEDGER: ledger },
    ),
    { status: "frozen" },
  );
  assert.equal(
    await createWorkspaceClosureLedger({
      mode: "test",
      source,
      ledger: legacyLedger,
      expectedSourceId,
    }).isEnabled(),
    false,
  );
  assert.deepEqual(
    await rows(ledger, "SELECT * FROM workspace_closure_receipts ORDER BY account_id"),
    candidateBefore,
  );
  console.log(
    "PASS physical and schema-role isolation: exact legacy schedule reconciled and pruned only legacy receipts; crossed ledger roles refused",
  );

  // Add proposed tables ONLY to the disposable source.
  await source.batch([...workspaceSchema, ...sectionRevisionSchema].map((q) => source.prepare(q)));
  await schema(source, "tests/fixtures/canonical-free-account-usage.sql");
  const A = await seed(source, 1),
    B = await seed(source, 2);
  const savedA = await saveProject(source, A);
  await saveProject(source, B);
  await operation(source, A, "finished");
  await operation(source, B, "finished");
  const uncertain = await operation(source, A, "unknown");
  const expectedB = await captureRevisionEvidence(source, { ...mode, owner: B.accountId });
  assert.equal(expectedB.status, "captured");
  // Independently tracked historical legacy usage belongs to another UTC day.
  const priorDay = (await one(source, "SELECT date('now','-1 day') AS day")).day;
  await execute(
    source,
    "INSERT INTO generation_quota(day,count) VALUES (?,?),(?,?)",
    priorDay,
    2,
    "!neurons:" + priorDay,
    45,
  );
  const beforeShared = await shared(source);
  const beforeOps = await allOps(source);
  // Exact current lifecycle refuses even an owner without workspace data.
  const empty = await seed(source, 4);
  for (const actor of [A, empty]) {
    assert.equal(
      await closePublicAccountResult(source, closureContext(actor), legacyReceipt),
      "not_closed",
    );
    assert.equal(
      (await one(source, "SELECT active FROM auth_accounts WHERE id=?", actor.accountId)).active,
      1,
    );
    assert.equal(
      await one(
        ledger,
        "SELECT account_id FROM workspace_closure_receipts WHERE account_id=?",
        actor.accountId,
      ),
      null,
    );
  }
  console.log(
    "BLOCKER exact closure refuses linked owners once candidate tables exist (including empty owner)",
  );
  // Build the expected schema separately using approved fixture inputs.
  // The database being changed never supplies its own manifest.
  const reference = await referenceRuntime.getD1Database("DB");
  for (const name of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0012_public_google_oauth.sql",
  ])
    await schema(reference, "migrations/" + name);
  await reference.batch(
    [...workspaceSchema, ...sectionRevisionSchema].map((q) => reference.prepare(q)),
  );
  await schema(reference, "tests/fixtures/canonical-free-account-usage.sql");
  const ddlLock = JSON.parse(
    await readFile(
      new URL("../tests/fixtures/workspace-lifecycle-schema-lock.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(ddlLock.format, "liveward-workspace-fixture-ddl-v1");
  assert.equal(ddlLock.scope, "synthetic-workerd-only");
  const independentlyMatched = await checkPinnedWorkspaceSchema(reference, ddlLock.closeOnly, mode);
  assert.equal(independentlyMatched.status, "fixture_schema_matches");
  const manifest = independentlyMatched.manifest;
  assert.equal(workspaceFixtureSchemaDigest([...manifest].reverse()), ddlLock.closeOnly);
  assert.notEqual(
    workspaceFixtureSchemaDigest(
      manifest.map((row) =>
        row.name === "account_operations_kept" ? { ...row, sql: row.sql + " " } : row,
      ),
    ),
    ddlLock.closeOnly,
  );
  assert.equal(
    (await checkPinnedWorkspaceSchema(source, ddlLock.closeOnly, mode)).status,
    "fixture_schema_matches",
  );
  assert.deepEqual(await checkPinnedWorkspaceSchema(source, ddlLock.erasureAndRestore, mode), {
    status: "schema_mismatch",
  });
  const aBefore = await rows(
    source,
    "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
    savedA.projectId,
  );
  assert.ok(aBefore.length > 0);
  const candidateClose = () =>
    closeWorkspacePublicAccountResult(source, closureContext(A), receipt, manifest);
  const remainOpen = async () => {
    assert.equal(
      (await one(source, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
      1,
    );
    assert.equal(
      await one(
        ledger,
        "SELECT account_id FROM workspace_closure_receipts WHERE account_id=?",
        A.accountId,
      ),
      null,
    );
  };
  await execute(source, "UPDATE deployment_identity SET restore_ready=0 WHERE singleton=1");
  assert.equal(await candidateClose(), "not_closed");
  await execute(source, "UPDATE deployment_identity SET restore_ready=1 WHERE singleton=1");
  await execute(source, "CREATE TABLE unexpected_fixture (owner_id TEXT)");
  assert.equal(await candidateClose(), "not_closed");
  await remainOpen();
  await execute(source, "DROP TABLE unexpected_fixture");
  const exactTrigger = manifest.find((row) => row.name === "account_operations_kept");
  await execute(source, "DROP TRIGGER account_operations_kept");
  assert.equal(await candidateClose(), "not_closed");
  await execute(source, exactTrigger.sql);
  assert.equal(
    await closeWorkspacePublicAccountResult(source, closureContext(A), receipt, []),
    "not_closed",
  );
  assert.equal(await candidateClose(), "closed");
  assert.equal(
    (await one(source, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
    0,
  );
  assert.equal(
    (await one(source, "SELECT revoked FROM auth_account_sessions WHERE account_id=?", A.accountId))
      .revoked,
    1,
  );
  const independent = await one(
    ledger,
    "SELECT closed_at,erased_at FROM workspace_closure_receipts WHERE account_id=?",
    A.accountId,
  );
  assert.ok(independent?.closed_at);
  assert.equal(independent.erased_at, null);
  assert.deepEqual(
    await rows(
      source,
      "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
      savedA.projectId,
    ),
    aBefore,
  );
  assert.deepEqual(await allOps(source), beforeOps);
  assert.deepEqual(await shared(source), beforeShared);
  assert.deepEqual(
    await verifyRevisionEvidence(source, { ...mode, owner: B.accountId, expected: expectedB }),
    { status: "consistent" },
  );
  assert.equal(await candidateClose(), "not_closed");
  const denied = await createD1WorkspaceStore(source, {
    expectedAccountId: A.accountId,
  }).readCurrent({
    projectId: savedA.projectId,
    sessionDigest: A.sessionDigest,
    now: Date.now(),
  });
  assert.equal(denied.status, "session_ended");
  console.log(
    "PASS explicit workspace close: reviewed schema and ready source only, access revoked, independent receipt, both drafts and usage preserved",
  );

  const preErasureManifest = manifest;
  for (const db of [source, reference])
    await db.batch(
      [...workspaceErasureCandidateSchema, ...workspaceRestoreCandidateSchema].map((q) =>
        db.prepare(q),
      ),
    );
  const expandedMatched = await checkPinnedWorkspaceSchema(
    reference,
    ddlLock.erasureAndRestore,
    mode,
  );
  assert.equal(expandedMatched.status, "fixture_schema_matches");
  const erasureManifest = expandedMatched.manifest;
  assert.equal(
    (await checkPinnedWorkspaceSchema(source, ddlLock.erasureAndRestore, mode)).status,
    "fixture_schema_matches",
  );
  assert.deepEqual(await checkPinnedWorkspaceSchema(source, ddlLock.closeOnly, mode), {
    status: "schema_mismatch",
  });
  assert.deepEqual(
    await checkPinnedWorkspaceSchema(source, ddlLock.erasureAndRestore, { mode: "public" }),
    { status: "unavailable" },
  );
  console.log(
    "PASS independently pinned exact fixture DDL: close-only and expanded manifests are not interchangeable; same-name definition change refused",
  );
  const incarnation = uid();
  await execute(ledger, workspaceErasureAuthoritySchema);
  for (const db of [source, ledger])
    await execute(
      db,
      "INSERT INTO workspace_erasure_authority VALUES (1,?,?,?)",
      expectedSourceId,
      incarnation,
      B.accountId,
    );
  const candidate = {
    mode: "test",
    sourceId: expectedSourceId,
    incarnation,
    accountId: A.accountId,
    closedAt: independent.closed_at,
    protectedSubject: closureContext(A).protectedSubject,
  };
  const erase = (db = source, ack = ledger, ctx = candidate, pin = erasureManifest) =>
    eraseWorkspaceClosedAccount(db, ctx, ack, pin);
  const marker = () =>
    one(
      source,
      "SELECT committed_at FROM workspace_erasure_receipts WHERE account_id=?",
      A.accountId,
    );
  assert.equal(await erase(source, ledger, { ...candidate, mode: "public" }), "blocked");
  assert.equal(await erase(source, ledger, candidate, preErasureManifest), "blocked");
  // Configured exclusions are independently honored at both databases.
  await execute(
    source,
    "UPDATE workspace_erasure_authority SET protected_account_id=? WHERE singleton=1",
    A.accountId,
  );
  assert.equal(await erase(), "blocked");
  assert.equal(await marker(), null);
  await execute(
    source,
    "UPDATE workspace_erasure_authority SET protected_account_id=? WHERE singleton=1",
    B.accountId,
  );
  // Due time is controlled only inside the local disposable rehearsal.
  await execute(
    source,
    "UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1 WHERE account_id=?",
    A.accountId,
  );
  assert.equal(await erase(), "blocked");
  assert.equal(await marker(), null);
  assert.deepEqual(await allOps(source), beforeOps);
  assert.deepEqual(await shared(source), beforeShared);
  assert.deepEqual(
    await rows(
      source,
      "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
      savedA.projectId,
    ),
    aBefore,
  );
  const C = await seed(source, 6);
  const savedC = await saveProject(source, C);
  const cBefore = await rows(
    source,
    "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
    savedC.projectId,
  );
  const pins = new Map();
  const expectedC = await captureRevisionEvidence(source, { ...mode, owner: C.accountId });
  assert.equal(expectedC.status, "captured");
  async function stoppedCopy(path, name) {
    await sourceRuntime.dispose();
    sourceRuntime = null;
    // Independent capture before the candidate copy exists, while source is stopped.
    pins.set(path, await digestStoppedWorkspaceBackup(sourcePath));
    await cp(sourcePath, path, { recursive: true });
    sourceRuntime = start(name, sourcePath, "source-db");
    source = await sourceRuntime.getD1Database("DB");
    receipt = createWorkspaceClosureLedger({ mode: "test", source, ledger, expectedSourceId });
  }
  await stoppedCopy(unsettledPath, "source-unsettled-reopen");
  assert.equal((await settleFreeDispatch(source, uncertain, "failed_counted")).status, "settled");
  await stoppedCopy(terminalPath, "source-terminal-reopen");
  assert.equal(
    await closeWorkspacePublicAccountResult(source, closureContext(C), receipt, erasureManifest),
    "closed",
  );

  assert.equal(await erase(source, ledger, { ...candidate, incarnation: uid() }), "blocked");
  assert.equal(
    await erase(source, ledger, { ...candidate, closedAt: candidate.closedAt + 1 }),
    "blocked",
  );
  assert.equal(await marker(), null);
  const freezePlan = {
    mode: "test",
    sourceId: expectedSourceId,
    incarnation,
    isolated: true,
    exclusiveOperator: true,
  };
  // Pause an ordinary eligible erase at its source write. The coordinated
  // freeze must close the source gate before setting the independent flag.
  let crossedFreeze = false;
  const heldWrite = {
    prepare(query) {
      const stmt = source.prepare(query);
      if (!query.includes("INSERT INTO workspace_erasure_receipts")) return stmt;
      return {
        bind(...values) {
          return {
            async all() {
              assert.deepEqual(await freezeWorkspaceLifecycle(source, ledger, freezePlan), {
                status: "frozen",
              });
              crossedFreeze = true;
              return stmt.bind(...values).all();
            },
          };
        },
      };
    },
  };
  assert.deepEqual(
    await freezeWorkspaceLifecycle(source, ledger, { ...freezePlan, isolated: false }),
    { status: "refused" },
  );
  assert.equal(await erase(heldWrite, ledger), "blocked");
  assert.equal(crossedFreeze, true);
  assert.equal(await marker(), null);
  assert.equal(
    (await one(source, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
    0,
  );
  assert.deepEqual(
    await rows(
      source,
      "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
      savedA.projectId,
    ),
    aBefore,
  );
  assert.deepEqual(await shared(source), beforeShared);
  // Reset only this disposable, still-isolated fixture to exercise the
  // independent acknowledgement scenario below; no runtime unfreeze API.
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
  await execute(source, "UPDATE deployment_identity SET restore_ready=1 WHERE singleton=1");
  // Lose destructive source acknowledgement after commit. Then lose an
  // independent acknowledgement before, and later after, its actual commit.
  let writes = 0,
    acks = 0;
  const adapter = {
    prepare(query) {
      const stmt = source.prepare(query);
      if (!query.includes("INSERT INTO workspace_erasure_receipts")) return stmt;
      return {
        bind(...values) {
          return {
            async all() {
              writes++;
              await stmt.bind(...values).all();
              throw new Error("synthetic source write acknowledgement lost");
            },
          };
        },
      };
    },
  };
  const fakeReceipt = {
    prepare(query) {
      const stmt = ledger.prepare(query);
      if (!query.includes("UPDATE workspace_closure_receipts SET erased_at=?5")) return stmt;
      return {
        bind(...values) {
          return {
            async all() {
              acks++;
              if (acks === 1) throw Error("synthetic independent write unavailable before commit");
              await stmt.bind(...values).all();
              throw Error("synthetic receipt acknowledgement lost after commit");
            },
          };
        },
      };
    },
  };
  assert.equal(await erase(adapter, fakeReceipt), "receipt_pending");
  assert.ok((await marker())?.committed_at);
  assert.equal(
    (
      await one(
        ledger,
        "SELECT erased_at FROM workspace_closure_receipts WHERE account_id=?",
        A.accountId,
      )
    ).erased_at,
    null,
  );
  // A different retained source incarnation or a frozen ledger may
  // not acknowledge the prior committed marker.
  await execute(
    ledger,
    "UPDATE workspace_erasure_authority SET incarnation=? WHERE singleton=1",
    uid(),
  );
  assert.equal(await erase(adapter, fakeReceipt), "receipt_pending");
  await execute(
    ledger,
    "UPDATE workspace_erasure_authority SET incarnation=? WHERE singleton=1",
    incarnation,
  );
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1");
  assert.equal(await erase(adapter, fakeReceipt), "receipt_pending");
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
  // Ensure the independent acknowledgement clock is later than source commit;
  // recorded evidence must preserve the original source timestamp regardless.
  const srcCommitted = (await marker()).committed_at;
  for (let wait = 0; wait < 4; wait++) {
    if ((await one(ledger, "SELECT unixepoch() AS now")).now > srcCommitted) break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  assert.ok((await one(ledger, "SELECT unixepoch() AS now")).now > srcCommitted);
  assert.equal(await erase(adapter, fakeReceipt), "erased");
  await assert.rejects(
    execute(
      source,
      "UPDATE workspace_erasure_receipts SET committed_at=committed_at+1 WHERE account_id=?",
      A.accountId,
    ),
    /workspace erasure evidence is immutable/,
  );
  const recorded = (
    await one(
      ledger,
      "SELECT erased_at FROM workspace_closure_receipts WHERE account_id=?",
      A.accountId,
    )
  ).erased_at;
  assert.equal(recorded, srcCommitted);
  assert.equal(await erase(adapter, fakeReceipt), "erased");
  assert.equal(
    (
      await one(
        ledger,
        "SELECT erased_at FROM workspace_closure_receipts WHERE account_id=?",
        A.accountId,
      )
    ).erased_at,
    recorded,
  );
  // Immutable candidate receipt cannot be overwritten or deleted/reinserted.
  assert.equal(await receipt.recordClosed(A.accountId), false);
  await assert.rejects(
    execute(
      ledger,
      "INSERT INTO workspace_closure_receipts VALUES (?,?,NULL)",
      A.accountId,
      independent.closed_at,
    ),
    /workspace closure receipt already exists/,
  );

  await assert.rejects(
    execute(
      ledger,
      "UPDATE workspace_closure_receipts SET erased_at=? WHERE account_id=?",
      recorded + 1,
      A.accountId,
    ),
    /workspace closure receipt is immutable/,
  );
  await assert.rejects(
    execute(ledger, "DELETE FROM workspace_closure_receipts WHERE account_id=?", A.accountId),
    /workspace receipt retirement is unavailable/,
  );
  assert.equal(
    (
      await one(
        ledger,
        "SELECT erased_at FROM workspace_closure_receipts WHERE account_id=?",
        A.accountId,
      )
    ).erased_at,
    recorded,
  );
  const legacyClosedAt = (
    await one(
      ledger,
      "SELECT closed_at FROM workspace_closure_receipts WHERE account_id=?",
      control.accountId,
    )
  ).closed_at;
  assert.equal(
    await erase(adapter, fakeReceipt, {
      ...candidate,
      accountId: control.accountId,
      closedAt: legacyClosedAt,
    }),
    "blocked",
  );
  assert.deepEqual([writes, acks], [1, 2]);
  for (const [table, col] of [
    ["auth_accounts", "id"],
    ["auth_account_sessions", "account_id"],
    ["workspace_projects", "owner"],
    ["workspace_revisions", "owner"],
    ["workspace_operations", "owner"],
    ["workspace_draft_operations", "owner"],
    ["account_operations", "account_id"],
    ["public_account_erasure_queue", "account_id"],
  ]) {
    assert.equal(
      (await one(source, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col}=?`, A.accountId)).n,
      0,
    );
  }
  assert.deepEqual(
    await rows(
      source,
      "SELECT * FROM workspace_revision_usage WHERE scope_id IN (?,?)",
      A.accountId,
      savedA.projectId,
    ),
    [],
  );
  assert.deepEqual(await rows(source, "SELECT * FROM account_operations_cleanup"), []);
  assert.deepEqual(await rows(source, "PRAGMA foreign_key_check"), []);
  assert.deepEqual(await shared(source), beforeShared);
  assert.deepEqual(
    await verifyRevisionEvidence(source, { ...mode, owner: B.accountId, expected: expectedB }),
    { status: "consistent" },
  );
  console.log(
    "PASS terminal erasure candidate: unresolved retained; both lost acknowledgements reconciled at exact source time; no repeated delete or shared refund",
  );
  // The original ledger freezes only after real closure/erasure receipts
  // exist. Both restored targets are independent stopped physical copies.
  const interruptedLedger = {
    prepare(query) {
      const stmt = ledger.prepare(query);
      if (!query.includes("UPDATE workspace_lifecycle_control SET frozen=1")) return stmt;
      return {
        bind() {
          return {
            async run() {
              throw Error("synthetic independent freeze unavailable");
            },
          };
        },
      };
    },
  };
  assert.deepEqual(await freezeWorkspaceLifecycle(source, interruptedLedger, freezePlan), {
    status: "source_frozen_ledger_unconfirmed",
  });
  assert.equal(
    (await one(source, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
      .restore_ready,
    0,
  );
  assert.equal(
    (await one(ledger, "SELECT frozen FROM workspace_lifecycle_control WHERE singleton=1")).frozen,
    0,
  );
  assert.deepEqual(await freezeWorkspaceLifecycle(source, ledger, freezePlan), {
    status: "frozen",
  });
  console.log(
    "PASS source-first lifecycle freeze: in-flight ready erase refused; partial ledger outage stays source-frozen; both markers confirmed on retry",
  );
  const drainPlan = { ...freezePlan, fixtureSchemaPin: ddlLock.erasureAndRestore };
  assert.deepEqual(await verifyWorkspaceDrain(source, ledger, drainPlan), {
    status: "frozen",
    quiescent: true,
  });
  await execute(
    source,
    "INSERT INTO account_operations_cleanup VALUES ('closed_months',?)",
    Date.now(),
  );
  assert.deepEqual(await verifyWorkspaceDrain(source, ledger, drainPlan), {
    status: "frozen",
    quiescent: false,
    reason: "outstanding_work",
    outstanding: ["cleanup"],
  });
  assert.ok(
    await one(source, "SELECT scope FROM account_operations_cleanup WHERE scope='closed_months'"),
  );
  await execute(source, "DELETE FROM account_operations_cleanup WHERE scope='closed_months'");
  assert.deepEqual(
    await verifyWorkspaceDrain(source, ledger, {
      ...drainPlan,
      fixtureSchemaPin: ddlLock.closeOnly,
    }),
    { status: "frozen", quiescent: false, reason: "fixture_schema" },
  );

  // Retention gate is read-only and fixture-scoped. Only the independently
  // held inventory describes all restore paths; do not use provider defaults.
  await ledger.batch(retentionInventoryCandidateSchema.map((q) => ledger.prepare(q)));
  const inventoryId = uid(),
    backupId = uid(),
    newerId = uid(),
    formerId = uid();
  const pinTime = (await one(ledger, "SELECT unixepoch() AS now")).now;
  const horizon = pinTime + 2000,
    margin = 50;
  await execute(
    ledger,
    "INSERT INTO workspace_retention_inventory VALUES (?,?,?,?,1,0)",
    inventoryId,
    expectedSourceId,
    pinTime,
    3,
  );
  await ledger.batch([
    // Inclusive cutoff: a same-second artifact can contain pre-erase state.
    sql(
      ledger,
      "INSERT INTO workspace_retention_backups VALUES (?,?,?,?,?,'restorable',1,0)",
      inventoryId,
      backupId,
      expectedSourceId,
      recorded,
      horizon,
    ),
    sql(
      ledger,
      "INSERT INTO workspace_retention_backups VALUES (?,?,?,?,NULL,'restorable',1,0)",
      inventoryId,
      newerId,
      expectedSourceId,
      recorded + 1,
    ),
    sql(
      ledger,
      "INSERT INTO workspace_retention_backups VALUES (?,?,?,NULL,NULL,'unavailable',1,1)",
      inventoryId,
      formerId,
      expectedSourceId,
    ),
  ]);
  const policy = {
    mode: "test",
    sourceId: expectedSourceId,
    accountId: A.accountId,
    inventoryId,
    closedAt: independent.closed_at,
    erasedAt: recorded,
    expectedPinnedAt: pinTime,
    expectedBackupCount: 3,
    retentionThrough: horizon + margin,
    safetySeconds: margin,
    maxInventoryAge: 3600,
  };
  const review = (overrides = {}) =>
    reviewWorkspaceReceiptHorizon(ledger, { ...policy, ...overrides });
  const retentionSnapshot = () =>
    rows(ledger, "SELECT * FROM workspace_closure_receipts ORDER BY account_id");
  const receiptsBeforeReview = await retentionSnapshot();
  assert.deepEqual(await review(), { status: "retain", reason: "legacy_pruner" });
  await execute(
    ledger,
    "UPDATE workspace_retention_inventory SET legacy_pruner_excluded=1 WHERE inventory_id=?",
    inventoryId,
  );
  assert.deepEqual(await review(), {
    status: "policy_review_only",
    requiredThrough: horizon + margin,
    backupsChecked: 3,
  });
  assert.deepEqual(await review({ retentionThrough: horizon + margin - 1 }), {
    status: "retain",
    reason: "policy_too_short",
    requiredThrough: horizon + margin,
  });
  assert.deepEqual(await review({ accountId: C.accountId }), {
    status: "retain",
    reason: "receipt",
  });
  assert.deepEqual(await review({ expectedBackupCount: 2 }), {
    status: "retain",
    reason: "inventory",
  });
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET unrestorable_after=NULL WHERE artifact_id=?",
    backupId,
  );
  assert.deepEqual(await review(), { status: "retain", reason: "backup_horizon_unknown" });
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET unrestorable_after=? WHERE artifact_id=?",
    horizon,
    backupId,
  );
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET retirement_verified=0 WHERE artifact_id=?",
    formerId,
  );
  assert.deepEqual(await review(), { status: "retain", reason: "retirement_unverified" });
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET retirement_verified=1 WHERE artifact_id=?",
    formerId,
  );
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET lineage_verified=0 WHERE artifact_id=?",
    newerId,
  );
  assert.deepEqual(await review(), { status: "retain", reason: "lineage" });
  await execute(
    ledger,
    "UPDATE workspace_retention_backups SET lineage_verified=1 WHERE artifact_id=?",
    newerId,
  );
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
  assert.deepEqual(await review(), { status: "retain", reason: "ledger" });
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1");
  assert.deepEqual(await retentionSnapshot(), receiptsBeforeReview);
  console.log(
    "PASS read-only retention horizon: complete inventory, same-second overlap, indefinite backup and legacy pruner refusal, unchanged receipts",
  );
  const cutRows = await rows(
    ledger,
    "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts ORDER BY account_id",
  );
  assert.equal(cutRows.length, 3); // legacy erased control, workspace erased A, close-only C
  const ledgerAtCut = structuredClone(cutRows);
  const day = (await one(source, "SELECT date('now') AS day")).day;
  const commonPlan = {
    mode: "test",
    sourceId: expectedSourceId,
    protectedSubject: candidate.protectedSubject,
    reviewedSchema: erasureManifest,
    day,
    attempts: beforeShared.find((row) => row.day === day).count,
    units: beforeShared.find((row) => row.day === "!neurons:" + day).count,
    after: "",
    limit: 5,
    receipts: cutRows,
    next: null,
  };
  await ledger.batch(workspaceRestoreLedgerCandidateSchema.map((q) => ledger.prepare(q)));
  const expectedMeters = beforeShared
    .filter((row) => !row.day.startsWith("!"))
    .map((row) => ({
      day: row.day,
      attempts: row.count,
      units: beforeShared.find((m) => m.day === "!neurons:" + row.day).count,
    }));
  await ledger.batch(workspaceRestoreSweepLedgerSchema.map((q) => ledger.prepare(q)));
  const extraBackup = join(root, "unexpected-backup-component");
  await cp(unsettledPath, extraBackup, { recursive: true });
  await writeFile(join(extraBackup, "unexpected.txt"), "extra component", { mode: 0o600 });
  const probePlan = {
    ...commonPlan,
    runId: uid(),
    artifactRef: uid(),
    artifactDigest: pins.get(unsettledPath),
  };
  const incompleteBackup = join(root, "incomplete-backup");
  await mkdir(incompleteBackup, { mode: 0o700 });
  const entriesBefore = (await readdir(root)).sort();
  assert.equal(await stageVerifiedWorkspaceBackup(terminalPath, root, probePlan), null);
  assert.equal(await stageVerifiedWorkspaceBackup(extraBackup, root, probePlan), null);
  assert.equal(await stageVerifiedWorkspaceBackup(incompleteBackup, root, probePlan), null);
  assert.deepEqual((await readdir(root)).sort(), entriesBefore);

  const misbound = await stageVerifiedWorkspaceBackup(unsettledPath, root, {
    ...probePlan,
    sourceId: uid(),
  });
  assert.ok(misbound);
  assert.equal(await openVerifiedWorkspaceBackup(misbound), null);
  assert.equal(await openVerifiedWorkspaceBackup(misbound), null);
  assert.deepEqual((await readdir(root)).sort(), entriesBefore);
  const oneStage = await stageVerifiedWorkspaceBackup(unsettledPath, root, probePlan);
  const twoStage = await stageVerifiedWorkspaceBackup(unsettledPath, root, probePlan);
  assert.ok(oneStage && twoStage);
  assert.equal(await stageVerifiedWorkspaceBackup(unsettledPath, root, probePlan), null);
  assert.equal(await disposeUnopenedWorkspaceBackup(oneStage), true);
  assert.equal(await disposeUnopenedWorkspaceBackup(twoStage), true);
  assert.deepEqual((await readdir(root)).sort(), entriesBefore);
  console.log(
    "PASS bounded direct verified opener rejects mismatched source, revokes duplicate token and removes unused/failed clones",
  );
  async function checkRestore(path, expected) {
    const runId = uid(),
      artifactRef = uid(),
      artifactDigest = pins.get(path);
    const basePlan = { ...commonPlan, runId, artifactRef, artifactDigest };
    await execute(ledger, "DELETE FROM workspace_restore_cut WHERE singleton=1");
    await execute(
      ledger,
      "INSERT INTO workspace_restore_cut VALUES (1,?,?,?,?,?,?,?)",
      basePlan.sourceId,
      runId,
      artifactRef,
      artifactDigest,
      basePlan.day,
      basePlan.attempts,
      basePlan.units,
    );
    await ledger.batch([
      ...cutRows.map((row) =>
        sql(
          ledger,
          "INSERT INTO workspace_restore_cut_receipts VALUES (?,?,?,?)",
          runId,
          row.account_id,
          row.closed_at,
          row.erased_at,
        ),
      ),
      ...expectedMeters.map((row) =>
        sql(
          ledger,
          "INSERT INTO workspace_restore_cut_meters VALUES (?,?,?,?)",
          runId,
          row.day,
          row.attempts,
          row.units,
        ),
      ),
    ]);
    const stage = await stageVerifiedWorkspaceBackup(path, root, basePlan);
    assert.ok(stage);
    const plan = { ...basePlan, backupStage: stage };
    const sweepPlan = { ...plan, expectedReceipts: cutRows.length, expectedMeters, pageSize: 2 };
    assert.deepEqual(Object.keys(stage), []);
    const [restore, duplicate] = await Promise.all([
      openVerifiedWorkspaceBackup(stage),
      openVerifiedWorkspaceBackup(stage),
    ]);
    assert.ok(restore);
    assert.equal(duplicate, null);
    const target = restore.target;
    try {
      const drain = await verifyWorkspaceDrain(target, ledger, drainPlan);
      assert.deepEqual(
        drain,
        expected.complete
          ? { status: "frozen", quiescent: true }
          : {
              status: "frozen",
              quiescent: false,
              reason: "outstanding_work",
              outstanding: ["generation"],
            },
      );

      assert.equal(matchesVerifiedWorkspaceBackup(target, plan), true);
      assert.equal(matchesVerifiedWorkspaceBackup(source, plan), false);
      assert.equal(
        (await one(target, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
          .restore_ready,
        0,
      );
      assert.equal(
        (await one(target, "SELECT active FROM auth_accounts WHERE id=?", C.accountId)).active,
        1,
      );
      assert.ok(await one(target, "SELECT id FROM workspace_projects WHERE owner=?", A.accountId));
      assert.deepEqual(
        await replayFrozenWorkspacePage(target, ledger, { ...plan, units: plan.units + 1 }),
        { status: "frozen", complete: false },
      );
      assert.deepEqual(await replayFrozenWorkspacePage(target, ledger, { ...plan, runId: uid() }), {
        status: "frozen",
        complete: false,
      });
      assert.deepEqual(
        await replayFrozenWorkspacePage(target, ledger, { ...plan, artifactRef: uid() }),
        { status: "frozen", complete: false },
      );
      assert.deepEqual(
        await replayFrozenWorkspacePage(target, ledger, {
          ...plan,
          receipts: plan.receipts.slice(1),
        }),
        { status: "frozen", complete: false },
      );
      assert.equal(
        (await one(target, "SELECT active FROM auth_accounts WHERE id=?", C.accountId)).active,
        1,
      );
      assert.deepEqual(await replayFrozenWorkspacePage(target, ledger, plan), expected);
      assert.deepEqual(await replayFrozenWorkspacePage(target, ledger, plan), expected);
      await assert.rejects(
        execute(
          target,
          "UPDATE workspace_restore_receipts SET closed_at=closed_at+1 WHERE account_id=?",
          C.accountId,
        ),
        /workspace restore evidence is immutable/,
      );
      assert.equal(
        await one(
          target,
          "SELECT account_id FROM workspace_erasure_receipts WHERE account_id=?",
          C.accountId,
        ),
        null,
      );
      const expectedOwners = [
        { owner: B.accountId, evidence: expectedB },
        { owner: C.accountId, evidence: expectedC },
      ].sort((x, y) => x.owner.localeCompare(y.owner));
      const bundle = {
        sweep: sweepPlan,
        expectedOwners,
        fixtureSchemaPin: ddlLock.erasureAndRestore,
      };
      if (expected.complete) {
        const full = {
          status: "frozen",
          packetComplete: true,
          ownersChecked: 2,
          projectsChecked: 2,
          revisionsChecked: 4,
          receiptsChecked: 3,
        };
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);
        assert.deepEqual(
          await verifyWorkspaceRestoreEvidenceBundle(target, ledger, {
            ...bundle,
            fixtureSchemaPin: ddlLock.closeOnly,
          }),
          { status: "frozen", packetComplete: false, reason: "fixture_schema" },
        );
        // Harmless historical fixture rows make an otherwise valid restore
        // exceed the scan limit. Reject instead of doing the global checks.
        await execute(
          target,
          `WITH RECURSIVE dates(n) AS (
           SELECT 0 UNION ALL SELECT n+1 FROM dates WHERE n<256)
           INSERT INTO generation_quota(day,count) SELECT date('1990-01-01','+'||n||' day'),0 FROM dates`,
        );
        assert.deepEqual(await verifyFrozenWorkspaceSweep(target, ledger, sweepPlan), {
          status: "frozen",
          covered: true,
          receipts: 3,
          pages: 2,
          days: 2,
        });
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "source_scope_bound",
        });
        await execute(target, "DELETE FROM generation_quota WHERE day LIKE '1990-%'");
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);

        assert.deepEqual(
          await verifyWorkspaceRestoreEvidenceBundle(target, ledger, {
            ...bundle,
            expectedOwners: expectedOwners.slice(0, 1),
          }),
          { status: "frozen", packetComplete: false, reason: "workspace_inventory" },
        );
        // A legacy/older but internally consistent project title can have
        // unchanged pointers/counters. Independent bytes must still refuse it.
        const oldTitle = (
          await one(target, "SELECT title FROM workspace_projects WHERE id=?", savedC.projectId)
        ).title;
        await execute(
          target,
          "UPDATE workspace_projects SET title=? WHERE id=?",
          "Older private title",
          savedC.projectId,
        );
        assert.deepEqual(await checkWorkspacePointers(target, mode), { status: "consistent" });
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "workspace_evidence",
        });
        await execute(
          target,
          "UPDATE workspace_projects SET title=? WHERE id=?",
          oldTitle,
          savedC.projectId,
        );
        await execute(
          target,
          "UPDATE workspace_revision_usage SET content_bytes=content_bytes+1 WHERE scope='database' AND scope_id='all'",
        );
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "workspace_consistency",
        });
        await execute(
          target,
          "UPDATE workspace_revision_usage SET content_bytes=content_bytes-1 WHERE scope='database' AND scope_id='all'",
        );
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);
      } else {
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "receipt_coverage",
        });
      }
      if (expected.complete) {
        assert.deepEqual(
          await one(
            target,
            "SELECT incarnation,restore_run_id FROM workspace_erasure_receipts WHERE account_id=?",
            A.accountId,
          ),
          { incarnation: null, restore_run_id: runId },
        );
        // A frozen target cannot count the historical marker as a ready-source receipt.
        assert.equal(
          await eraseWorkspaceClosedAccount(target, candidate, ledger, erasureManifest),
          "blocked",
        );
      }

      assert.equal(
        (await one(target, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
          .restore_ready,
        0,
      );
      assert.equal(
        (await one(target, "SELECT active FROM auth_accounts WHERE id=?", C.accountId)).active,
        0,
      );
      assert.equal(
        (
          await one(
            target,
            "SELECT revoked FROM auth_account_sessions WHERE account_id=?",
            C.accountId,
          )
        ).revoked,
        1,
      );
      assert.deepEqual(
        await rows(
          target,
          "SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id",
          savedC.projectId,
        ),
        cBefore,
      );
      assert.equal(
        Boolean(await one(target, "SELECT id FROM workspace_projects WHERE owner=?", A.accountId)),
        !expected.complete,
      );
      if (!expected.complete) {
        assert.equal(
          (
            await one(
              target,
              "SELECT state FROM account_operations WHERE account_id=? AND op_key=?",
              A.accountId,
              uncertain.opKey,
            )
          ).state,
          "unknown",
        );
        assert.equal(
          await one(
            target,
            "SELECT account_id FROM workspace_restore_receipts WHERE account_id=?",
            A.accountId,
          ),
          null,
        );
      } else {
        assert.equal(
          await one(target, "SELECT id FROM auth_accounts WHERE id=?", A.accountId),
          null,
        );
        assert.equal(
          await one(
            target,
            "SELECT account_id FROM account_operations WHERE account_id=?",
            A.accountId,
          ),
          null,
        );
        assert.equal(
          await one(
            target,
            "SELECT scope_id FROM workspace_revision_usage WHERE scope_id IN (?,?)",
            A.accountId,
            savedA.projectId,
          ),
          null,
        );
      }
      assert.deepEqual(await shared(target), beforeShared);
      assert.deepEqual(await rows(target, "PRAGMA foreign_key_check"), []);
      assert.deepEqual(await checkWorkspaceAccounting(target, mode), { status: "consistent" });
      assert.deepEqual(await checkWorkspacePointers(target, mode), { status: "consistent" });
      assert.deepEqual(await rows(target, "SELECT scope FROM account_operations_cleanup"), []);

      // Restore evidence helpers are still read-only; the survivor bytes
      // stay exact while the traffic gate remains frozen.
      assert.deepEqual(
        await verifyRevisionEvidence(target, { ...mode, owner: B.accountId, expected: expectedB }),
        { status: "consistent" },
      );
      if (expected.complete) {
        const cover = () => verifyFrozenWorkspaceSweep(target, ledger, sweepPlan);
        const success = { status: "frozen", covered: true, receipts: 3, pages: 2, days: 2 };
        assert.deepEqual(
          await verifyFrozenWorkspaceSweep(target, ledger, { ...sweepPlan, maxPages: 1 }),
          { status: "frozen", covered: false, reason: "page_budget" },
        );
        assert.deepEqual(await cover(), success);
        await execute(
          target,
          "UPDATE generation_quota SET count=count+1 WHERE day=?",
          "!neurons:" + priorDay,
        );
        assert.deepEqual(await cover(), {
          status: "frozen",
          covered: false,
          reason: "restored_meter",
        });
        await execute(
          target,
          "UPDATE generation_quota SET count=count-1 WHERE day=?",
          "!neurons:" + priorDay,
        );
        const sampleCut = cutRows[0];
        await execute(
          ledger,
          "UPDATE workspace_restore_cut_receipts SET closed_at=closed_at+1 WHERE run_id=? AND account_id=?",
          runId,
          sampleCut.account_id,
        );
        assert.deepEqual(await cover(), {
          status: "frozen",
          covered: false,
          reason: "receipt_page",
        });
        await execute(
          ledger,
          "UPDATE workspace_restore_cut_receipts SET closed_at=? WHERE run_id=? AND account_id=?",
          sampleCut.closed_at,
          runId,
          sampleCut.account_id,
        );
        assert.deepEqual(await cover(), success);
        // Exact multiples require a trailing empty page to prove termination.
        assert.deepEqual(
          await verifyFrozenWorkspaceSweep(target, ledger, {
            ...sweepPlan,
            pageSize: 1,
            maxPages: 3,
          }),
          { status: "frozen", covered: false, reason: "page_budget" },
        );
        assert.deepEqual(
          await verifyFrozenWorkspaceSweep(target, ledger, {
            ...sweepPlan,
            pageSize: 1,
            maxPages: 4,
          }),
          { ...success, pages: 4 },
        );
      } else {
        assert.deepEqual(await verifyFrozenWorkspaceSweep(target, ledger, sweepPlan), {
          status: "frozen",
          covered: false,
          reason: "source_coverage",
        });
      }
      assert.deepEqual(
        await rows(
          ledger,
          "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts ORDER BY account_id",
        ),
        ledgerAtCut,
      );
    } finally {
      assert.equal(await restore.close(), true);
      assert.equal(await restore.close(), true);
      assert.equal(matchesVerifiedWorkspaceBackup(target, plan), false);
    }
    assert.equal(await digestStoppedWorkspaceBackup(path), artifactDigest);
  }
  await checkRestore(unsettledPath, {
    status: "frozen",
    complete: false,
    next: null,
    reclosed: 1,
    erased: 1,
    unresolved: 1,
  });
  await checkRestore(terminalPath, {
    status: "frozen",
    complete: true,
    next: null,
    reclosed: 1,
    erased: 2,
    unresolved: 0,
  });
  console.log(
    "PASS frozen restore replay on two byte-verified private copies: exact surviving/close-only drafts, no erased resurrection, unresolved kept frozen, unchanged independent receipts and shared quota",
  );
} finally {
  await Promise.all([
    sourceRuntime?.dispose(),
    ledgerRuntime.dispose(),
    legacyRuntime.dispose(),
    custodyRuntime.dispose(),
    referenceRuntime.dispose(),
  ]);
  await rm(root, { recursive: true, force: true });
}
