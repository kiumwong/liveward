// Disposable local integration rehearsal; not an operator runbook or migration.
// Keep the source and independent closure ledger separate; no real identities,
// hosted D1, provider calls, production flags, or unfreeze of a restored source.
import assert from "node:assert/strict";
import {
  eraseWorkspaceClosedAccount,
  workspaceErasureCandidateSchema,
} from "./lib/workspace-erasure-candidate.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
const sourceRuntime = start("source", join(root, "source"), "source-db");
const ledgerRuntime = start("ledger", join(root, "ledger"), "ledger-db");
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
  const source = await sourceRuntime.getD1Database("DB");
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
  const receipt = createClosureRestoreLedger({ source, ledger, expectedSourceId });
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
  const manifest = await rows(
    reference,
    `SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL
      AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_' ORDER BY type,name`,
  );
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
        "SELECT account_id FROM closure_restore_ledger WHERE account_id=?",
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
    "SELECT closed_at,erased_at FROM closure_restore_ledger WHERE account_id=?",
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
    await db.batch(workspaceErasureCandidateSchema.map((q) => db.prepare(q)));
  const erasureManifest = await rows(
    reference,
    `SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL
      AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_' ORDER BY type,name`,
  );
  const candidate = {
    mode: "test",
    accountId: A.accountId,
    closedAt: independent.closed_at,
    protectedSubject: closureContext(A).protectedSubject,
  };
  const erase = (db = source, ack = receipt, ctx = candidate, pin = erasureManifest) =>
    eraseWorkspaceClosedAccount(db, ctx, ack, pin);
  const marker = () =>
    one(
      source,
      "SELECT committed_at FROM workspace_erasure_receipts WHERE account_id=?",
      A.accountId,
    );
  assert.equal(await erase(source, receipt, { ...candidate, mode: "public" }), "blocked");
  assert.equal(await erase(source, receipt, candidate, preErasureManifest), "blocked");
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
  assert.equal((await settleFreeDispatch(source, uncertain, "failed_counted")).status, "settled");
  // Drop the destructive write reply after D1 commits, then withhold the
  // independent receipt write once. Retry must query the source marker only.
  let writes = 0,
    acks = 0,
    closes = 0;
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
    expectedSourceId,
    isEnabled: () => receipt.isEnabled(),
    async recordClosed(id) {
      closes++;
      return receipt.recordClosed(id);
    },
    async recordErased(id) {
      acks++;
      return acks === 1 ? false : receipt.recordErased(id);
    },
  };
  assert.equal(await erase(adapter, fakeReceipt), "receipt_pending");
  assert.ok((await marker())?.committed_at);
  assert.equal(
    (
      await one(
        ledger,
        "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
        A.accountId,
      )
    ).erased_at,
    null,
  );
  assert.equal(await erase(adapter, fakeReceipt), "erased");
  const recorded = (
    await one(
      ledger,
      "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
      A.accountId,
    )
  ).erased_at;
  assert.ok(recorded);
  assert.equal(await erase(adapter, fakeReceipt), "erased");
  assert.equal(
    (
      await one(
        ledger,
        "SELECT erased_at FROM closure_restore_ledger WHERE account_id=?",
        A.accountId,
      )
    ).erased_at,
    recorded,
  );
  assert.deepEqual([writes, closes, acks], [1, 1, 3]);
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
    "PASS terminal erasure candidate: unresolved retained; committed source write recovered without repeating delete; exact survivor and shared quota retained",
  );
} finally {
  await Promise.all([sourceRuntime.dispose(), ledgerRuntime.dispose(), referenceRuntime.dispose()]);
  await rm(root, { recursive: true, force: true });
}
