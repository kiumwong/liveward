// Offline operator-only coordinator. No HTTP route or scheduled activation.
// A page cursor is for trusted orchestration only; never return it to a user.
import { closureLifecycleEnabled } from "./closure-restore-ledger.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (value) => typeof value === "string" && uuid.test(value);
const time = (value) => Number.isSafeInteger(value) && value >= 0;

// At most ten receipts: one ledger query + two per absent account.
// Run separately from erasure and retention; no shared invocation.
// This reconciles ambiguous completion acknowledgments, not destructive restore.
export async function reconcilePendingReceipts({
  source,
  ledger,
  expectedSourceId,
  after = "",
  limit = 10,
}) {
  if (
    !source ||
    !ledger ||
    source === ledger ||
    !validId(expectedSourceId) ||
    (after !== "" && !validId(after)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 10
  )
    return null;
  try {
    if (!(await closureLifecycleEnabled(ledger, expectedSourceId))) return null;
    const page = await ledger
      .prepare(
        `SELECT account_id,closed_at FROM closure_restore_ledger
        WHERE erased_at IS NULL AND account_id>?1 ORDER BY account_id LIMIT ?2`,
      )
      .bind(after, limit)
      .all();
    if (page?.success !== true || !Array.isArray(page.results) || page.results.length > limit)
      return null;
    // Validate the entire page before any writes.
    let cursor = after;
    for (const row of page.results) {
      if (!validId(row.account_id) || !time(row.closed_at) || row.account_id <= cursor) return null;
      cursor = row.account_id;
    }
    let completed = 0;
    let pending = 0;
    let unavailable = 0;
    for (const row of page.results) {
      try {
        // Verify source identity and queue schema in the same read as account absence.
        // A missing/wrong marker or a frozen source cannot authorize completion.
        const evidence = await source
          .prepare(
            `SELECT EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1) AS present
            FROM deployment_identity WHERE singleton=1 AND id=?2 AND restore_ready=1
            AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table'
              AND name='public_account_erasure_queue')`,
          )
          .bind(row.account_id, expectedSourceId)
          .first();
        if (evidence?.present !== 0 && evidence?.present !== 1) {
          unavailable++;
          continue;
        }
        if (evidence.present === 1) {
          pending++;
          continue;
        }
        const result = await ledger
          .prepare(
            `UPDATE closure_restore_ledger SET erased_at=unixepoch()
            WHERE account_id=?1 AND closed_at=?2 AND erased_at IS NULL
            AND EXISTS (SELECT 1 FROM closure_lifecycle_control
              WHERE singleton=1 AND source_id=?3 AND frozen=0) RETURNING account_id`,
          )
          .bind(row.account_id, row.closed_at, expectedSourceId)
          .all();
        if (result?.success === true && result.results?.length === 1) completed++;
        else unavailable++;
      } catch {
        unavailable++;
      }
    }
    // A failed page must be retried in a future sweep, never marked fully reconciled.
    return {
      completed,
      pending,
      unavailable,
      next: page.results.length === limit ? cursor : null,
    };
  } catch {
    return null;
  }
}
