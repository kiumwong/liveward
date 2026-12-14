// Operator-only restore executor (draft). Never imported by the Worker, never
// routed, never scheduled. Run only after a D1 restore of the source database,
// while the independent ledger is frozen for that exact source.
//
// It re-closes every account the ledger has a closure receipt for, by exact
// internal UUID only (never email or Google subject):
//   1. revoke every session first, then drop reconfirmation proofs, retire
//      linked OAuth flows, delete the restored profile and mark the account
//      inactive;
//   2. requeue it for the normal erasure pass with the ledger's first closure
//      time and a fresh 11-minute callback fence.
// Each account is one atomic D1 batch. The executor never deletes accounts,
// never writes the ledger, and never unfreezes anything: reopening stays a
// manual operator step after verifyRestoreCoverage reports ready.
import { sourceIdValid } from "./closure-source-identity.mjs";
import { dependencyFence } from "./public-account-closure.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (value) => typeof value === "string" && uuid.test(value);
const validTime = (value) => Number.isSafeInteger(value) && value >= 0;

// Query budget per call at the maximum limit of 5: preflight 4 (ledger freeze,
// source freeze, dependency fence, ledger page) + 8 per account (ledger
// recheck, 6-statement batch, verify) = 44, under the 50-query Free limit.
export const RESTORE_PAGE_LIMIT = 5;

const SOURCE_FROZEN = `EXISTS (SELECT 1 FROM deployment_identity
  WHERE singleton=1 AND id=?2 AND restore_ready=0)`;

async function ledgerFrozen(ledger, expectedSourceId) {
  const row = await ledger
    .prepare(
      "SELECT 1 AS frozen FROM closure_lifecycle_control WHERE singleton=1 AND source_id=?1 AND frozen=1",
    )
    .bind(expectedSourceId)
    .first();
  return row?.frozen === 1;
}

// Pins the restored source marker to frozen (a restore may have rewound it to
// enabled) and confirms the exact source identity.
async function freezeSource(source, expectedSourceId) {
  const result = await source
    .prepare(
      `UPDATE deployment_identity SET restore_ready=0
      WHERE singleton=1 AND id=?1 RETURNING restore_ready`,
    )
    .bind(expectedSourceId)
    .all();
  return result?.success === true && result.results?.length === 1;
}

async function dependenciesClear(source) {
  const row = await source.prepare(`SELECT 1 AS clear WHERE 1 ${dependencyFence}`).bind().first();
  return row?.clear === 1;
}

async function receiptPage(ledger, after, limit) {
  const page = await ledger
    .prepare(
      `SELECT account_id,closed_at FROM closure_restore_ledger
      WHERE account_id>?1 ORDER BY account_id LIMIT ?2`,
    )
    .bind(after, limit)
    .all();
  if (page?.success !== true || !Array.isArray(page.results) || page.results.length > limit)
    return null;
  let cursor = after;
  for (const row of page.results) {
    if (!validId(row.account_id) || !validTime(row.closed_at) || row.account_id <= cursor)
      return null;
    cursor = row.account_id;
  }
  return page.results;
}

// absent: no account row. closed: inactive, no live session, no profile, queued.
async function accountState(source, accountId) {
  const row = await source
    .prepare(
      `SELECT
        NOT EXISTS (SELECT 1 FROM auth_accounts WHERE id=?1) AS absent,
        EXISTS (SELECT 1 FROM auth_accounts WHERE id=?1 AND active=0)
          AND NOT EXISTS (SELECT 1 FROM auth_account_sessions WHERE account_id=?1 AND revoked<>1)
          AND NOT EXISTS (SELECT 1 FROM auth_google_profiles WHERE account_id=?1)
          AND EXISTS (SELECT 1 FROM public_account_erasure_queue WHERE account_id=?1) AS closed`,
    )
    .bind(accountId)
    .first();
  if (row?.absent === 1) return "absent";
  if (row?.closed === 1) return "closed";
  return row && row.absent === 0 ? "open" : null;
}

function validArgs({ source, ledger, expectedSourceId, after, limit }) {
  return (
    source &&
    ledger &&
    source !== ledger &&
    sourceIdValid(expectedSourceId) &&
    (after === "" || validId(after)) &&
    Number.isSafeInteger(limit) &&
    limit >= 1 &&
    limit <= RESTORE_PAGE_LIMIT
  );
}

// Returns aggregate counts only, or { refused } before any write. Never
// returns account identifiers except the opaque page cursor for the operator.
export async function reapplyRestoredClosures({
  source,
  ledger,
  expectedSourceId,
  after = "",
  limit = RESTORE_PAGE_LIMIT,
}) {
  if (!validArgs({ source, ledger, expectedSourceId, after, limit })) return { refused: "input" };
  try {
    if (!(await ledgerFrozen(ledger, expectedSourceId))) return { refused: "ledger_not_frozen" };
    if (!(await freezeSource(source, expectedSourceId))) return { refused: "source_identity" };
    const dependencies = (await dependenciesClear(source)) ? "clear" : "blocked";
    const page = await receiptPage(ledger, after, limit);
    if (!page) return { refused: "ledger_page" };
    const counts = { reclosed: 0, absent: 0, unavailable: 0 };
    for (const { account_id: id, closed_at: closedAt } of page) {
      try {
        // The freeze is rechecked per account: an operator unfreeze stops the run.
        if (!(await ledgerFrozen(ledger, expectedSourceId))) {
          counts.unavailable++;
          continue;
        }
        const bind = (sql) => source.prepare(sql).bind(id, expectedSourceId);
        const sessions = "SELECT digest FROM auth_account_sessions WHERE account_id=?1";
        await source.batch([
          // Session revocation first.
          bind(
            `UPDATE auth_account_sessions SET revoked=1 WHERE account_id=?1 AND ${SOURCE_FROZEN}`,
          ),
          bind(
            `DELETE FROM public_account_reconfirmation
            WHERE session_digest IN (${sessions}) AND ${SOURCE_FROZEN}`,
          ),
          bind(
            `UPDATE public_oauth_flows SET phase=3,verifier='',nonce=''
            WHERE state_digest IN (SELECT l.state_digest FROM public_oauth_session_links l
              WHERE l.digest IN (${sessions})) AND ${SOURCE_FROZEN}`,
          ),
          bind(`DELETE FROM auth_google_profiles WHERE account_id=?1 AND ${SOURCE_FROZEN}`),
          bind(`UPDATE auth_accounts SET active=0 WHERE id=?1 AND ${SOURCE_FROZEN}`),
          // First closure time from the ledger; a fresh callback fence from now.
          source
            .prepare(
              `INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at)
              SELECT ?1,?3,unixepoch()+660
              WHERE EXISTS (SELECT 1 FROM auth_accounts WHERE id=?1) AND ${SOURCE_FROZEN}
              ON CONFLICT(account_id) DO NOTHING`,
            )
            .bind(id, expectedSourceId, closedAt),
        ]);
        const state = await accountState(source, id);
        if (state === "absent") counts.absent++;
        else if (state === "closed") counts.reclosed++;
        else counts.unavailable++;
      } catch {
        counts.unavailable++;
      }
    }
    return {
      ...counts,
      dependencies,
      next: page.length === limit ? page[page.length - 1].account_id : null,
    };
  } catch {
    return { refused: "unavailable" };
  }
}

// Read-only. ready is true for this page only when the ledger and source are
// both frozen, dependencies are clear, and every receipt's account is absent
// or fully closed. The operator must see ready on every page (next === null at
// the end) before manually reopening. Nothing here reopens.
export async function verifyRestoreCoverage({
  source,
  ledger,
  expectedSourceId,
  after = "",
  limit = RESTORE_PAGE_LIMIT,
}) {
  if (!validArgs({ source, ledger, expectedSourceId, after, limit })) return null;
  try {
    const ledgerOk = await ledgerFrozen(ledger, expectedSourceId);
    const marker = await source
      .prepare(`SELECT 1 AS frozen WHERE ${SOURCE_FROZEN.replaceAll("?2", "?1")}`)
      .bind(expectedSourceId)
      .first();
    const sourceOk = marker?.frozen === 1;
    const dependencies = (await dependenciesClear(source)) ? "clear" : "blocked";
    const page = await receiptPage(ledger, after, limit);
    if (!page) return null;
    const counts = { closed: 0, absent: 0, open: 0, unavailable: 0 };
    for (const { account_id: id } of page) {
      const state = await accountState(source, id).catch(() => null);
      counts[state ?? "unavailable"]++;
    }
    return {
      ...counts,
      dependencies,
      ready:
        ledgerOk &&
        sourceOk &&
        dependencies === "clear" &&
        counts.open === 0 &&
        counts.unavailable === 0,
      next: page.length === limit ? page[page.length - 1].account_id : null,
    };
  } catch {
    return null;
  }
}
