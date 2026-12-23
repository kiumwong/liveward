// Local-only reconciliation of already committed closure receipts. Never
// closes or erases an account, prunes receipts, changes quota, or unfreezes.
// Invocation requires separately controlled, exact source and receipt schemas.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import {
  productionReceiptSchemaDigest,
  productionSchemaQuery,
} from "../../src/workspace/schema-attestation.mjs";
const blocked = () => ({ status: "blocked", confirmed: 0, pending: 0, next: null });
const role = `FROM workspace_lifecycle_control c JOIN workspace_erasure_authority h
 ON h.singleton=1 AND h.source_id=c.source_id WHERE c.singleton=1
 AND c.source_id=?1 AND c.frozen=0 AND c.role='workspace_receipt_ledger'
 AND h.incarnation=?2 AND h.protected_account_id=?3`;
const sourceReady = `EXISTS (SELECT 1 FROM deployment_identity d JOIN workspace_erasure_authority h
 ON h.singleton=1 AND h.source_id=d.id WHERE d.singleton=1 AND d.id=?1 AND d.restore_ready=1
 AND h.incarnation=?2 AND h.protected_account_id=?3)`;
export async function reconcileWorkspaceClosurePage(source, ledger, plan = {}) {
  const {
    mode,
    sourceId,
    incarnation,
    protectedAccountId,
    reviewedSchema,
    receiptSchemaSha256,
    after = "",
    limit = 5,
  } = plan;
  if (
    mode !== "test" ||
    !source ||
    !ledger ||
    source === ledger ||
    ![sourceId, incarnation, protectedAccountId].every(sourceIdValid) ||
    (after !== "" && !sourceIdValid(after)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 5 ||
    !/^[0-9a-f]{64}$/.test(receiptSchemaSha256 ?? "")
  )
    return blocked();
  const schema = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (!schema) return blocked();
  const ids = [sourceId, incarnation, protectedAccountId];
  const select = `SELECT q.account_id,q.closed_at FROM public_account_erasure_queue q
 WHERE q.account_id>?4 AND ${sourceReady} ${workspaceLifecycleSchemaFence}
 ORDER BY q.account_id LIMIT ?6`;
  const readSource = (cursor, size) =>
    source
      .prepare(select)
      .bind(...ids, cursor, schema, size)
      .all();
  const matches = (r, row) => r?.closed_at === row.closed_at && r.erased_at === null;
  const ledgerReady = async () =>
    (
      await ledger
        .prepare("SELECT 1 AS ready " + role)
        .bind(...ids)
        .first()
    )?.ready === 1;
  const readReceipt = (id) =>
    ledger
      .prepare(
        `SELECT closed_at,erased_at FROM workspace_closure_receipts WHERE account_id=?4 AND EXISTS(SELECT 1 ${role})`,
      )
      .bind(...ids, id)
      .first();
  const receiptSchemaReady = async () => {
    const receiptSchema = await ledger.prepare(productionSchemaQuery).all();
    return (
      receiptSchema?.success === true &&
      (await productionReceiptSchemaDigest(receiptSchema.results)) === receiptSchemaSha256
    );
  };
  const sourceSchemaReady = async () =>
    (
      await source
        .prepare(
          `SELECT CASE WHEN ${sourceReady} THEN 1 ELSE 0 END AS ready WHERE length(?4)>=0 ${workspaceLifecycleSchemaFence}`,
        )
        .bind(...ids, after, schema)
        .first()
    )?.ready === 1;
  try {
    if (!(await receiptSchemaReady()) || !(await ledgerReady()) || !(await sourceSchemaReady()))
      return blocked();
    const selected = await readSource(after, limit + 1);
    if (
      selected?.success !== true ||
      !Array.isArray(selected.results) ||
      selected.results.length > limit + 1
    )
      return blocked();
    const page = selected.results.slice(0, limit);
    // Exact per-account source recheck; no candidate-supplied closed_at.
    const checkSource = (row) =>
      source
        .prepare(
          `SELECT q.closed_at FROM public_account_erasure_queue q JOIN auth_accounts a ON a.id=q.account_id
 WHERE q.account_id=?4 AND a.id<>?3 AND a.active=0 AND a.issuer='https://accounts.google.com'
 AND q.closed_at>0 AND q.closed_at<=unixepoch() AND ${sourceReady} ${workspaceLifecycleSchemaFence}
 AND NOT EXISTS(SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id AND
   (s.revoked<>1 OR NOT EXISTS(SELECT 1 FROM public_oauth_session_links l JOIN public_oauth_flows f
     ON f.state_digest=l.state_digest WHERE l.digest=s.digest AND f.phase=3 AND f.verifier='' AND f.nonce='')))`,
        )
        .bind(...ids, row.account_id, schema)
        .first();
    let confirmed = 0,
      pending = 0,
      last = after;
    for (const row of page) {
      if (
        !sourceIdValid(row?.account_id) ||
        row.account_id <= last ||
        !Number.isSafeInteger(row.closed_at) ||
        row.closed_at < 1
      )
        return blocked();
      last = row.account_id;
      try {
        if ((await checkSource(row))?.closed_at !== row.closed_at || !(await ledgerReady())) {
          pending++;
          continue;
        }
        const previous = await readReceipt(row.account_id);
        if (!previous) {
          try {
            await ledger
              .prepare(
                `INSERT INTO workspace_closure_receipts(account_id,closed_at)
          SELECT ?4,?5 WHERE EXISTS(SELECT 1 ${role}) ON CONFLICT(account_id) DO NOTHING`,
              )
              .bind(...ids, row.account_id, row.closed_at)
              .run();
          } catch {
            /* lost acknowledgement: verify immutable receipt, never rewrite */
          }
        }
        if (
          matches(await readReceipt(row.account_id), row) &&
          (await checkSource(row))?.closed_at === row.closed_at
        )
          confirmed++;
        else pending++;
      } catch {
        pending++;
      }
    }
    // This is not a cross-database transaction. Never call a page complete
    // if either role, source identity or exact DDL changed during the sweep.
    if (!(await ledgerReady()) || !(await sourceSchemaReady()) || !(await receiptSchemaReady()))
      return { status: "unconfirmed", confirmed: 0, pending: page.length, next: null };
    return {
      status: pending ? "incomplete" : "reconciled",
      confirmed,
      pending,
      next: selected.results.length > limit ? last : null,
    };
  } catch {
    return blocked();
  }
}
