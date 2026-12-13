// Per-account plan allowances (#117, #128; default off). Limits are Dave's
// Dec 13 plan table (PLANS[*].limits in entitlements.mjs): site generations
// per day and per month, and AI section rewrites per month. Storage is
// migrations/0010_account_usage.sql (proposed, not applied).
//
// Every charged try is one row in account_operations, keyed by the account
// and a stable operation key the caller chooses before its first attempt:
//
//   reserveUsage  one statement that derives the account from the live
//                 session, reads the plan (with the server's grant-source
//                 policy), checks the day and month allowance and the shared
//                 daily budget, inserts the operation and charges the shared
//                 budget. Nothing is read beforehand, so a downgrade, a
//                 revoked session or another caller can't slip between a
//                 check and the write. Replaying the same key with the same
//                 input returns the original receipt; different input is a
//                 conflict.
//   markDispatched  reserved -> dispatched, once. Call it immediately before
//                 the provider call and dispatch only on "dispatched". It
//                 re-checks, inside the same write, that the session is
//                 still live, the account active, the plan unchanged, the
//                 UTC day the one reserved, and the reservation younger
//                 than RESERVATION_TTL_MS. A reservation that fails any of
//                 those is never dispatched; an expired or re-planned one
//                 is released at once.
//   releaseUsage  reserved -> released, once, for a try that failed before
//                 dispatch. It names the operation, so it can't release
//                 someone else's charge, and it uses the day stored at
//                 reservation. Dispatched or unknown tries are never
//                 released.
//
// Usage counts dispatched rows, and reserved rows still inside the TTL. An
// abandoned reservation stops counting when it expires (the shared daily
// budget it charged is never refunded). Nothing calls this until
// ENTITLEMENTS=on and generation runs for a signed-in account.
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "./generation.mjs";
import { PAST_DUE_GRACE_MS, PLANS, grantSources } from "./entitlements.mjs";

export const USAGE_KINDS = Object.freeze(["generation", "rewrite"]);
// How long a reservation may wait for dispatch. A try reserves immediately
// before its provider call, so minutes are plenty; a lost-ack retry inside
// the window replays the same receipt.
export const RESERVATION_TTL_MS = 10 * 60 * 1000;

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
const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;
const DIGEST = /^[A-Za-z0-9_+/=-]{16,128}$/;
const validNow = (now) => Number.isSafeInteger(now) && now >= 0 && now < 8.64e15;
const limitFor = (plan, kind, window) => {
  const v = allowance(plan, kind)[window];
  return v === null ? MAX : v;
};

const RESERVE = `
WITH actor AS MATERIALIZED (
  SELECT s.account_id FROM auth_account_sessions s
  JOIN auth_accounts a ON a.id = s.account_id
  WHERE s.digest = ?1 AND s.revoked = 0 AND s.expires_at > ?2 AND a.active = 1),
current AS MATERIALIZED (
  SELECT actor.account_id, COALESCE((
    SELECT e.plan FROM account_entitlements e
    WHERE e.account_id = actor.account_id AND e.source IN (?3, ?4)
      AND ((e.status IN ('active', 'trialing') AND e.current_period_end > ?2)
        OR (e.status = 'past_due' AND e.current_period_end + ?5 > ?2))), 'free') AS plan
  FROM actor),
used AS MATERIALIZED (
  SELECT current.account_id, current.plan,
    CASE current.plan WHEN 'pro' THEN ?10 WHEN 'creator' THEN ?8 ELSE ?6 END AS day_limit,
    CASE current.plan WHEN 'pro' THEN ?11 WHEN 'creator' THEN ?9 ELSE ?7 END AS month_limit,
    (SELECT COUNT(*) FROM account_operations o WHERE o.account_id = current.account_id
       AND o.kind = ?12 AND o.day = ?13
       AND (o.state = 'dispatched' OR (o.state = 'reserved' AND o.created_at > ?21))) AS day_used,
    (SELECT COUNT(*) FROM account_operations o WHERE o.account_id = current.account_id
       AND o.kind = ?12 AND o.day BETWEEN ?14 AND ?13
       AND (o.state = 'dispatched' OR (o.state = 'reserved' AND o.created_at > ?21))) AS month_used
  FROM current),
spent AS MATERIALIZED (
  SELECT COALESCE((SELECT count FROM generation_quota WHERE day = ?13), 0) AS attempts,
         (SELECT count FROM generation_quota WHERE day = '!neurons:' || ?13) AS units)
INSERT INTO account_operations
  (account_id, op_key, receipt, kind, day, fingerprint, units, plan, state, created_at, updated_at)
SELECT used.account_id, ?15, ?16, ?12, ?13, ?17, ?18, used.plan, 'reserved', ?2, ?2
FROM used, spent
WHERE used.day_used < used.day_limit AND used.month_used < used.month_limit
  AND spent.attempts BETWEEN 0 AND ?19
  AND (spent.units IS NOT NULL OR spent.attempts = 0)
  AND COALESCE(spent.units, 0) BETWEEN 0 AND ?20
ON CONFLICT (account_id, op_key) DO NOTHING
RETURNING account_id, receipt, plan`;

// Reserves one unit for an operation. `sessionDigest` is the digest of the
// caller's session token (the account comes from it, inside the write);
// `opKey` is stable across retries of the same try; `fingerprint` is a
// SHA-256 hex of the operation's input; `units` is the neuron estimate
// charged to the shared budget. Returns
//   { ok: true, accountId, receipt, plan, replay: false }   reserved now
//   { ok: true, accountId, receipt, plan, replay: true, state }  same op seen
//   { ok: false, code: "sign_in_required" }
//   { ok: false, code: "conflict" }          same key, different input
//   { ok: false, code: "plan_limit", window, resetsAt }
//   { ok: false, code: "capacity" }          shared daily budget is full
//   { ok: false, code: "invalid" }
//   { ok: false, code: "unknown" }           outcome unknown: retry the SAME
//                                            key; never dispatch on this
export async function reserveUsage(
  db,
  { sessionDigest, opKey, kind, fingerprint, units, now, env, receipt = crypto.randomUUID() },
) {
  if (
    typeof sessionDigest !== "string" ||
    !DIGEST.test(sessionDigest) ||
    typeof opKey !== "string" ||
    !KEY.test(opKey) ||
    !USAGE_KINDS.includes(kind) ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT.test(fingerprint) ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > DAILY_NEURON_LIMIT ||
    !validNow(now) ||
    typeof receipt !== "string" ||
    receipt.length < 16 ||
    receipt.length > 128
  )
    return { ok: false, code: "invalid" };
  const day = dayOf(now);
  const [sourceA, sourceB = sourceA] = grantSources(env);
  let result;
  try {
    result = await db
      .prepare(RESERVE)
      .bind(
        sessionDigest,
        now,
        sourceA,
        sourceB,
        PAST_DUE_GRACE_MS,
        limitFor("free", kind, "perDay"),
        limitFor("free", kind, "perMonth"),
        limitFor("creator", kind, "perDay"),
        limitFor("creator", kind, "perMonth"),
        limitFor("pro", kind, "perDay"),
        limitFor("pro", kind, "perMonth"),
        kind,
        day,
        monthStart(day),
        opKey,
        receipt,
        fingerprint,
        units,
        DAILY_ATTEMPT_LIMIT - 1,
        DAILY_NEURON_LIMIT - units,
        now - RESERVATION_TTL_MS,
      )
      .all();
  } catch {
    return { ok: false, code: "unknown" };
  }
  if (result?.success !== true || !Array.isArray(result.results))
    return { ok: false, code: "unknown" };
  const row = result.results[0];
  if (result.results.length === 1 && row?.receipt === receipt)
    return { ok: true, accountId: row.account_id, receipt, plan: row.plan, replay: false };
  if (result.results.length !== 0) return { ok: false, code: "unknown" };
  // Nothing was written. The reads below only explain why; they never
  // reserve or release anything.
  return explainRefusal(db, { sessionDigest, opKey, kind, fingerprint, units, now, env, day });
}

async function explainRefusal(
  db,
  { sessionDigest, opKey, kind, fingerprint, units, now, env, day },
) {
  try {
    const actor = await db
      .prepare(
        `SELECT s.account_id FROM auth_account_sessions s JOIN auth_accounts a ON a.id = s.account_id
         WHERE s.digest = ?1 AND s.revoked = 0 AND s.expires_at > ?2 AND a.active = 1`,
      )
      .bind(sessionDigest, now)
      .first();
    if (!actor?.account_id) return { ok: false, code: "sign_in_required" };
    const accountId = actor.account_id;
    const existing = await db
      .prepare(
        "SELECT receipt, kind, fingerprint, units, plan, state FROM account_operations WHERE account_id = ?1 AND op_key = ?2",
      )
      .bind(accountId, opKey)
      .first();
    if (existing) {
      if (
        existing.kind !== kind ||
        existing.fingerprint !== fingerprint ||
        existing.units !== units
      )
        return { ok: false, code: "conflict" };
      return {
        ok: true,
        accountId,
        receipt: existing.receipt,
        plan: existing.plan,
        replay: true,
        state: existing.state,
      };
    }
    const [sourceA, sourceB = sourceA] = grantSources(env);
    const planRow = await db
      .prepare(
        `SELECT plan FROM account_entitlements WHERE account_id = ?1 AND source IN (?3, ?4)
           AND ((status IN ('active', 'trialing') AND current_period_end > ?2)
             OR (status = 'past_due' AND current_period_end + ?5 > ?2))`,
      )
      .bind(accountId, now, sourceA, sourceB, PAST_DUE_GRACE_MS)
      .first();
    const plan = planRow?.plan ?? "free";
    const used = await usage(db, { accountId, kind, now });
    if (!used) return { ok: false, code: "unknown" };
    const r = resets(now);
    if (used.month >= limitFor(plan, kind, "perMonth"))
      return { ok: false, code: "plan_limit", window: "month", resetsAt: r.month };
    if (used.day >= limitFor(plan, kind, "perDay"))
      return { ok: false, code: "plan_limit", window: "day", resetsAt: r.day };
    return { ok: false, code: "capacity", day };
  } catch {
    return { ok: false, code: "unknown" };
  }
}

// Moves one operation from reserved to `to`, exactly once. Returns the
// state the operation is in afterwards with `changed`, or null if unknown.
async function transition(db, { accountId, opKey, receipt, now }, to) {
  if (typeof accountId !== "string" || !accountId || typeof opKey !== "string" || !KEY.test(opKey))
    return { state: "not_found", changed: false };
  if (typeof receipt !== "string" || !validNow(now)) return { state: "not_found", changed: false };
  try {
    const r = await db
      .prepare(
        `UPDATE account_operations SET state = ?4, updated_at = ?5
         WHERE account_id = ?1 AND op_key = ?2 AND receipt = ?3 AND state = 'reserved'
         RETURNING state`,
      )
      .bind(accountId, opKey, receipt, to, now)
      .all();
    if (r?.success !== true || !Array.isArray(r.results)) return null;
    if (r.results.length === 1 && r.results[0].state === to) return { state: to, changed: true };
    const row = await db
      .prepare(
        "SELECT state FROM account_operations WHERE account_id = ?1 AND op_key = ?2 AND receipt = ?3",
      )
      .bind(accountId, opKey, receipt)
      .first();
    return { state: row?.state ?? "not_found", changed: false };
  } catch {
    return null;
  }
}

const DISPATCH = `
UPDATE account_operations SET state = 'dispatched', updated_at = ?4
WHERE op_key = ?2 AND receipt = ?3 AND state = 'reserved'
  AND account_id = (
    SELECT s.account_id FROM auth_account_sessions s JOIN auth_accounts a ON a.id = s.account_id
    WHERE s.digest = ?1 AND s.revoked = 0 AND s.expires_at > ?4 AND a.active = 1)
  AND day = ?5 AND created_at > ?6 AND created_at <= ?4
  AND plan = COALESCE((
    SELECT e.plan FROM account_entitlements e
    WHERE e.account_id = account_operations.account_id AND e.source IN (?7, ?8)
      AND ((e.status IN ('active', 'trialing') AND e.current_period_end > ?4)
        OR (e.status = 'past_due' AND e.current_period_end + ?9 > ?4))), 'free')
RETURNING account_id`;

// Call immediately before the provider call, with the caller's live session
// digest. Dispatch only when this returns changed: true. Otherwise `state`
// says where the operation is and `reason` why it wasn't dispatched:
//   sign_in_required  the session or account is no longer valid (the
//                     reservation stays until it expires)
//   expired           older than the TTL or from an earlier UTC day: released
//   plan_changed      the plan differs from the one reserved under: released
//   (none)            already dispatched or released, or not found
// Returns null when the outcome is unknown: don't dispatch.
export async function markDispatched(db, { sessionDigest, accountId, opKey, receipt, now, env }) {
  if (
    typeof sessionDigest !== "string" ||
    !DIGEST.test(sessionDigest) ||
    typeof accountId !== "string" ||
    !accountId ||
    typeof opKey !== "string" ||
    !KEY.test(opKey) ||
    typeof receipt !== "string" ||
    !validNow(now)
  )
    return { state: "not_found", changed: false };
  const [sourceA, sourceB = sourceA] = grantSources(env);
  try {
    const r = await db
      .prepare(DISPATCH)
      .bind(
        sessionDigest,
        opKey,
        receipt,
        now,
        dayOf(now),
        now - RESERVATION_TTL_MS,
        sourceA,
        sourceB,
        PAST_DUE_GRACE_MS,
      )
      .all();
    if (r?.success !== true || !Array.isArray(r.results)) return null;
    if (r.results.length === 1) {
      if (r.results[0].account_id !== accountId) return null;
      return { state: "dispatched", changed: true };
    }
    // Not dispatched: find out why, without dispatching anything.
    const row = await db
      .prepare(
        "SELECT state, day, plan, created_at FROM account_operations WHERE account_id = ?1 AND op_key = ?2 AND receipt = ?3",
      )
      .bind(accountId, opKey, receipt)
      .first();
    if (!row) return { state: "not_found", changed: false };
    if (row.state !== "reserved") return { state: row.state, changed: false };
    const actor = await db
      .prepare(
        `SELECT s.account_id FROM auth_account_sessions s JOIN auth_accounts a ON a.id = s.account_id
         WHERE s.digest = ?1 AND s.revoked = 0 AND s.expires_at > ?2 AND a.active = 1`,
      )
      .bind(sessionDigest, now)
      .first();
    if (actor?.account_id !== accountId)
      return { state: "reserved", changed: false, reason: "sign_in_required" };
    const expired =
      row.day !== dayOf(now) || row.created_at <= now - RESERVATION_TTL_MS || row.created_at > now;
    const reason = expired ? "expired" : "plan_changed";
    // The try will never run: give its allowance back now.
    const out = await transition(db, { accountId, opKey, receipt, now }, "released");
    if (!out) return null;
    return { state: out.state, changed: false, reason };
  } catch {
    return null;
  }
}

// Gives the allowance back for a try that failed before dispatch. Returns
// "released" (now), "already_released" (a replay: same outcome), or a
// refusal: "dispatched" (charged for good), "not_found", "unknown".
export async function releaseUsage(db, op) {
  const out = await transition(db, op, "released");
  if (!out) return "unknown";
  if (out.changed) return "released";
  if (out.state === "released") return "already_released";
  return out.state;
}

const COUNTED = "(state = 'dispatched' OR (state = 'reserved' AND created_at > ?5))";

// Counts used so far today and this month (rows not released), or null.
export async function usage(db, { accountId, kind, now }) {
  if (!validNow(now)) return null;
  const day = dayOf(now);
  try {
    const row = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM account_operations WHERE account_id = ?1 AND kind = ?2
              AND day = ?3 AND ${COUNTED}) AS day,
           (SELECT COUNT(*) FROM account_operations WHERE account_id = ?1 AND kind = ?2
              AND day BETWEEN ?4 AND ?3 AND ${COUNTED}) AS month`,
      )
      .bind(accountId, kind, day, monthStart(day), now - RESERVATION_TTL_MS)
      .first();
    if (!Number.isSafeInteger(row?.day) || !Number.isSafeInteger(row?.month)) return null;
    return { day: row.day, month: row.month };
  } catch {
    return null;
  }
}
