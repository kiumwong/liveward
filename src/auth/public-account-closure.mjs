// Unmounted draft closure primitive. No public HTTP route or production activation.
// Caller must have completed a separate identity reconfirmation and policy approval.
// Retains an inactive identity only until in-flight public flows have expired.
// Separate bounded erasure remains unmounted until independent acceptance.
import { sourceIdValid } from "./closure-source-identity.mjs";
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "./workspace-lifecycle-schema.mjs";

export const publicClosureSchema = [
  `CREATE TABLE public_account_erasure_queue (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id),
    closed_at INTEGER NOT NULL,
    eligible_at INTEGER NOT NULL,
    retry_after INTEGER NOT NULL DEFAULT 0
  ) STRICT`,
  "CREATE INDEX public_account_erasure_due ON public_account_erasure_queue(retry_after,eligible_at)",
  `CREATE TABLE public_account_erasure_write (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id)
  ) STRICT`,
  `CREATE TRIGGER public_account_erasure_commit AFTER INSERT ON public_account_erasure_write BEGIN
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    DELETE FROM public_oauth_session_links WHERE digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    DELETE FROM auth_account_sessions WHERE account_id=NEW.account_id;
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    DELETE FROM public_account_erasure_queue WHERE account_id=NEW.account_id;
    DELETE FROM public_account_erasure_write WHERE account_id=NEW.account_id;
    DELETE FROM auth_accounts WHERE id=NEW.account_id AND active=0;
  END`,
  `CREATE TABLE public_account_closure_write (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id)
  ) STRICT`,
  `CREATE TRIGGER public_account_closure_commit AFTER INSERT ON public_account_closure_write BEGIN
    UPDATE auth_accounts SET active=0 WHERE id=NEW.account_id;
    UPDATE auth_account_sessions SET revoked=1 WHERE account_id=NEW.account_id;
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest IN (
      SELECT l.state_digest FROM public_oauth_session_links l
      JOIN auth_account_sessions s ON s.digest=l.digest WHERE s.account_id=NEW.account_id);
    INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at)
      VALUES (NEW.account_id,unixepoch(),unixepoch()+660);
    DELETE FROM public_account_closure_write WHERE account_id=NEW.account_id;
  END`,
];

const digest = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
// Exported for the operator-only restore executor; same fence as closure and erasure.
export const dependencyFence = `AND NOT EXISTS (
            SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN (
              'account_entitlements','account_operations',
              'workspace_projects','workspace_operations','workspace_revisions'
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM sqlite_schema AS t
            JOIN pragma_foreign_key_list(t.name) AS fk
            WHERE t.type='table' AND fk."table" IN ('auth_accounts','auth_account_sessions')
            AND substr(t.name,1,4)<>'_cf_' AND substr(t.name,1,7)<>'sqlite_'
            AND t.name NOT IN ('auth_account_sessions','auth_google_profiles',
              'public_oauth_session_links','public_account_reconfirmation',
              'public_account_closure_write','public_account_erasure_queue',
              'public_account_erasure_write')
          )
          AND NOT EXISTS (
            SELECT 1 FROM sqlite_schema AS t
            JOIN pragma_table_info(t.name) AS c
            WHERE t.type='table' AND lower(c.name) IN ('owner','account_id','owner_id')
            AND substr(t.name,1,4)<>'_cf_' AND substr(t.name,1,7)<>'sqlite_'
            AND t.name NOT IN ('auth_account_sessions','auth_google_profiles',
              'public_oauth_session_links','public_account_reconfirmation',
              'public_account_closure_write','public_account_erasure_queue',
              'public_account_erasure_write')
          )`;

export async function closePublicAccountResult(db, context, receiptLedger) {
  return closeWithFence(db, context, receiptLedger, null);
}

// Explicit unmounted entry point for the integrated workspace candidate.
// Never provide a target-derived manifest; composition pins reviewed DDL.
// Closure retains drafts and operation rows; it does not authorize erasure.
export async function closeWorkspacePublicAccountResult(
  db,
  context,
  receiptLedger,
  reviewedSchema,
) {
  const encoded = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (!encoded) return "not_closed";
  return closeWithFence(db, context, receiptLedger, encoded);
}

async function closeWithFence(db, context, receiptLedger, encodedSchema) {
  const { sessionDigest, verifiedSubject, protectedSubject, approved, confirmed } = context ?? {};
  if (
    typeof receiptLedger?.recordClosed !== "function" ||
    typeof receiptLedger?.isEnabled !== "function" ||
    !sourceIdValid(receiptLedger.expectedSourceId) ||
    approved !== true ||
    confirmed !== true ||
    typeof sessionDigest !== "string" ||
    !digest.test(sessionDigest) ||
    typeof verifiedSubject !== "string" ||
    !verifiedSubject ||
    typeof protectedSubject !== "string" ||
    !protectedSubject ||
    verifiedSubject === protectedSubject
  )
    return "not_closed";
  try {
    if ((await receiptLedger.isEnabled()) !== true) return "not_closed";
    // A single write and trigger, fenced by DB time and the verified subject.
    // Existing callers retain the legacy dependency fence. The explicit
    // candidate checks the complete reviewed schema in this same write.
    const schemaFence = encodedSchema === null ? dependencyFence : workspaceLifecycleSchemaFence;
    const params = [
      sessionDigest,
      verifiedSubject,
      protectedSubject,
      receiptLedger.expectedSourceId,
    ];
    if (encodedSchema !== null) params.push(encodedSchema);
    const result = await db
      .prepare(
        `INSERT INTO public_account_closure_write(account_id)
        SELECT a.id FROM auth_accounts a
        JOIN auth_account_sessions s ON s.account_id=a.id
        JOIN public_oauth_session_links l ON l.digest=s.digest
        JOIN public_oauth_flows f ON f.state_digest=l.state_digest
        WHERE s.digest=?1 AND a.issuer='https://accounts.google.com'
          AND a.subject=?2 AND a.subject<>?3 AND a.active=1
          AND s.revoked=0 AND s.expires_at>${now} AND f.phase=2
          AND EXISTS (SELECT 1 FROM deployment_identity
            WHERE singleton=1 AND id=?4 AND restore_ready=1)
          AND EXISTS (SELECT 1 FROM public_account_reconfirmation p
            WHERE p.session_digest=s.digest AND p.subject=a.subject AND p.phase=2
              AND p.expires_at>unixepoch())
          ${schemaFence}
          AND NOT EXISTS (
            SELECT 1 FROM auth_account_sessions other
            WHERE other.account_id=a.id AND NOT EXISTS (
              SELECT 1 FROM public_oauth_session_links p WHERE p.digest=other.digest
            )
          )
        RETURNING account_id`,
      )
      .bind(...params)
      .all();
    if (result?.success !== true || !Array.isArray(result.results)) return "unconfirmed";
    if (result.results.length === 0) return "not_closed";
    if (result.results.length !== 1 || typeof result.results[0].account_id !== "string")
      return "unconfirmed";
    // The source closure committed; its durable queue survives ledger outages.
    // Never acknowledge confirmed closure until the independent receipt is verified.
    try {
      return (await receiptLedger.recordClosed(result.results[0].account_id)) === true
        ? "closed"
        : "closed_pending_confirmation";
    } catch {
      return "closed_pending_confirmation";
    }
  } catch {
    // A lost source write acknowledgment is not proof that closure occurred.
    return "unconfirmed";
  }
}

// Existing boolean callers retain their strict receipt-confirmed contract.
export async function closePublicAccount(db, context, receiptLedger) {
  return (await closePublicAccountResult(db, context, receiptLedger)) === "closed";
}

// Unmounted hard-erasure candidate. Never remove an active or controlled account.
// The 11-minute database-clock fence exceeds the 10-minute maximum public flow.
// Unknown dependency schemas fail closed; a restore-safe ledger remains required.
const eligible = `FROM public_account_erasure_queue q
        JOIN auth_accounts a ON a.id=q.account_id
        WHERE q.eligible_at<=unixepoch() AND q.retry_after<=unixepoch() AND a.active=0
          AND EXISTS (SELECT 1 FROM deployment_identity
            WHERE singleton=1 AND id=?1 AND restore_ready=1)
          AND a.issuer='https://accounts.google.com'
          ${dependencyFence}
          AND NOT EXISTS (
            SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id
            AND (s.revoked<>1 OR NOT EXISTS (
              SELECT 1 FROM public_oauth_session_links p WHERE p.digest=s.digest
            ))
          )`;

// At most five accounts per pass: source selection plus at most six queries
// per account for receipt verification, erasure and acknowledgment.
export async function eraseClosedPublicAccounts(db, receiptLedger, limit = 5) {
  if (
    typeof receiptLedger?.recordClosed !== "function" ||
    typeof receiptLedger?.recordErased !== "function" ||
    typeof receiptLedger?.isEnabled !== "function" ||
    !sourceIdValid(receiptLedger.expectedSourceId) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 5
  )
    return false;
  try {
    if ((await receiptLedger.isEnabled()) !== true) return false;
    const selected = await db
      .prepare(`SELECT q.account_id ${eligible} ORDER BY q.eligible_at,q.account_id LIMIT ?2`)
      .bind(receiptLedger.expectedSourceId, limit)
      .all();
    if (selected?.success !== true || !Array.isArray(selected.results)) return false;
    let ok = true;
    for (const row of selected.results) {
      // Each account has its own transaction. Recheck every eligibility predicate
      // at write time, including the schema, revocation and database clock.
      try {
        if ((await receiptLedger.recordClosed(row.account_id)) !== true)
          throw Error("Independent receipt unavailable");
        const result = await db
          .prepare(
            `INSERT INTO public_account_erasure_write(account_id)
            SELECT q.account_id ${eligible} AND q.account_id=?2 RETURNING account_id`,
          )
          .bind(receiptLedger.expectedSourceId, row.account_id)
          .all();
        if (result?.success === true && result.results?.length === 1) {
          if ((await receiptLedger.recordErased(row.account_id)) !== true) ok = false;
          continue;
        }
      } catch {
        // An unknown acknowledgment is not retried here.
      }
      ok = false;
      try {
        // If the erase committed, the queue row no longer exists. Otherwise,
        // defer the failing account so later due accounts cannot be starved.
        await db
          .prepare(
            `UPDATE public_account_erasure_queue SET retry_after=unixepoch()+3600
            WHERE account_id=?1 AND EXISTS(SELECT 1 FROM deployment_identity
              WHERE singleton=1 AND id=?2 AND restore_ready=1) RETURNING account_id`,
          )
          .bind(row.account_id, receiptLedger.expectedSourceId)
          .all();
      } catch {
        // Keep the queue intact; operator backlog monitoring remains required.
      }
    }
    return ok;
  } catch {
    return false;
  }
}

// Aggregate only, never return identity values to logs or status callers.
export async function readErasureBacklog(db) {
  try {
    const row = await db
      .prepare(
        `SELECT count(*) AS pending,
        count(CASE WHEN eligible_at<=unixepoch()-86400 THEN 1 END) AS overdue,
        count(CASE WHEN eligible_at<=unixepoch() THEN 1 END) AS due
        FROM public_account_erasure_queue`,
      )
      .bind()
      .first();
    if (
      !Number.isSafeInteger(row?.pending) ||
      !Number.isSafeInteger(row?.overdue) ||
      !Number.isSafeInteger(row?.due)
    )
      return null;
    return { pending: row.pending, overdue: row.overdue, due: row.due };
  } catch {
    return null;
  }
}
