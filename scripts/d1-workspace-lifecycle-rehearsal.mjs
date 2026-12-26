// Disposable local integration rehearsal; not an operator runbook or migration.
// Keep the source and independent closure ledger separate; no real identities,
// hosted D1, provider calls, production flags, or unfreeze of a restored source.
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { digestToken } from "../src/auth/session.mjs";
import {
  closePublicAccountResult,
  eraseClosedPublicAccounts,
  readErasureBacklog,
} from "../src/auth/public-account-closure.mjs";
import { createClosureRestoreLedger } from "../src/auth/closure-restore-ledger.mjs";
import {
  reapplyRestoredClosures,
  verifyRestoreCoverage,
} from "../src/auth/closure-restore-executor.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import {
  checkWorkspaceAccounting,
  checkWorkspacePointers,
} from "../src/workspace/accounting-reconcile.mjs";
import {
  captureRevisionEvidence,
  verifyRevisionEvidence,
} from "../src/workspace/restore-evidence.mjs";
import {
  reserveFreeOperation,
  claimFreeDispatch,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
import { readFreeQuota } from "../src/free-quota-projection.mjs";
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
const sourcePath = join(root, "source"),
  snapshotPath = join(root, "snapshot"),
  restoredPath = join(root, "restored");
let sourceRuntime = start("source", sourcePath, "source-db");
const ledgerRuntime = start("ledger", join(root, "ledger"), "ledger-db");
let restoredRuntime;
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
async function ownerAbsent(db, id) {
  const scoped = [
    ["auth_accounts", "id"],
    ["auth_account_sessions", "account_id"],
    ["auth_google_profiles", "account_id"],
    ["public_account_erasure_queue", "account_id"],
    ["account_operations", "account_id"],
    ["workspace_projects", "owner"],
    ["workspace_operations", "owner"],
    ["workspace_revisions", "owner"],
    ["workspace_draft_operations", "owner"],
  ];
  for (const [table, key] of scoped)
    assert.equal(
      (await one(db, "SELECT COUNT(*) AS n FROM " + table + " WHERE " + key + "=?", id)).n,
      0,
    );
  assert.equal(
    (
      await one(
        db,
        "SELECT COUNT(*) AS n FROM workspace_revision_usage WHERE scope='account' AND scope_id=?",
        id,
      )
    ).n,
    0,
  );
}
try {
  let source = await sourceRuntime.getD1Database("DB");
  const ledger = await ledgerRuntime.getD1Database("DB");
  for (const name of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0012_public_google_oauth.sql",
  ])
    await schema(source, "migrations/" + name);
  await schema(ledger, "ledger-migrations/0001_closure_ledger.sql");
  await execute(source, "INSERT INTO deployment_identity VALUES (1,?,1)", expectedSourceId);
  await execute(ledger, "INSERT INTO closure_lifecycle_control VALUES (1,?,0)", expectedSourceId);
  let receipt = createClosureRestoreLedger({ source, ledger, expectedSourceId });
  // Existing lifecycle works before introducing any new dependencies.
  const control = await seed(source, 3);
  assert.equal(await closePublicAccountResult(source, closureContext(control), receipt), "closed");
  await execute(
    source,
    "UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1 WHERE account_id=?",
    control.accountId,
  );
  assert.equal(await eraseClosedPublicAccounts(source, receipt), true);
  assert.equal(
    (await one(source, "SELECT COUNT(*) AS n FROM auth_accounts WHERE id=?", control.accountId)).n,
    0,
  );
  assert.ok(
    (
      await one(
        ledger,
        "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
        control.accountId,
      )
    ).erased_at,
  );
  console.log(
    "PASS existing closure + separate receipt + due hard erasure before candidate tables",
  );

  // Add proposed tables ONLY to the disposable source.
  await source.batch([...workspaceSchema, ...sectionRevisionSchema].map((q) => source.prepare(q)));
  await schema(source, "tests/fixtures/canonical-free-account-usage.sql");
  const A = await seed(source, 1),
    B = await seed(source, 2);
  const savedA = await saveProject(source, A),
    savedB = await saveProject(source, B);
  await operation(source, A, "finished");
  await operation(source, B, "finished");
  const uncertain = await operation(source, A, "unknown");
  const expectedB = await captureRevisionEvidence(source, { ...mode, owner: B.accountId });
  assert.equal(expectedB.status, "captured");
  const beforeShared = await shared(source);
  const beforeOps = await allOps(source);
  // Exact current lifecycle refuses even an owner without workspace data.
  const empty = await seed(source, 4);
  for (const actor of [A, empty]) {
    assert.equal(
      await closePublicAccountResult(source, closureContext(actor), receipt),
      "not_closed",
    );
    assert.equal(
      (await one(source, "SELECT active FROM auth_accounts WHERE id=?", actor.accountId)).active,
      1,
    );
    assert.equal(
      await one(
        ledger,
        "SELECT account_id FROM closure_restore_ledger WHERE account_id=?",
        actor.accountId,
      ),
      null,
    );
  }
  console.log(
    "BLOCKER exact closure refuses linked owners once candidate tables exist (including empty owner)",
  );
  // Physically copy a stopped local source, independent receipt DB stays live.
  await sourceRuntime.dispose();
  sourceRuntime = null;
  await cp(sourcePath, snapshotPath, { recursive: true });
  sourceRuntime = start("source-reopen", sourcePath, "source-db");
  source = await sourceRuntime.getD1Database("DB");
  receipt = createClosureRestoreLedger({ source, ledger, expectedSourceId });
  assert.deepEqual(await allOps(source), beforeOps);
  assert.deepEqual(await shared(source), beforeShared);
  assert.deepEqual(
    await verifyRevisionEvidence(source, { ...mode, owner: B.accountId, expected: expectedB }),
    { status: "consistent" },
  );
  console.log(
    "PASS stopped source restart retains exact ledger, counters, survivor revision evidence",
  );

  // Fixture-only negative control: bypass existing broad dependency guard
  // to rehearse the required storage transaction, not a callable product path.
  await execute(source, "INSERT INTO public_account_closure_write VALUES (?)", A.accountId);
  assert.equal(await receipt.recordClosed(A.accountId), true);
  await execute(
    source,
    "UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1 WHERE account_id=?",
    A.accountId,
  );
  assert.equal(await eraseClosedPublicAccounts(source, receipt), true);
  assert.equal((await readErasureBacklog(source)).due, 1);
  assert.equal(
    (await one(source, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
    0,
  );
  const pendingSnapshot = await allOps(source);
  const cleanup = () =>
    source.batch([
      sql(
        source,
        "INSERT INTO account_operations_cleanup VALUES (?,?)",
        "account:" + A.accountId,
        Date.now(),
      ),
      sql(source, "DELETE FROM account_operations WHERE account_id=?", A.accountId),
      sql(source, "DELETE FROM workspace_projects WHERE owner=?", A.accountId),
      sql(source, "INSERT INTO public_account_erasure_write VALUES (?)", A.accountId),
      sql(source, "DELETE FROM account_operations_cleanup WHERE scope=?", "account:" + A.accountId),
    ]);
  await assert.rejects(cleanup);
  assert.deepEqual(await allOps(source), pendingSnapshot);
  assert.deepEqual(await shared(source), beforeShared);
  assert.equal((await one(source, "SELECT COUNT(*) AS n FROM account_operations_cleanup")).n, 0);
  assert.equal(
    (await one(source, "SELECT draft_version FROM workspace_projects WHERE id=?", savedA.projectId))
      .draft_version,
    2,
  );
  assert.equal((await readErasureBacklog(source)).due, 1);
  console.log(
    "PASS unresolved ledger prevents entire provisional cleanup; exact prior rows, grants, draft and shared charge unchanged",
  );
  // Authoritative synthetic dispatcher result—not settlement inferred from timeout.
  assert.equal((await settleFreeDispatch(source, uncertain, "failed_counted")).status, "settled");
  await cleanup();
  await ownerAbsent(source, A.accountId);
  assert.equal(await receipt.recordErased(A.accountId), true);
  assert.deepEqual(await shared(source), beforeShared);
  assert.deepEqual(
    await verifyRevisionEvidence(source, { ...mode, owner: B.accountId, expected: expectedB }),
    { status: "consistent" },
  );
  assert.deepEqual(await checkWorkspaceAccounting(source, mode), { status: "consistent" });
  assert.deepEqual(await checkWorkspacePointers(source, mode), { status: "consistent" });
  assert.equal(
    (await one(source, "SELECT draft_version FROM workspace_projects WHERE id=?", savedB.projectId))
      .draft_version,
    2,
  );
  assert.deepEqual(await rows(source, "PRAGMA foreign_key_check"), []);
  console.log(
    "PASS terminal-only provisional cleanup and independent receipt; survivor exact, shared budget never refunded",
  );

  // Older physical local snapshot really resurrects an erased account. Never
  // route traffic to this target. The independent ledger remains current.
  await execute(ledger, "UPDATE closure_lifecycle_control SET frozen=1 WHERE singleton=1");
  await cp(snapshotPath, restoredPath, { recursive: true });
  restoredRuntime = start("restored", restoredPath, "source-db");
  const restored = await restoredRuntime.getD1Database("DB");
  assert.equal(
    (await one(restored, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
    1,
  );
  assert.deepEqual(await allOps(restored), beforeOps);
  assert.deepEqual(await shared(restored), beforeShared);
  const results = await reapplyRestoredClosures({ source: restored, ledger, expectedSourceId });
  assert.equal(results.dependencies, "blocked");
  assert.equal(results.reclosed, 1);
  assert.equal(results.absent, 1);
  const coverage = await verifyRestoreCoverage({ source: restored, ledger, expectedSourceId });
  assert.equal(coverage.ready, false);
  assert.equal(coverage.dependencies, "blocked");
  assert.equal(
    (await one(restored, "SELECT restore_ready FROM deployment_identity WHERE singleton=1"))
      .restore_ready,
    0,
  );
  assert.equal(
    (await one(restored, "SELECT active FROM auth_accounts WHERE id=?", A.accountId)).active,
    0,
  );
  assert.deepEqual(
    await readFreeQuota(restored, { accountId: A.accountId, sessionDigest: A.sessionDigest }),
    { status: "unknown" },
  );
  assert.deepEqual(
    await verifyRevisionEvidence(restored, { ...mode, owner: B.accountId, expected: expectedB }),
    { status: "consistent" },
  );
  assert.deepEqual(await checkWorkspaceAccounting(restored, mode), { status: "consistent" });
  assert.deepEqual(await checkWorkspacePointers(restored, mode), { status: "consistent" });
  assert.deepEqual(await rows(restored, "PRAGMA foreign_key_check"), []);
  console.log(
    "PASS physical local older restore re-closes erased owner, preserves survivor and charges; actual coverage refuses unfreeze with new dependencies",
  );
} finally {
  await Promise.allSettled([
    sourceRuntime?.dispose(),
    restoredRuntime?.dispose(),
    ledgerRuntime.dispose(),
  ]);
  await rm(root, { recursive: true, force: true });
}
