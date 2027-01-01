// Operator-only candidate. Never import into the serving worker or cron.
// This proposed DDL is not a numbered migration and is not applied remotely.
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import { reviewedMetadataSchema } from "./workspace-metadata-schema.mjs";

// Independently pinned to the approved ready-source incarnation. The same
// shape is initialized separately in source and independent receipt DBs.
export const workspaceErasureAuthoritySchema = `CREATE TABLE workspace_erasure_authority (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    incarnation TEXT NOT NULL,
    protected_account_id TEXT NOT NULL CHECK(length(protected_account_id)=36)
  ) STRICT`;

export const workspaceErasureCandidateSchema = [
  workspaceErasureAuthoritySchema,
  `CREATE TABLE workspace_erasure_receipts (
    account_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    incarnation TEXT,
    restore_run_id TEXT,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    committed_at INTEGER NOT NULL CHECK(committed_at>=closed_at),
    CHECK ((incarnation IS NULL) <> (restore_run_id IS NULL))
  ) STRICT`,
  `CREATE TRIGGER workspace_erasure_evidence_immutable BEFORE UPDATE ON workspace_erasure_receipts
    BEGIN SELECT RAISE(ABORT,'workspace erasure evidence is immutable'); END`,
  `CREATE TRIGGER workspace_erasure_source_guard BEFORE INSERT ON workspace_erasure_receipts BEGIN
    SELECT RAISE(ABORT,'workspace erasure source prerequisites not met')
    WHERE NEW.committed_at<>unixepoch() OR NOT EXISTS (
      SELECT 1 FROM deployment_identity d
      JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
      JOIN auth_accounts a ON a.id=NEW.account_id
      JOIN public_account_erasure_queue q ON q.account_id=a.id
      WHERE d.singleton=1 AND d.id=NEW.source_id
        AND a.id<>h.protected_account_id AND a.active=0 AND a.issuer='https://accounts.google.com'
        AND q.closed_at=NEW.closed_at
        AND (
          (NEW.incarnation=h.incarnation AND NEW.restore_run_id IS NULL
             AND d.restore_ready=1 AND q.eligible_at<=unixepoch() AND q.retry_after<=unixepoch())
          OR (NEW.incarnation IS NULL AND d.restore_ready=0 AND EXISTS (
             SELECT 1 FROM workspace_restore_run r JOIN workspace_restore_receipts c ON c.run_id=r.run_id
             WHERE r.singleton=1 AND r.source_id=d.id AND r.run_id=NEW.restore_run_id
               AND c.account_id=a.id AND c.closed_at=NEW.closed_at AND c.erased_at IS NOT NULL))
        )
        AND NOT EXISTS (SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id
          AND (s.revoked<>1 OR NOT EXISTS (
            SELECT 1 FROM public_oauth_session_links l JOIN public_oauth_flows f ON f.state_digest=l.state_digest
            WHERE l.digest=s.digest AND f.phase=3 AND f.verifier='' AND f.nonce='')))
        AND NOT EXISTS (SELECT 1 FROM account_operations o WHERE o.account_id=a.id
          AND o.state IN ('reserved','dispatched','unknown'))
    );
  END`,
  `CREATE TRIGGER workspace_erasure_commit AFTER INSERT ON workspace_erasure_receipts BEGIN
    INSERT INTO account_operations_cleanup(scope,created_at)
      VALUES ('account:'||NEW.account_id,NEW.committed_at*1000);
    DELETE FROM account_operations WHERE account_id=NEW.account_id;
    DELETE FROM workspace_projects WHERE owner=NEW.account_id;
    INSERT INTO public_account_erasure_write(account_id) VALUES (NEW.account_id);
    DELETE FROM account_operations_cleanup WHERE scope='account:'||NEW.account_id;
    SELECT RAISE(ABORT,'workspace erasure incomplete') WHERE
      EXISTS (SELECT 1 FROM auth_accounts WHERE id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM auth_account_sessions WHERE account_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM public_account_erasure_queue WHERE account_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_projects WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_revisions WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_operations WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_draft_operations WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_revision_usage WHERE scope='account' AND scope_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM account_operations WHERE account_id=NEW.account_id);
  END`,
  `CREATE TRIGGER workspace_erasure_project_cleanup_guard AFTER DELETE ON workspace_projects
    WHEN EXISTS (SELECT 1 FROM account_operations_cleanup WHERE scope='account:'||OLD.owner)
    BEGIN
      SELECT RAISE(ABORT,'workspace project accounting remains') WHERE
        EXISTS (SELECT 1 FROM workspace_revision_usage WHERE scope='project' AND scope_id=OLD.id);
    END`,
];

const active = `AND NOT EXISTS (SELECT 1 FROM account_operations o
  WHERE o.account_id=q.account_id AND o.state IN ('reserved','dispatched','unknown'))`;
const ready = `EXISTS (SELECT 1 FROM deployment_identity
  WHERE singleton=1 AND id=?2 AND restore_ready=1)
 AND EXISTS(SELECT 1 FROM workspace_erasure_authority
   WHERE singleton=1 AND source_id=?2 AND incarnation=?6 AND protected_account_id<>?1)`;
const attempt = `
 INSERT INTO workspace_erasure_receipts(account_id,source_id,incarnation,closed_at,committed_at)
 SELECT q.account_id,?2,?6,q.closed_at,unixepoch()
 FROM public_account_erasure_queue q JOIN auth_accounts a ON a.id=q.account_id
 WHERE q.account_id=?1 AND q.closed_at=?3 AND q.closed_at<=unixepoch()
   AND q.eligible_at<=unixepoch() AND q.retry_after<=unixepoch()
   AND a.active=0 AND a.issuer='https://accounts.google.com'
   AND a.subject<>?4 AND ${ready} ${active}
   AND NOT EXISTS (SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id
     AND (s.revoked<>1 OR NOT EXISTS (
       SELECT 1 FROM public_oauth_session_links p WHERE p.digest=s.digest)))
   ${workspaceLifecycleSchemaFence}
 RETURNING account_id`;
const committedEvidence = (metadata) => `SELECT committed_at FROM workspace_erasure_receipts r
  WHERE r.account_id=?1 AND r.source_id=?2 AND r.closed_at=?3
    AND r.incarnation=?6 AND r.restore_run_id IS NULL AND r.committed_at<=unixepoch() AND ${ready}
    AND length(?4)>0
    AND NOT EXISTS(SELECT 1 FROM auth_accounts a WHERE a.id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM auth_account_sessions a WHERE a.account_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM public_account_erasure_queue q WHERE q.account_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_projects p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_operations p WHERE p.owner=r.account_id)
    ${metadata ? "AND NOT EXISTS(SELECT 1 FROM workspace_metadata_operations p WHERE p.owner=r.account_id)" : ""}
    AND NOT EXISTS(SELECT 1 FROM workspace_draft_operations p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_revisions p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_revision_usage u WHERE u.scope='account' AND u.scope_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM account_operations o WHERE o.account_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM account_operations_cleanup WHERE scope='account:'||r.account_id)
    ${workspaceLifecycleSchemaFence}`;

const independentReady = `EXISTS (
  SELECT 1 FROM workspace_lifecycle_control c
  JOIN workspace_erasure_authority a ON a.singleton=1 AND a.source_id=c.source_id
  WHERE c.singleton=1 AND c.frozen=0 AND c.source_id=?2 AND a.incarnation=?4 AND a.protected_account_id<>?1)`;
const independentRead = `SELECT erased_at FROM workspace_closure_receipts
  WHERE account_id=?1 AND closed_at=?3 AND ${independentReady}`;
const independentSet = `UPDATE workspace_closure_receipts SET erased_at=?5
  WHERE account_id=?1 AND closed_at=?3 AND erased_at IS NULL AND ?5>=closed_at
    AND ${independentReady} RETURNING erased_at`;

export async function eraseWorkspaceClosedAccount(db, context, ledger, reviewedSchema) {
  return eraseOrReconcile(db, context, ledger, reviewedSchema, false);
}
// Strict acknowledgement-recovery entry point: no destructive attempt, even
// when the account is due, closed and otherwise eligible for erasure.
export async function reconcileWorkspaceErasureReceipt(db, context, ledger, reviewedSchema) {
  return eraseOrReconcile(db, context, ledger, reviewedSchema, true);
}
async function eraseOrReconcile(db, context, ledger, reviewedSchema, reconcileOnly) {
  const { accountId, closedAt, protectedSubject, mode, sourceId, incarnation } = context ?? {};
  if (
    mode !== "test" ||
    !db ||
    !ledger ||
    db === ledger ||
    !sourceIdValid(accountId) ||
    !sourceIdValid(sourceId) ||
    !sourceIdValid(incarnation) ||
    !Number.isSafeInteger(closedAt) ||
    closedAt < 1 ||
    typeof protectedSubject !== "string" ||
    !protectedSubject
  )
    return "blocked";
  const manifest = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (!manifest) return "blocked";
  const rows = JSON.parse(manifest);
  const metadata = reviewedMetadataSchema(rows);
  if (metadata === null) return "blocked";
  const definitions = new Set(rows.map((row) => row.sql));
  if (!workspaceErasureCandidateSchema.every((sql) => definitions.has(sql))) return "blocked";
  // Separate trusted manifest/identity from target-controlled rows. Neither
  // the old auth-only reconciliation nor frozen replay can confirm this write.
  const src = [accountId, sourceId, closedAt, protectedSubject, manifest, incarnation];
  const independent = [accountId, sourceId, closedAt, incarnation];
  const readCommit = () =>
    db
      .prepare(committedEvidence(metadata))
      .bind(...src)
      .first();
  const readLedger = () =>
    ledger
      .prepare(independentRead)
      .bind(...independent)
      .first();
  const validTime = (value) => Number.isSafeInteger(value) && value >= closedAt;
  const sync = async (committedAt) => {
    try {
      let known = await readLedger();
      if (known?.erased_at === null) {
        try {
          await ledger
            .prepare(independentSet)
            .bind(...independent, committedAt)
            .all();
        } catch {
          // An unavailable acknowledgement is not evidence of rollback or
          // failure. Only an exact readback under this pin confirms success.
        }
        known = await readLedger();
      }
      return known?.erased_at === committedAt && (await readCommit())?.committed_at === committedAt
        ? "erased"
        : "receipt_pending";
    } catch {
      return "receipt_pending";
    }
  };
  try {
    const previous = (await readCommit())?.committed_at;
    if (validTime(previous)) return sync(previous);
    if (reconcileOnly) return "blocked";
    // The exact independent close receipt must already exist. Never call
    // recordClosed again: legacy re-close semantics can clear erased_at.
    if ((await readLedger())?.erased_at !== null) return "blocked";
    let wrote;
    try {
      wrote = await db
        .prepare(attempt)
        .bind(...src)
        .all();
    } catch {
      const committedAt = (await readCommit())?.committed_at;
      return validTime(committedAt) ? sync(committedAt) : "unconfirmed";
    }
    const committedAt = (await readCommit())?.committed_at;
    if (validTime(committedAt)) return sync(committedAt);
    return wrote?.success === true && wrote.results?.length === 0 ? "blocked" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}
