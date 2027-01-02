// Disposable local integration rehearsal; not an operator runbook or migration.
// Keep the source and independent closure ledger separate; no real identities,
// hosted D1, provider calls, production flags, or unfreeze of a restored source.
import assert from "node:assert/strict";
import { verifySourceClosureReceiptCut } from "./lib/workspace-closure-cut.mjs";
import {
  preflightManualWorkspaceCase,
  closeManualWorkspaceFixture,
} from "./lib/workspace-manual-case-preflight.mjs";
import { reconcileWorkspaceClosurePage } from "./lib/workspace-closure-reconcile.mjs";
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
  reconcileWorkspaceErasureReceipt,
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

const productionBaseline = process.argv.includes("--production-baseline");
const baselineMigrations = [
  "0001_initial.sql",
  ...(productionBaseline
    ? [
        "0002_operation_metrics.sql",
        "0003_reference_metrics.sql",
        "0004_quality_metrics.sql",
        "0005_reference_telemetry.sql",
      ]
    : []),
  "0007_google_auth_test.sql",
  "0012_public_google_oauth.sql",
];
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
  for (const name of baselineMigrations) await schema(source, "migrations/" + name);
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
    "INSERT INTO generation_quota(day,count) VALUES (?,?),(?,?),(?,?)",
    priorDay,
    2,
    "!neurons:" + priorDay,
    45,
    // A per-model request count (src/model-usage.mjs) is outside the ledger.
    "!model:" + priorDay + ":gemini-3.6-flash",
    1,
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
  for (const name of baselineMigrations) await schema(reference, "migrations/" + name);
  await reference.batch(
    [...workspaceSchema, ...sectionRevisionSchema].map((q) => reference.prepare(q)),
  );
  await schema(reference, "tests/fixtures/canonical-free-account-usage.sql");
  const ddlLock = JSON.parse(
    await readFile(
      new URL(
        productionBaseline
          ? "../tests/fixtures/workspace-production-baseline-lifecycle-lock.json"
          : "../tests/fixtures/workspace-lifecycle-schema-lock.json",
        import.meta.url,
      ),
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
  // A due, closed and terminal account is still not an erasure receipt.
  assert.equal(
    await reconcileWorkspaceErasureReceipt(adapter, candidate, fakeReceipt, erasureManifest),
    "blocked",
  );
  assert.equal(writes, 0);
  assert.equal(acks, 0);
  assert.equal(await marker(), null);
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
  assert.equal(
    await reconcileWorkspaceErasureReceipt(adapter, candidate, fakeReceipt, erasureManifest),
    "receipt_pending",
  );
  await execute(
    ledger,
    "UPDATE workspace_erasure_authority SET incarnation=? WHERE singleton=1",
    incarnation,
  );
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1");
  assert.equal(
    await reconcileWorkspaceErasureReceipt(adapter, candidate, fakeReceipt, erasureManifest),
    "receipt_pending",
  );
  await execute(ledger, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
  // Ensure the independent acknowledgement clock is later than source commit;
  // recorded evidence must preserve the original source timestamp regardless.
  const srcCommitted = (await marker()).committed_at;
  for (let wait = 0; wait < 4; wait++) {
    if ((await one(ledger, "SELECT unixepoch() AS now")).now > srcCommitted) break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  assert.ok((await one(ledger, "SELECT unixepoch() AS now")).now > srcCommitted);
  assert.equal(
    await reconcileWorkspaceErasureReceipt(adapter, candidate, fakeReceipt, erasureManifest),
    "erased",
  );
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
  assert.equal(
    await reconcileWorkspaceErasureReceipt(adapter, candidate, fakeReceipt, erasureManifest),
    "erased",
  );
  assert.equal(await erase(adapter, fakeReceipt), "erased");
  console.log(
    "PASS acknowledgement-only erasure recovery cannot initiate a due deletion; exact already-committed receipt is reconcilable",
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

  // Exercise each OAuth phase separately against the unchanged pinned schema.
  // No session or provider is needed to represent an in-flight synthetic flow.
  const oauthFixtures = [];
  for (const [phase, unexpired, blocksDrain] of [
    [0, true, true],
    [1, true, true],
    [0, false, false],
    [1, false, false],
    [2, true, false],
    [3, true, false],
  ]) {
    const id = uid();
    const now = Date.now();
    const expiresAt = now + (unexpired ? 300000 : -60000);
    await execute(
      source,
      "INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,?)",
      id,
      uid(),
      uid(),
      uid(),
      "",
      "",
      expiresAt - 360000,
      expiresAt,
      phase,
    );
    if (!blocksDrain) oauthFixtures.push(id);
    const snapshot = async () => ({
      flows: await rows(source, "SELECT * FROM public_oauth_flows ORDER BY state_digest"),
      sessions: await rows(
        source,
        "SELECT * FROM public_oauth_session_links ORDER BY state_digest",
      ),
      source: await rows(source, "SELECT * FROM deployment_identity ORDER BY singleton"),
      ledger: await rows(ledger, "SELECT * FROM workspace_lifecycle_control ORDER BY singleton"),
    });
    const before = await snapshot();
    assert.deepEqual(
      await verifyWorkspaceDrain(source, ledger, drainPlan),
      blocksDrain
        ? {
            status: "frozen",
            quiescent: false,
            reason: "outstanding_work",
            outstanding: ["oauth"],
          }
        : { status: "frozen", quiescent: true },
      `OAuth phase ${phase}, unexpired=${unexpired}`,
    );
    assert.deepEqual(await snapshot(), before);
    if (blocksDrain)
      await execute(source, "DELETE FROM public_oauth_flows WHERE state_digest=?", id);
  }
  for (const id of oauthFixtures)
    await execute(source, "DELETE FROM public_oauth_flows WHERE state_digest=?", id);
  console.log(
    "PASS drain evidence: live OAuth phases 0/1 block; expired and terminal flows do not; reads leave fixture state unchanged",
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
        // A closed zero-project account omitted from independent receipts
        // used to be invisible to the forward sweep and project inventory.
        const omitted = uid();
        await execute(
          target,
          "INSERT INTO auth_accounts VALUES(?,?,?,0)",
          omitted,
          "https://accounts.google.com",
          "synthetic-missing-receipt",
        );
        await execute(
          target,
          "INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at) VALUES(?,unixepoch(),unixepoch()+660)",
          omitted,
        );
        assert.deepEqual(await verifyFrozenWorkspaceSweep(target, ledger, sweepPlan), {
          status: "frozen",
          covered: false,
          reason: "source_inventory",
        });
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "receipt_coverage",
        });
        assert.equal(
          (await one(target, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
            .restore_ready,
          0,
        );
        await execute(
          target,
          "DELETE FROM public_account_erasure_queue WHERE account_id=?",
          omitted,
        );
        await execute(target, "DELETE FROM auth_accounts WHERE id=?", omitted);
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);
        console.log(
          "PASS reverse restore inventory blocks closed zero-project owner missing independent receipt, despite complete forward receipt replay",
        );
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
        // Fault injection: a second writer violates external exclusivity
        // between the initial complete sweep and the final evidence fence.
        // Count the first sweep's independent ledger batches without altering
        // the opened target capability; mutate on the next sweep's first batch.
        const wrapLedger = (onBatch) => ({
          prepare: ledger.prepare.bind(ledger),
          async batch(statements) {
            await onBatch();
            return ledger.batch(statements);
          },
        });
        let baselineCalls = 0;
        assert.equal(
          (
            await verifyFrozenWorkspaceSweep(
              target,
              wrapLedger(async () => {
                baselineCalls++;
              }),
              sweepPlan,
            )
          ).covered,
          true,
        );
        assert.ok(baselineCalls > 0);
        let calls = 0,
          interleaved = false;
        const titleFault = wrapLedger(async () => {
          if (++calls === baselineCalls + 1) {
            interleaved = true;
            await execute(
              target,
              "UPDATE workspace_projects SET title=? WHERE id=?",
              "Interleaved private title",
              savedC.projectId,
            );
          }
        });
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, titleFault, bundle), {
          status: "frozen",
          packetComplete: false,
          reason: "final_fence",
        });
        assert.equal(interleaved, true);
        await execute(
          target,
          "UPDATE workspace_projects SET title=? WHERE id=?",
          oldTitle,
          savedC.projectId,
        );
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);
        calls = 0;
        interleaved = false;
        const ledgerFault = wrapLedger(async () => {
          if (++calls === baselineCalls + 1) {
            interleaved = true;
            await execute(
              ledger,
              "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1",
            );
          }
        });
        try {
          assert.deepEqual(
            await verifyWorkspaceRestoreEvidenceBundle(target, ledgerFault, bundle),
            {
              status: "frozen",
              packetComplete: false,
              reason: "final_fence",
            },
          );
          assert.equal(interleaved, true);
          assert.equal(
            (await one(target, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
              .restore_ready,
            0,
          );
        } finally {
          await execute(
            ledger,
            "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1",
          );
        }
        assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), full);
        console.log(
          "PASS interleaved target-title or receipt-ledger freeze change between initial and final sweeps refuses complete packet; no target unfreeze",
        );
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
  // Isolate this owner and its receipt from the multi-owner restore inventory.
  const emptySourceRuntime = start("empty-source", join(root, "empty-source"), "empty-db");
  const emptyLedgerRuntime = start("empty-ledger", join(root, "empty-ledger"), "empty-ledger-db");
  try {
    const db = await emptySourceRuntime.getD1Database("DB");
    const receipts = await emptyLedgerRuntime.getD1Database("DB");
    for (const name of baselineMigrations) await schema(db, "migrations/" + name);
    await db.batch([...workspaceSchema, ...sectionRevisionSchema].map((q) => db.prepare(q)));
    await schema(db, "tests/fixtures/canonical-free-account-usage.sql");
    await receipts.batch(workspaceClosureLedgerSchema.map((q) => receipts.prepare(q)));
    const emptySourceId = uid();
    await execute(db, "INSERT INTO deployment_identity VALUES (1,?,1)", emptySourceId);
    await execute(
      receipts,
      "INSERT INTO workspace_lifecycle_control VALUES (1,?,0,'workspace_receipt_ledger')",
      emptySourceId,
    );
    const actor = await seed(db, 20);
    await execute(
      db,
      "INSERT INTO generation_quota(day,count) VALUES (?,?),(?,?)",
      priorDay,
      2,
      "!neurons:" + priorDay,
      45,
    );
    const usage = await shared(db);
    assert.equal(
      (await checkPinnedWorkspaceSchema(db, ddlLock.closeOnly, mode)).status,
      "fixture_schema_matches",
    );
    const emptyReceipt = createWorkspaceClosureLedger({
      mode: "test",
      source: db,
      ledger: receipts,
      expectedSourceId: emptySourceId,
    });
    const projectRows = () =>
      rows(db, "SELECT id FROM workspace_projects WHERE owner=?", actor.accountId);
    assert.deepEqual(await projectRows(), []);
    assert.equal(
      (
        await one(
          db,
          "SELECT revoked FROM auth_account_sessions WHERE account_id=?",
          actor.accountId,
        )
      ).revoked,
      0,
    );
    assert.equal(
      await closeWorkspacePublicAccountResult(db, closureContext(actor), emptyReceipt, manifest),
      "closed",
    );
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", actor.accountId)).active,
      0,
    );
    assert.equal(
      (
        await one(
          db,
          "SELECT revoked FROM auth_account_sessions WHERE account_id=?",
          actor.accountId,
        )
      ).revoked,
      1,
    );
    const readQueue = () =>
      one(db, "SELECT * FROM public_account_erasure_queue WHERE account_id=?", actor.accountId);
    const readReceipt = () =>
      one(receipts, "SELECT * FROM workspace_closure_receipts WHERE account_id=?", actor.accountId);
    const readSessions = () =>
      rows(
        db,
        "SELECT * FROM auth_account_sessions WHERE account_id=? ORDER BY digest",
        actor.accountId,
      );
    const closedOnly = await readReceipt();
    assert.ok(closedOnly?.closed_at);
    assert.equal(closedOnly.erased_at, null);
    const queued = await readQueue();
    assert.ok(queued);
    assert.equal(queued.closed_at, closedOnly.closed_at);
    assert.ok(Number.isSafeInteger(queued.eligible_at));
    assert.ok(queued.eligible_at >= closedOnly.closed_at + 660);
    const sessionsAfterClose = await readSessions();
    assert.equal(
      await closeWorkspacePublicAccountResult(db, closureContext(actor), emptyReceipt, manifest),
      "not_closed",
    );
    assert.deepEqual(await readQueue(), queued);
    assert.deepEqual(await readReceipt(), closedOnly);
    assert.deepEqual(await readSessions(), sessionsAfterClose);
    assert.deepEqual(await projectRows(), []);
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS workspace closure with zero projects: receipt-matched delayed queue, revoked retry refused, unchanged rows and shared quota",
    );
    // The source already committed a closure but its independent receipt
    // write was unavailable. Reconcile in bounded pages without re-closing or
    // erasing, even if the former browser session no longer has access.
    const protectedActor = await seed(db, 21);
    const missingActor = await seed(db, 22);
    const emptyIncarnation = uid();
    await db.batch(
      [...workspaceErasureCandidateSchema, ...workspaceRestoreCandidateSchema].map((q) =>
        db.prepare(q),
      ),
    );
    await execute(
      db,
      "INSERT INTO workspace_erasure_authority VALUES(1,?,?,?)",
      emptySourceId,
      emptyIncarnation,
      protectedActor.accountId,
    );
    await execute(receipts, workspaceErasureAuthoritySchema);
    await execute(
      receipts,
      "INSERT INTO workspace_erasure_authority VALUES(1,?,?,?)",
      emptySourceId,
      emptyIncarnation,
      protectedActor.accountId,
    );
    assert.equal(
      await closeWorkspacePublicAccountResult(
        db,
        closureContext(missingActor),
        {
          ...emptyReceipt,
          recordClosed: async () => false,
        },
        erasureManifest,
      ),
      "closed_pending_confirmation",
    );
    assert.equal(
      await one(
        receipts,
        "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
        missingActor.accountId,
      ),
      null,
    );
    const receiptProof = JSON.parse(
      await readFile(
        new URL("../tests/fixtures/workspace-production-schema.json", import.meta.url),
        "utf8",
      ),
    );
    const repairPlan = {
      mode: "test",
      sourceId: emptySourceId,
      incarnation: emptyIncarnation,
      protectedAccountId: protectedActor.accountId,
      reviewedSchema: erasureManifest,
      receiptSchemaSha256: receiptProof.receiptSchemaSha256,
      limit: 1,
    };

    const manualActor = await seed(db, 60);
    const caseId = uid();
    const manualPlan = { ...repairPlan, caseId };
    const exactCase = {
      caseId,
      action: "close_only",
      ownerVerified: true,
      founderAuthorized: true,
      sourceId: emptySourceId,
      incarnation: emptyIncarnation,
      issuer: "https://accounts.google.com",
      accountId: manualActor.accountId,
      subject: manualActor.subject,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    };
    const preflight = (patch = {}, plan = manualPlan) =>
      preflightManualWorkspaceCase(db, receipts, plan, {
        verifyCase: async (id) => (id === caseId ? { ...exactCase, ...patch } : null),
      });
    const beforeManual = await rows(db, "SELECT * FROM auth_accounts ORDER BY id");
    const beforeManualLedger = await rows(
      receipts,
      "SELECT * FROM workspace_closure_receipts ORDER BY account_id",
    );
    assert.deepEqual(await preflight(), { status: "eligible_for_operator_review" });
    for (const patch of [
      { ownerVerified: false },
      { founderAuthorized: false },
      { issuer: "https://example.invalid" },
      { subject: "wrong" },
      { sourceId: uid() },
      { incarnation: uid() },
      { caseId: uid() },
      { action: "erase" },
      { expiresAt: 1 },
      { accountId: protectedActor.accountId, subject: protectedActor.subject },
      { accountId: actor.accountId, subject: actor.subject },
    ])
      assert.deepEqual(await preflight(patch), { status: "refused" });
    assert.deepEqual(await preflight({}, { ...manualPlan, mode: "production" }), {
      status: "refused",
    });
    await execute(db, "UPDATE deployment_identity SET restore_ready=0");
    assert.deepEqual(await preflight(), { status: "refused" });
    await execute(db, "UPDATE deployment_identity SET restore_ready=1");
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=1");
    assert.deepEqual(await preflight(), { status: "refused" });
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0");
    assert.deepEqual(await rows(db, "SELECT * FROM auth_accounts ORDER BY id"), beforeManual);
    assert.deepEqual(
      await rows(receipts, "SELECT * FROM workspace_closure_receipts ORDER BY account_id"),
      beforeManualLedger,
    );
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS manual operator close-only case preflight: verified founder+owner case; 14 invalid/protected/frozen cases refused, no source/receipt/quota mutation",
    );
    const queueBefore = await rows(
      db,
      "SELECT * FROM public_account_erasure_queue ORDER BY account_id",
    );
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=1");
    assert.equal((await reconcileWorkspaceClosurePage(db, receipts, repairPlan)).status, "blocked");
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0");
    assert.equal(
      (await reconcileWorkspaceClosurePage(db, receipts, { ...repairPlan, incarnation: uid() }))
        .status,
      "blocked",
    );
    let lostWrite = false;
    const lossyLedger = {
      prepare(sql) {
        const statement = receipts.prepare(sql);
        if (!sql.includes("INSERT INTO workspace_closure_receipts")) return statement;
        return {
          bind(...args) {
            const bound = statement.bind(...args);
            return {
              async run() {
                await bound.run();
                lostWrite = true;
                throw Error("synthetic lost receipt write acknowledgement");
              },
            };
          },
        };
      },
    };
    const page1 = await reconcileWorkspaceClosurePage(db, lossyLedger, repairPlan);
    assert.equal(page1.status, "reconciled");
    assert.equal(page1.confirmed, 1);
    assert.ok(page1.next);
    const page2 = await reconcileWorkspaceClosurePage(db, lossyLedger, {
      ...repairPlan,
      after: page1.next,
    });
    assert.deepEqual(page2, { status: "reconciled", confirmed: 1, pending: 0, next: null });
    assert.equal(lostWrite, true);
    const recovered = await one(
      receipts,
      "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
      missingActor.accountId,
    );
    const missingQueue = await one(
      db,
      "SELECT * FROM public_account_erasure_queue WHERE account_id=?",
      missingActor.accountId,
    );
    assert.equal(recovered.closed_at, missingQueue.closed_at);
    assert.equal(recovered.erased_at, null);
    assert.deepEqual(
      await rows(db, "SELECT * FROM public_account_erasure_queue ORDER BY account_id"),
      queueBefore,
    );
    assert.deepEqual(await readReceipt(), closedOnly);
    assert.deepEqual(await shared(db), usage);
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", protectedActor.accountId))
        .active,
      1,
    );
    assert.deepEqual(
      await reconcileWorkspaceClosurePage(db, receipts, { ...repairPlan, limit: 5 }),
      { status: "reconciled", confirmed: 2, pending: 0, next: null },
    );
    console.log(
      "PASS bounded Workspace closure receipt recovery: missed acknowledgement, frozen/wrong incarnation refusal, exact immutable closure only, zero-project accounts and shared quota preserved",
    );
    const interruptedActor = await seed(db, 23);
    assert.equal(
      await closeWorkspacePublicAccountResult(
        db,
        closureContext(interruptedActor),
        { ...emptyReceipt, recordClosed: async () => false },
        erasureManifest,
      ),
      "closed_pending_confirmation",
    );
    let frozeMidPage = false;
    const interruptedLedger = {
      prepare(sql) {
        const statement = receipts.prepare(sql);
        if (!sql.includes("INSERT INTO workspace_closure_receipts")) return statement;
        return {
          bind(...args) {
            const bound = statement.bind(...args);
            return {
              async run() {
                const result = await bound.run();
                await execute(db, "UPDATE deployment_identity SET restore_ready=0");
                frozeMidPage = true;
                return result;
              },
            };
          },
        };
      },
    };
    assert.deepEqual(
      await reconcileWorkspaceClosurePage(db, interruptedLedger, { ...repairPlan, limit: 5 }),
      { status: "unconfirmed", confirmed: 0, pending: 3, next: null },
    );
    assert.equal(frozeMidPage, true);
    assert.equal(
      (await one(db, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
        .restore_ready,
      0,
    );
    assert.ok(
      await one(
        receipts,
        "SELECT closed_at FROM workspace_closure_receipts WHERE account_id=?",
        interruptedActor.accountId,
      ),
    );
    await execute(db, "UPDATE deployment_identity SET restore_ready=1");
    assert.deepEqual(
      await reconcileWorkspaceClosurePage(db, receipts, { ...repairPlan, limit: 5 }),
      { status: "reconciled", confirmed: 3, pending: 0, next: null },
    );
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS interrupted closure reconciliation retains committed receipt but refuses complete page on source freeze; explicit isolated retry confirms",
    );
    const missingCutActor = await seed(db, 24);
    assert.equal(
      await closeWorkspacePublicAccountResult(
        db,
        closureContext(missingCutActor),
        { ...emptyReceipt, recordClosed: async () => false },
        erasureManifest,
      ),
      "closed_pending_confirmation",
    );
    const cutFreeze = {
      mode: "test",
      sourceId: emptySourceId,
      incarnation: emptyIncarnation,
      isolated: true,
      exclusiveOperator: true,
    };
    assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), { status: "frozen" });
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: false,
      reason: "receipt_coverage",
    });
    // Reopen only disposable isolated fixture to reconcile before freezing again.
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
    await execute(db, "UPDATE deployment_identity SET restore_ready=1 WHERE singleton=1");
    assert.deepEqual(
      await reconcileWorkspaceClosurePage(db, receipts, { ...repairPlan, limit: 5 }),
      { status: "reconciled", confirmed: 4, pending: 0, next: null },
    );
    assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), { status: "frozen" });
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: true,
      closed: 4,
      erased: 0,
    });
    const unqueued = uid();
    await execute(
      db,
      "INSERT INTO auth_accounts VALUES(?,?,?,0)",
      unqueued,
      "https://accounts.google.com",
      "synthetic-unqueued",
    );
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: false,
      reason: "source_inventory",
    });
    await execute(db, "DELETE FROM auth_accounts WHERE id=?", unqueued);
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: true,
      closed: 4,
      erased: 0,
    });
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS before-backup source/independent cut detects missing zero-project receipt or unqueued inactive identity; complete only after exact reconciliation and freeze",
    );
    // Test exact inventory cap through genuine closure writes, not fabricated
    // account/receipt rows. Reopening markers is confined to this disposable fixture.
    async function extendCut(first, last) {
      await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1");
      await execute(db, "UPDATE deployment_identity SET restore_ready=1 WHERE singleton=1");
      for (let n = first; n <= last; n++) {
        const extra = await seed(db, n);
        assert.equal(
          await closeWorkspacePublicAccountResult(
            db,
            closureContext(extra),
            emptyReceipt,
            erasureManifest,
          ),
          "closed",
        );
      }
      assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), {
        status: "frozen",
      });
    }
    await extendCut(25, 45);
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: true,
      closed: 25,
      erased: 0,
    });
    await extendCut(46, 46);
    const q26 = await rows(db, "SELECT * FROM public_account_erasure_queue ORDER BY account_id");
    const r26 = await rows(
      receipts,
      "SELECT * FROM workspace_closure_receipts ORDER BY account_id",
    );
    assert.equal(q26.length, 26);
    assert.equal(r26.length, 26);
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, repairPlan), {
      status: "frozen",
      complete: false,
      reason: "source_or_ledger",
    });
    assert.deepEqual(
      await rows(db, "SELECT * FROM public_account_erasure_queue ORDER BY account_id"),
      q26,
    );
    assert.deepEqual(
      await rows(receipts, "SELECT * FROM workspace_closure_receipts ORDER BY account_id"),
      r26,
    );
    assert.equal(
      (await one(db, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
        .restore_ready,
      0,
    );
    assert.equal(
      (await one(receipts, "SELECT frozen FROM workspace_lifecycle_control WHERE singleton=1"))
        .frozen,
      1,
    );
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS exact 25-closure frozen inventory accepted; 26th closure refuses complete cut without deleting, thawing, or changing shared quota",
    );
    const pagePlan = { ...repairPlan, maxPages: 2 };
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, pagePlan), {
      status: "frozen",
      complete: true,
      closed: 26,
      erased: 0,
    });
    for (const maxPages of [0, 11, 1.5, "2"])
      assert.deepEqual(
        await verifySourceClosureReceiptCut(db, receipts, { ...repairPlan, maxPages }),
        { status: "frozen", complete: false, reason: "input" },
      );
    let batches = 0;
    const interruptedCutLedger = {
      prepare: receipts.prepare.bind(receipts),
      async batch(statements) {
        const result = await receipts.batch(statements);
        if (++batches === 1)
          await execute(
            receipts,
            "UPDATE workspace_lifecycle_control SET frozen=0 WHERE singleton=1",
          );
        return result;
      },
    };
    assert.deepEqual(await verifySourceClosureReceiptCut(db, interruptedCutLedger, pagePlan), {
      status: "frozen",
      complete: false,
      reason: "source_or_ledger",
    });
    assert.equal(batches, 2);
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=1 WHERE singleton=1");
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, pagePlan), {
      status: "frozen",
      complete: true,
      closed: 26,
      erased: 0,
    });
    assert.deepEqual(
      await rows(db, "SELECT * FROM public_account_erasure_queue ORDER BY account_id"),
      q26,
    );
    assert.deepEqual(
      await rows(receipts, "SELECT * FROM workspace_closure_receipts ORDER BY account_id"),
      r26,
    );
    assert.deepEqual(await shared(db), usage);
    console.log(
      "PASS explicit two-page 26-owner receipt cut; invalid bounds or ledger thaw between pages fail closed; both inventories and shared quota unchanged",
    );
    // All of the following writes affect only the disposable synthetic stores.
    await execute(db, "UPDATE deployment_identity SET restore_ready=1");
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0");
    const closePlan = { ...manualPlan, isolatedFixture: true, exclusiveOperator: true };
    let claimed = 0;
    const manualCustody = {
      verifyCase: async () => exactCase,
      claimCase: async (c) => {
        assert.equal(c.caseId, caseId);
        assert.equal(c.accountId, manualActor.accountId);
        assert.equal(c.subject, manualActor.subject);
        claimed++;
        return claimed === 1;
      },
    };
    assert.deepEqual(
      await closeManualWorkspaceFixture(
        db,
        receipts,
        { ...closePlan, isolatedFixture: false },
        manualCustody,
      ),
      { status: "refused" },
    );
    assert.equal(claimed, 0);
    assert.deepEqual(
      await closeManualWorkspaceFixture(db, receipts, closePlan, {
        ...manualCustody,
        claimCase: async () => {
          throw Error("uncertain custody");
        },
      }),
      { status: "case_unconfirmed" },
    );
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", manualActor.accountId)).active,
      1,
    );
    assert.deepEqual(await closeManualWorkspaceFixture(db, receipts, closePlan, manualCustody), {
      status: "closed",
    });
    assert.equal(claimed, 1);
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", manualActor.accountId)).active,
      0,
    );
    assert.equal(
      (
        await one(
          db,
          "SELECT revoked FROM auth_account_sessions WHERE account_id=?",
          manualActor.accountId,
        )
      ).revoked,
      1,
    );
    const manualQueue = await one(
      db,
      "SELECT * FROM public_account_erasure_queue WHERE account_id=?",
      manualActor.accountId,
    );
    const manualReceipt = await one(
      receipts,
      "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
      manualActor.accountId,
    );
    assert.equal(manualReceipt.closed_at, manualQueue.closed_at);
    assert.equal(manualReceipt.erased_at, null);
    assert.deepEqual(await closeManualWorkspaceFixture(db, receipts, closePlan, manualCustody), {
      status: "refused",
    });
    assert.equal(claimed, 1);
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", protectedActor.accountId))
        .active,
      1,
    );
    assert.deepEqual(await shared(db), usage);
    assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), { status: "frozen" });
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, pagePlan), {
      status: "frozen",
      complete: true,
      closed: 27,
      erased: 0,
    });
    console.log(
      "PASS isolated manual close-only fixture: trusted case consumed once, uncertain claim writes nothing, exact actor revoked, immutable receipt, protected owner and quota preserved; 27-owner cut reconciles",
    );
    await execute(db, "UPDATE deployment_identity SET restore_ready=1");
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0");
    const lostActor = await seed(db, 61),
      ackActor = await seed(db, 62);
    const caseFor = (a) => ({
      ...exactCase,
      caseId: uid(),
      accountId: a.accountId,
      subject: a.subject,
    });
    const lostCase = caseFor(lostActor),
      ackCase = caseFor(ackActor);
    const casePort = (c) => ({
      verifyCase: async () => c,
      claimCase: async (x) => {
        assert.equal(x.accountId, c.accountId);
        assert.equal(x.caseId, c.caseId);
        return true;
      },
    });
    const sourceLost = {
      prepare(statement) {
        const p = db.prepare(statement);
        if (!statement.startsWith("INSERT INTO public_account_closure_write")) return p;
        return {
          bind(...args) {
            return {
              async all() {
                await p.bind(...args).all();
                throw Error("lost source ack");
              },
            };
          },
        };
      },
    };
    assert.deepEqual(
      await closeManualWorkspaceFixture(
        sourceLost,
        receipts,
        { ...closePlan, caseId: lostCase.caseId },
        casePort(lostCase),
      ),
      { status: "source_unconfirmed" },
    );
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", lostActor.accountId)).active,
      0,
    );
    assert.equal(
      await one(
        receipts,
        "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
        lostActor.accountId,
      ),
      null,
    );
    let cursor = "",
      pages = 0;
    do {
      const result = await reconcileWorkspaceClosurePage(db, receipts, {
        ...repairPlan,
        limit: 5,
        after: cursor,
      });
      assert.equal(result.status, "reconciled");
      assert.equal(result.pending, 0);
      cursor = result.next;
      pages++;
      assert.ok(pages <= 7);
    } while (cursor);
    const repaired = await one(
      receipts,
      "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
      lostActor.accountId,
    );
    assert.equal(
      repaired.closed_at,
      (
        await one(
          db,
          "SELECT closed_at FROM public_account_erasure_queue WHERE account_id=?",
          lostActor.accountId,
        )
      ).closed_at,
    );
    const receiptLost = {
      batch: receipts.batch.bind(receipts),
      prepare(statement) {
        const p = receipts.prepare(statement);
        if (!statement.startsWith("INSERT INTO workspace_closure_receipts")) return p;
        return {
          bind(...args) {
            return {
              async run() {
                await p.bind(...args).run();
                throw Error("lost receipt ack");
              },
            };
          },
        };
      },
    };
    assert.deepEqual(
      await closeManualWorkspaceFixture(
        db,
        receiptLost,
        { ...closePlan, caseId: ackCase.caseId },
        casePort(ackCase),
      ),
      { status: "closed" },
    );
    const confirmedReceipt = await one(
      receipts,
      "SELECT * FROM workspace_closure_receipts WHERE account_id=?",
      ackActor.accountId,
    );
    assert.equal(
      confirmedReceipt.closed_at,
      (
        await one(
          db,
          "SELECT closed_at FROM public_account_erasure_queue WHERE account_id=?",
          ackActor.accountId,
        )
      ).closed_at,
    );
    assert.deepEqual(await shared(db), usage);
    assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), { status: "frozen" });
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, pagePlan), {
      status: "frozen",
      complete: true,
      closed: 29,
      erased: 0,
    });
    console.log(
      "PASS manual case lost source acknowledgment reconciles without re-close; lost independent receipt acknowledgment readback confirms exact commit; 29-owner cut reconciles",
    );
    // Simulate a broken exclusive-operator assumption after receipt commit.
    // A receipt is insufficient when final source or ledger proof has drifted.
    await execute(db, "UPDATE deployment_identity SET restore_ready=1");
    await execute(receipts, "UPDATE workspace_lifecycle_control SET frozen=0");
    for (const [n, drift] of [
      [63, async () => execute(db, "UPDATE deployment_identity SET restore_ready=0")],
      [64, async () => execute(receipts, "CREATE TABLE manual_fixture_drift(id INTEGER)")],
    ]) {
      const driftActor = await seed(db, n);
      const driftCase = caseFor(driftActor);
      let receiptWrites = 0;
      const driftLedger = {
        batch: receipts.batch.bind(receipts),
        prepare(statement) {
          const p = receipts.prepare(statement);
          if (!statement.startsWith("INSERT INTO workspace_closure_receipts")) return p;
          return {
            bind(...args) {
              return {
                async run() {
                  const result = await p.bind(...args).run();
                  receiptWrites++;
                  await drift();
                  return result;
                },
              };
            },
          };
        },
      };
      assert.deepEqual(
        await closeManualWorkspaceFixture(
          db,
          driftLedger,
          { ...closePlan, caseId: driftCase.caseId },
          casePort(driftCase),
        ),
        { status: "closed_pending_confirmation" },
      );
      assert.equal(receiptWrites, 1);
      assert.equal(
        (await one(db, "SELECT active FROM auth_accounts WHERE id=?", driftActor.accountId)).active,
        0,
      );
      assert.equal(
        (
          await one(
            receipts,
            "SELECT closed_at FROM workspace_closure_receipts WHERE account_id=?",
            driftActor.accountId,
          )
        ).closed_at,
        (
          await one(
            db,
            "SELECT closed_at FROM public_account_erasure_queue WHERE account_id=?",
            driftActor.accountId,
          )
        ).closed_at,
      );
      if (n === 63) {
        assert.equal(
          (await one(db, "SELECT restore_ready FROM deployment_identity")).restore_ready,
          0,
        );
        await execute(db, "UPDATE deployment_identity SET restore_ready=1");
      } else {
        await execute(receipts, "DROP TABLE manual_fixture_drift");
      }
    }
    assert.equal(
      (await one(db, "SELECT active FROM auth_accounts WHERE id=?", protectedActor.accountId))
        .active,
      1,
    );
    assert.deepEqual(await shared(db), usage);
    assert.deepEqual(await freezeWorkspaceLifecycle(db, receipts, cutFreeze), { status: "frozen" });
    assert.deepEqual(await verifySourceClosureReceiptCut(db, receipts, pagePlan), {
      status: "frozen",
      complete: true,
      closed: 31,
      erased: 0,
    });
    console.log(
      "PASS manual close acknowledgment refuses final source freeze and ledger DDL drift after receipt commit; does not erase, retry, or change shared quota",
    );
  } finally {
    await Promise.all([emptySourceRuntime.dispose(), emptyLedgerRuntime.dispose()]);
  }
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
