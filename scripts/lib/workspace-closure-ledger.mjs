// Candidate-only local ledger. A production binding/DDL is not established.
// No legacy control/receipt aliases, no prune API and no erasure reset.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

export const workspaceClosureLedgerSchema = [
  `CREATE TABLE workspace_lifecycle_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    frozen INTEGER NOT NULL CHECK(frozen IN (0,1)),
    role TEXT NOT NULL CHECK(role='workspace_receipt_ledger')
  ) STRICT`,
  `CREATE TABLE workspace_closure_receipts (
    account_id TEXT PRIMARY KEY,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT`,
  `CREATE TRIGGER workspace_closure_receipt_no_replace BEFORE INSERT ON workspace_closure_receipts
    WHEN EXISTS (SELECT 1 FROM workspace_closure_receipts WHERE account_id=NEW.account_id)
    BEGIN SELECT RAISE(ABORT,'workspace closure receipt already exists'); END`,
  `CREATE TRIGGER workspace_closure_receipt_preserve BEFORE UPDATE ON workspace_closure_receipts
    WHEN NEW.account_id IS NOT OLD.account_id OR NEW.closed_at IS NOT OLD.closed_at
      OR (OLD.erased_at IS NOT NULL AND NEW.erased_at IS NOT OLD.erased_at)
    BEGIN SELECT RAISE(ABORT,'workspace closure receipt is immutable'); END`,
  `CREATE TRIGGER workspace_closure_receipt_no_retire BEFORE DELETE ON workspace_closure_receipts
    BEGIN SELECT RAISE(ABORT,'workspace receipt retirement is unavailable'); END`,
];

const enabled = `EXISTS(SELECT 1 FROM workspace_lifecycle_control WHERE singleton=1
  AND source_id=?1 AND frozen=0 AND role='workspace_receipt_ledger')`;
export function createWorkspaceClosureLedger({ mode, source, ledger, expectedSourceId }) {
  if (
    mode !== "test" ||
    !source ||
    !ledger ||
    source === ledger ||
    !sourceIdValid(expectedSourceId)
  )
    throw Error("Independent fixture workspace ledger required");
  async function isEnabled() {
    try {
      const row = await ledger
        .prepare(`SELECT 1 AS enabled WHERE ${enabled}`)
        .bind(expectedSourceId)
        .first();
      return row?.enabled === 1;
    } catch {
      return false;
    }
  }
  async function recordClosed(accountId) {
    if (!sourceIdValid(accountId)) return false;
    try {
      const sourceRow = await source
        .prepare(
          `SELECT q.closed_at FROM public_account_erasure_queue q
         JOIN auth_accounts a ON a.id=q.account_id
         WHERE q.account_id=?2 AND a.active=0 AND a.issuer='https://accounts.google.com'
           AND EXISTS(SELECT 1 FROM deployment_identity WHERE singleton=1 AND id=?1 AND restore_ready=1)`,
        )
        .bind(expectedSourceId, accountId)
        .first();
      if (!Number.isSafeInteger(sourceRow?.closed_at) || sourceRow.closed_at < 1) return false;
      try {
        await ledger
          .prepare(
            `INSERT INTO workspace_closure_receipts(account_id,closed_at)
          SELECT ?2,?3 WHERE ${enabled} ON CONFLICT(account_id) DO NOTHING`,
          )
          .bind(expectedSourceId, accountId, sourceRow.closed_at)
          .run();
      } catch {
        // Read back exact immutable proof rather than re-creating a receipt.
      }
      const found = await ledger
        .prepare(
          `SELECT closed_at,erased_at FROM workspace_closure_receipts
        WHERE account_id=?2 AND ${enabled}`,
        )
        .bind(expectedSourceId, accountId)
        .first();
      return found?.closed_at === sourceRow.closed_at && found.erased_at === null;
    } catch {
      return false;
    }
  }
  return Object.freeze({ expectedSourceId, isEnabled, recordClosed });
}
