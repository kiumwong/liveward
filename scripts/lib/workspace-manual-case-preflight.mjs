// Local rehearsal of a future private operator's case admission.
// Writes are allowed only to disposable synthetic stores through an explicit fixture entry.
// No production mutation, session fabrication, email-only verification,
// public route, key or credential. Trusted custody is an injected fixture port.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import {
  productionReceiptSchemaDigest,
  productionSchemaQuery,
} from "../../src/workspace/schema-attestation.mjs";
const refused = () => ({ status: "refused" });
export async function preflightManualWorkspaceCase(source, ledger, plan = {}, custody) {
  return checkManualCase(source, ledger, plan, custody, false);
}
export async function closeManualWorkspaceFixture(source, ledger, plan = {}, custody) {
  if (
    plan.isolatedFixture !== true ||
    plan.exclusiveOperator !== true ||
    typeof custody?.claimCase !== "function"
  )
    return refused();
  return checkManualCase(source, ledger, plan, custody, true);
}
async function checkManualCase(source, ledger, plan, custody, close) {
  const {
    mode,
    caseId,
    sourceId,
    incarnation,
    protectedAccountId,
    reviewedSchema,
    receiptSchemaSha256,
  } = plan;
  if (
    mode !== "test" ||
    !source ||
    !ledger ||
    source === ledger ||
    typeof custody?.verifyCase !== "function" ||
    ![caseId, sourceId, incarnation, protectedAccountId].every(sourceIdValid) ||
    !/^[a-f0-9]{64}$/.test(receiptSchemaSha256 ?? "")
  )
    return refused();
  const schema = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (!schema) return refused();
  try {
    // The caller cannot supply subject/approval directly; the trusted private
    // custody verifier must classify an opaque case and bind the exact source.
    const candidate = await custody.verifyCase(caseId);
    const c = candidate && Object.freeze({ ...candidate });
    if (
      !c ||
      c.caseId !== caseId ||
      c.action !== "close_only" ||
      c.ownerVerified !== true ||
      c.founderAuthorized !== true ||
      c.sourceId !== sourceId ||
      c.incarnation !== incarnation ||
      c.issuer !== "https://accounts.google.com" ||
      !sourceIdValid(c.accountId) ||
      c.accountId === protectedAccountId ||
      typeof c.subject !== "string" ||
      !c.subject ||
      c.subject.length > 255 ||
      !Number.isSafeInteger(c.expiresAt)
    )
      return refused();
    const where = `FROM auth_accounts a JOIN deployment_identity d ON d.singleton=1
      JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
      WHERE a.id=?1 AND a.subject=?2 AND a.issuer='https://accounts.google.com' AND a.active=1
      AND d.id=?3 AND d.restore_ready=1 AND h.incarnation=?4 AND h.protected_account_id=?6
      AND a.id<>h.protected_account_id AND ?7>unixepoch() ${workspaceLifecycleSchemaFence}
      AND NOT EXISTS(SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id
        AND NOT EXISTS(SELECT 1 FROM public_oauth_session_links p WHERE p.digest=s.digest))`;
    const args = [
      c.accountId,
      c.subject,
      sourceId,
      incarnation,
      schema,
      protectedAccountId,
      c.expiresAt,
    ];
    const readSource = () =>
      source
        .prepare("SELECT 1 AS matched " + where)
        .bind(...args)
        .first();
    // Role, exact receipt state and pinned DDL share the same ledger batch.
    // Admission requires no receipt; final confirmation requires the exact
    // immutable un-erased receipt. Neither substitutes for source evidence.
    const readLedger = async (expectedClosedAt = null) => {
      const [role, ddl] = await ledger.batch([
        ledger
          .prepare(
            `SELECT 1 AS matched FROM workspace_lifecycle_control l JOIN workspace_erasure_authority a
          ON a.singleton=1 AND a.source_id=l.source_id
          WHERE l.singleton=1 AND l.source_id=?1 AND l.role='workspace_receipt_ledger'
          AND l.frozen=0 AND a.incarnation=?2 AND a.protected_account_id=?3
          AND ((?5 IS NULL AND NOT EXISTS (
            SELECT 1 FROM workspace_closure_receipts WHERE account_id=?4
          )) OR (?5 IS NOT NULL AND EXISTS (
            SELECT 1 FROM workspace_closure_receipts WHERE account_id=?4 AND closed_at=?5 AND erased_at IS NULL
          )))`,
          )
          .bind(sourceId, incarnation, protectedAccountId, c.accountId, expectedClosedAt),
        ledger.prepare(productionSchemaQuery),
      ]);
      return (
        role?.success === true &&
        role.results?.[0]?.matched === 1 &&
        ddl?.success === true &&
        (await productionReceiptSchemaDigest(ddl.results)) === receiptSchemaSha256
      );
    };
    if (
      (await readSource())?.matched !== 1 ||
      !(await readLedger()) ||
      (await readSource())?.matched !== 1
    )
      return refused();
    if (!close) return { status: "eligible_for_operator_review" };
    // The fixture custody port atomically consumes the exact approved case.
    // Its real implementation is NOT in this script. Fail closed on an
    // ambiguous claim, never mint a browser session or retry automatically.
    const claim = Object.freeze({
      caseId,
      accountId: c.accountId,
      issuer: c.issuer,
      subject: c.subject,
      sourceId,
      incarnation,
      action: c.action,
      expiresAt: c.expiresAt,
    });
    try {
      if ((await custody.claimCase(claim)) !== true) return refused();
    } catch {
      return { status: "case_unconfirmed" };
    }
    if (!(await readLedger())) return refused();
    let committed;
    try {
      committed = await source
        .prepare(
          "INSERT INTO public_account_closure_write(account_id) SELECT a.id " +
            where +
            " RETURNING account_id",
        )
        .bind(...args)
        .all();
    } catch {
      return { status: "source_unconfirmed" };
    }
    if (committed?.success !== true || !Array.isArray(committed.results))
      return { status: "source_unconfirmed" };
    if (committed.results.length === 0) return refused();
    if (committed.results.length !== 1 || committed.results[0].account_id !== c.accountId)
      return { status: "source_unconfirmed" };
    // Source trigger revoked access; retain projects and accounting until a
    // separately authorized erasure. Verify the independent immutable receipt
    // before acknowledging closure. Never roll back source or re-close.
    try {
      if (!(await readLedger())) return { status: "closed_pending_confirmation" };
      const readClosedSource = () =>
        source
          .prepare(
            `SELECT q.closed_at FROM public_account_erasure_queue q JOIN auth_accounts a ON a.id=q.account_id
          JOIN deployment_identity d ON d.singleton=1 JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
          WHERE a.id=?1 AND a.active=0 AND a.issuer='https://accounts.google.com' AND a.subject=?2
          AND d.id=?3 AND d.restore_ready=1 AND h.incarnation=?4 AND h.protected_account_id=?6 AND a.id<>h.protected_account_id
          AND q.closed_at>0 AND q.closed_at<=unixepoch() ${workspaceLifecycleSchemaFence}
          AND NOT EXISTS(SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id AND
            (s.revoked<>1 OR NOT EXISTS(SELECT 1 FROM public_oauth_session_links l JOIN public_oauth_flows f
              ON f.state_digest=l.state_digest WHERE l.digest=s.digest AND f.phase=3 AND f.verifier='' AND f.nonce='')))`,
          )
          .bind(...args.slice(0, 6))
          .first();
      const q = await readClosedSource();
      if (!Number.isSafeInteger(q?.closed_at) || q.closed_at < 1)
        return { status: "closed_pending_confirmation" };
      const scope = `EXISTS(SELECT 1 FROM workspace_lifecycle_control l JOIN workspace_erasure_authority a ON a.singleton=1 AND a.source_id=l.source_id
        WHERE l.singleton=1 AND l.source_id=?1 AND l.frozen=0 AND l.role='workspace_receipt_ledger' AND a.incarnation=?2 AND a.protected_account_id=?3)`;
      const bind = [sourceId, incarnation, protectedAccountId, c.accountId, q.closed_at];
      // Receipt write guard is evaluated inside the ledger statement. Exact
      // schema was checked immediately before source work; local exclusive
      // operator is required because cross-database SQL isn't atomic.
      try {
        await ledger
          .prepare(
            "INSERT INTO workspace_closure_receipts(account_id,closed_at) SELECT ?4,?5 WHERE " +
              scope +
              " ON CONFLICT(account_id) DO NOTHING",
          )
          .bind(...bind)
          .run();
      } catch {
        /* lost acknowledgment: confirm immutable exact receipt */
      }
      // Recheck the exact ledger schema, role and immutable receipt together,
      // then re-read the source closure with the same reviewed DDL fence.
      // This refuses observable drift, not a cross-DB atomicity guarantee.
      return (await readLedger(q.closed_at)) &&
        (await readClosedSource())?.closed_at === q.closed_at
        ? { status: "closed" }
        : { status: "closed_pending_confirmation" };
    } catch {
      return { status: "closed_pending_confirmation" };
    }
  } catch {
    return refused();
  }
}
