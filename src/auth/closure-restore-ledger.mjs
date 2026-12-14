// Draft for a separately retained D1 database. Never mount on the source DB.
// Store only internal UUIDs and timestamps, not Google identity or profile data.
import { sourceIdValid } from "./closure-source-identity.mjs";

export const closureLedgerSchema = [
  `CREATE TABLE closure_reconcile_cursor (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    cursor TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0,
    sweep_failed INTEGER NOT NULL DEFAULT 0 CHECK(sweep_failed IN (0,1))
  ) STRICT`,
  `CREATE TABLE closure_lifecycle_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    frozen INTEGER NOT NULL DEFAULT 1 CHECK(frozen IN (0,1))
  ) STRICT`,
  `CREATE TABLE closure_restore_ledger (
    account_id TEXT PRIMARY KEY,
    closed_at INTEGER NOT NULL,
    erased_at INTEGER,
    CHECK (erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT`,
  "CREATE INDEX closure_ledger_expiry ON closure_restore_ledger(erased_at)",
];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (value) => typeof value === "string" && uuid.test(value);
const validTime = (value) => Number.isSafeInteger(value) && value >= 0;
const retentionSeconds = 8 * 86400;

export async function closureLifecycleEnabled(ledger, expectedSourceId) {
  if (!sourceIdValid(expectedSourceId)) return false;
  try {
    const row = await ledger
      .prepare(
        "SELECT 1 AS enabled FROM closure_lifecycle_control WHERE singleton=1 AND source_id=?1 AND frozen=0",
      )
      .bind(expectedSourceId)
      .first();
    return row?.enabled === 1;
  } catch {
    return false;
  }
}

export function createClosureRestoreLedger({ source, ledger, expectedSourceId }) {
  if (!source || !ledger || source === ledger || !sourceIdValid(expectedSourceId))
    throw Error("Independent ledger and verified source identity required");

  return Object.freeze({
    expectedSourceId,
    async isEnabled() {
      return closureLifecycleEnabled(ledger, expectedSourceId);
    },
    async recordClosed(accountId) {
      if (!validId(accountId)) return false;
      try {
        const evidence = await source
          .prepare(
            `SELECT q.closed_at
            FROM public_account_erasure_queue q JOIN auth_accounts a ON a.id=q.account_id
            WHERE q.account_id=?1 AND a.active=0 AND a.issuer='https://accounts.google.com'
            AND EXISTS (SELECT 1 FROM deployment_identity
              WHERE singleton=1 AND id=?2 AND restore_ready=1)`,
          )
          .bind(accountId, expectedSourceId)
          .first();
        if (!validTime(evidence?.closed_at)) return false;
        const result = await ledger
          .prepare(
            `INSERT INTO closure_restore_ledger(account_id,closed_at)
            SELECT ?1,?2 WHERE EXISTS (SELECT 1 FROM closure_lifecycle_control
              WHERE singleton=1 AND source_id=?3 AND frozen=0)
            ON CONFLICT(account_id) DO UPDATE SET erased_at=NULL
            WHERE excluded.closed_at>=closure_restore_ledger.closed_at RETURNING account_id`,
          )
          .bind(accountId, evidence.closed_at, expectedSourceId)
          .all();
        if (result?.success !== true || result.results?.length !== 1) return false;
        const receipt = await ledger
          .prepare(
            `SELECT closed_at,erased_at FROM closure_restore_ledger WHERE account_id=?1
            AND EXISTS (SELECT 1 FROM closure_lifecycle_control
              WHERE singleton=1 AND source_id=?2 AND frozen=0)`,
          )
          .bind(accountId, expectedSourceId)
          .first();
        // Preserve first closure time across a verified re-close after restoration.
        // Reset the completion marker so the receipt cannot expire while queued.
        return (
          validTime(receipt?.closed_at) &&
          receipt.closed_at <= evidence.closed_at &&
          receipt.erased_at === null
        );
      } catch {
        return false;
      }
    },

    async recordErased(accountId) {
      if (!validId(accountId)) return false;
      try {
        const sourceRow = await source
          .prepare(
            `SELECT EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1) AS present
            FROM deployment_identity WHERE singleton=1 AND id=?2 AND restore_ready=1
            AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table'
              AND name='public_account_erasure_queue')`,
          )
          .bind(accountId, expectedSourceId)
          .first();
        if (sourceRow?.present !== 0) return false;
        const result = await ledger
          .prepare(
            `UPDATE closure_restore_ledger SET erased_at=COALESCE(erased_at,unixepoch())
            WHERE account_id=?1 AND EXISTS (SELECT 1 FROM closure_lifecycle_control
              WHERE singleton=1 AND source_id=?2 AND frozen=0) RETURNING account_id`,
          )
          .bind(accountId, expectedSourceId)
          .all();
        return result?.success === true && result.results?.length === 1;
      } catch {
        return false;
      }
    },

    // Operator-only; enumerate all retained closures, including pending erasures.
    async readPage(after = "", limit = 50) {
      if (
        (after !== "" && !validId(after)) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 50
      )
        return null;
      try {
        const result = await ledger
          .prepare(
            `SELECT account_id,closed_at,erased_at FROM closure_restore_ledger
            WHERE account_id>?1 ORDER BY account_id LIMIT ?2`,
          )
          .bind(after, limit)
          .all();
        if (result?.success !== true || !Array.isArray(result.results)) return null;
        if (
          result.results.some(
            (r) =>
              !validId(r.account_id) ||
              !validTime(r.closed_at) ||
              (r.erased_at !== null && (!validTime(r.erased_at) || r.erased_at < r.closed_at)),
          )
        )
          return null;
        return result.results;
      } catch {
        return null;
      }
    },

    async prune(limit = 50) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return false;
      if (!(await closureLifecycleEnabled(ledger, expectedSourceId))) return false;
      try {
        const result = await ledger
          .prepare(
            `DELETE FROM closure_restore_ledger WHERE EXISTS (
            SELECT 1 FROM closure_lifecycle_control WHERE singleton=1 AND source_id=?3 AND frozen=0
            ) AND account_id IN (
            SELECT account_id FROM closure_restore_ledger WHERE erased_at<=unixepoch()-?1
            ORDER BY erased_at,account_id LIMIT ?2) RETURNING account_id`,
          )
          .bind(retentionSeconds, limit, expectedSourceId)
          .all();
        return result?.success === true;
      } catch {
        return false;
      }
    },
  });
}
