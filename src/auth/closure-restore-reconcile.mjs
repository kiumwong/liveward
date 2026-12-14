// Offline operator-only coordinator. No HTTP route or scheduled activation.
// A page cursor is for trusted orchestration only; never return it to a user.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (value) => typeof value === "string" && uuid.test(value);
const time = (value) => Number.isSafeInteger(value) && value >= 0;

// At most ten receipts: one ledger query + two per absent account.
// This reconciles ambiguous completion acknowledgments, not destructive restore.
export async function reconcilePendingReceipts({ source, ledger, after = "", limit = 10 }) {
  if (
    !source ||
    !ledger ||
    source === ledger ||
    (after !== "" && !validId(after)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 10
  )
    return null;
  try {
    const page = await ledger
      .prepare(
        `SELECT account_id,closed_at FROM closure_restore_ledger
        WHERE erased_at IS NULL AND account_id>?1 ORDER BY account_id LIMIT ?2`,
      )
      .bind(after, limit)
      .all();
    if (
      page?.success !== true ||
      !Array.isArray(page.results) ||
      page.results.length > limit
    )
      return null;
    // Validate the entire page before any writes.
    let cursor = after;
    for (const row of page.results) {
      if (!validId(row.account_id) || !time(row.closed_at) || row.account_id <= cursor)
        return null;
      cursor = row.account_id;
    }
    let completed = 0;
    let pending = 0;
    let unavailable = 0;
    for (const row of page.results) {
      try {
        const present = await source
          .prepare("SELECT 1 AS present FROM auth_accounts WHERE id=?1")
          .bind(row.account_id)
          .first();
        if (present !== null) {
          pending++;
          continue;
        }
        const result = await ledger
          .prepare(
            `UPDATE closure_restore_ledger SET erased_at=unixepoch()
            WHERE account_id=?1 AND closed_at=?2 AND erased_at IS NULL RETURNING account_id`,
          )
          .bind(row.account_id, row.closed_at)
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
