// Operator-only candidate. Never import into the serving worker or cron.
// This proposed DDL is not a numbered migration and is not applied remotely.
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

export const workspaceErasureCandidateSchema = [
  `CREATE TABLE workspace_erasure_receipts (
    account_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    committed_at INTEGER NOT NULL CHECK(committed_at>=closed_at)
  ) STRICT`,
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
  WHERE singleton=1 AND id=?2 AND restore_ready=1)`;
const attempt = `
 INSERT INTO workspace_erasure_receipts(account_id,source_id,closed_at,committed_at)
 SELECT q.account_id,?2,q.closed_at,unixepoch()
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
const committedEvidence = `SELECT committed_at FROM workspace_erasure_receipts r
  WHERE r.account_id=?1 AND r.source_id=?2 AND r.closed_at=?3 AND ${ready}
    AND length(?4)>0
    AND NOT EXISTS(SELECT 1 FROM auth_accounts a WHERE a.id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM public_account_erasure_queue q WHERE q.account_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_projects p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_operations p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_draft_operations p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_revisions p WHERE p.owner=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM workspace_revision_usage u WHERE u.scope='account' AND u.scope_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM account_operations o WHERE o.account_id=r.account_id)
    AND NOT EXISTS(SELECT 1 FROM account_operations_cleanup WHERE scope='account:'||r.account_id)
    ${workspaceLifecycleSchemaFence}`;

export async function eraseWorkspaceClosedAccount(db, context, ledger, reviewedSchema) {
  const { accountId, closedAt, protectedSubject, mode } = context ?? {};
  const sourceId = ledger?.expectedSourceId;
  if (
    mode !== "test" ||
    !sourceIdValid(accountId) ||
    !sourceIdValid(sourceId) ||
    !Number.isSafeInteger(closedAt) ||
    closedAt < 1 ||
    typeof protectedSubject !== "string" ||
    !protectedSubject ||
    typeof ledger?.recordClosed !== "function" ||
    typeof ledger?.recordErased !== "function" ||
    typeof ledger?.isEnabled !== "function"
  )
    return "blocked";
  const manifest = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (
    !manifest ||
    !workspaceErasureCandidateSchema.every((sql) =>
      JSON.parse(manifest).some((row) => row.sql === sql),
    )
  )
    return "blocked";
  // The manifest must be supplied by the trusted operator path from separate
  // reviewed DDL, never read from the target. This local-only slice does not
  // establish hosted freeze-cut or migration approval.
  const args = [accountId, sourceId, closedAt, protectedSubject, manifest];
  try {
    if ((await ledger.isEnabled()) !== true) return "blocked";
    const readCommit = () =>
      db
        .prepare(committedEvidence)
        .bind(...args)
        .first();
    const sync = async () => {
      try {
        return (await ledger.recordErased(accountId)) === true ? "erased" : "receipt_pending";
      } catch {
        return "receipt_pending";
      }
    };
    if (Number.isSafeInteger((await readCommit())?.committed_at)) return sync();
    // Independent closure receipt first. The exact source queue time and all
    // source conditions are checked again inside the only destructive statement.
    if ((await ledger.recordClosed(accountId)) !== true) return "blocked";
    let wrote;
    try {
      wrote = await db
        .prepare(attempt)
        .bind(...args)
        .all();
    } catch {
      // A lost acknowledgement is not a reason to issue another DELETE.
      return Number.isSafeInteger((await readCommit())?.committed_at) ? sync() : "unconfirmed";
    }
    if (Number.isSafeInteger((await readCommit())?.committed_at)) return sync();
    return wrote?.success === true && wrote.results?.length === 0 ? "blocked" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}
