// Per-account plan allowances (#117, default off). Uses the limits Dave
// approved on Dec 12 (PLANS[*].limits in entitlements.mjs): site
// generations per day and per month, and AI section rewrites per month.
// Storage is migrations/0010_account_usage.sql (proposed, not applied).
//
// Nothing calls this until ENTITLEMENTS=on and generation runs for a
// signed-in account. Allowances are maximums when there is capacity: the
// shared daily cap (reserveGeneration) is still checked after this.
import { PLANS } from "./entitlements.mjs";

export const USAGE_KINDS = Object.freeze(["generation", "rewrite"]);

// The allowance a plan has for one kind: { perDay, perMonth }, where null
// means no limit at that window and 0 means none at all.
export function allowance(plan, kind) {
  const limits = PLANS[plan]?.limits;
  if (!limits || !USAGE_KINDS.includes(kind)) return { perDay: 0, perMonth: 0 };
  if (kind === "generation")
    return { perDay: limits.generationsPerDay, perMonth: limits.generationsPerMonth };
  return { perDay: null, perMonth: limits.rewritesPerMonth };
}

const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const monthStart = (day) => day.slice(0, 8) + "01";
// Next UTC midnight, and the first instant of next UTC month.
export function resets(now) {
  const d = new Date(now);
  return {
    day: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1),
    month: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
  };
}
const MAX = 1e9; // stands in for "no limit" inside SQL comparisons

// Takes one unit of an allowance, atomically, in a single statement. The
// SELECT yields a row only while the month total is under the limit (no row
// means no insert and no conflict), and the upsert bumps the day row only
// while the day count is under the limit. Returns
//   { ok: true, day, month }               reserved; counts after this use
//   { ok: false, code: "plan_limit", window: "day" | "month", resetsAt }
//   { ok: false, code: "usage_unavailable" }  store unreadable (fail closed)
export async function reserveUsage(db, { accountId, plan, kind, now }) {
  if (typeof accountId !== "string" || !accountId || !Number.isSafeInteger(now))
    return { ok: false, code: "usage_unavailable" };
  const { perDay, perMonth } = allowance(plan, kind);
  const day = dayOf(now);
  const r = resets(now);
  if (perDay === 0 || perMonth === 0)
    return {
      ok: false,
      code: "plan_limit",
      window: perMonth === 0 ? "month" : "day",
      resetsAt: perMonth === 0 ? r.month : r.day,
    };
  const dayLimit = perDay ?? MAX;
  const monthLimit = perMonth ?? MAX;
  try {
    const result = await db
      .prepare(
        `INSERT INTO account_usage (account_id, kind, day, count)
         SELECT ?1, ?2, ?3, 1
         WHERE (SELECT COALESCE(SUM(count), 0) FROM account_usage
                WHERE account_id = ?1 AND kind = ?2 AND day >= ?4 AND day <= ?3) < ?6
         ON CONFLICT (account_id, kind, day) DO UPDATE SET count = account_usage.count + 1
         WHERE account_usage.count < ?5
         RETURNING count,
           (SELECT COALESCE(SUM(count), 0) FROM account_usage
            WHERE account_id = ?1 AND kind = ?2 AND day >= ?4 AND day <= ?3) AS month`,
      )
      .bind(accountId, kind, day, monthStart(day), dayLimit, monthLimit)
      .all();
    if (result?.success !== true || !Array.isArray(result.results))
      return { ok: false, code: "usage_unavailable" };
    const row = result.results[0];
    if (row) return { ok: true, day: row.count, month: row.month };
    const used = await usage(db, { accountId, kind, now });
    if (!used) return { ok: false, code: "usage_unavailable" };
    const monthFull = used.month >= monthLimit;
    return {
      ok: false,
      code: "plan_limit",
      window: monthFull ? "month" : "day",
      resetsAt: monthFull ? r.month : r.day,
    };
  } catch {
    return { ok: false, code: "usage_unavailable" };
  }
}

// Gives one unit back when a try failed before producing anything, so a
// failed try doesn't use an allowance. Never goes below zero.
export async function releaseUsage(db, { accountId, kind, now }) {
  try {
    const r = await db
      .prepare(
        "UPDATE account_usage SET count = count - 1 WHERE account_id = ?1 AND kind = ?2 AND day = ?3 AND count > 0",
      )
      .bind(accountId, kind, dayOf(now))
      .run();
    return r?.meta?.changes === 1;
  } catch {
    return false;
  }
}

// Counts used so far today and this month, or null if unreadable.
export async function usage(db, { accountId, kind, now }) {
  const day = dayOf(now);
  try {
    const row = await db
      .prepare(
        `SELECT
           COALESCE((SELECT count FROM account_usage WHERE account_id = ?1 AND kind = ?2 AND day = ?3), 0) AS day,
           (SELECT COALESCE(SUM(count), 0) FROM account_usage
            WHERE account_id = ?1 AND kind = ?2 AND day >= ?4 AND day <= ?3) AS month`,
      )
      .bind(accountId, kind, day, monthStart(day))
      .first();
    if (!Number.isSafeInteger(row?.day) || !Number.isSafeInteger(row?.month)) return null;
    return { day: row.day, month: row.month };
  } catch {
    return null;
  }
}
