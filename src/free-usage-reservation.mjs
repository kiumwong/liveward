import { founderAllowanceAccount } from "./founder-personal-allowance.mjs";
import { sourceFenceSql, sourceFenceArgs } from "./workspace/source-fence.mjs";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "./generation.mjs";
import { DAILY_TESTING_LIMIT, TESTING_UNITS } from "./gemini-testing.mjs";

// Unwired v0.5.9 Free reservation candidate on #128's proposed canonical tables.
// The trusted route derives account binding, kind, fingerprint and model bound.
// It must not use reserveGeneration again after this returns an admission.
// generation_quota is a legacy non-STRICT table. A D1 restore must not
// let SQLite affinity turn a text/REAL value into a quota decision.
const safeCounter = (sql) =>
  `(typeof(${sql})='integer' AND ${sql} BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER})`;

// A reservation that never dispatched is released (not charged to the account).
// A 'dispatched' or 'unknown' operation is never closed by time: elapsed time
// does not prove its provider call ended, and closing it would admit another
// chargeable call that could overlap it.
export const RESERVED_STALE_MS = 600_000;

const RECLAIM_PRIOR_FREE = `
WITH clock AS MATERIALIZED (
 SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now, date('now') AS day
)
UPDATE account_operations
SET state='released', updated_at=(SELECT now FROM clock)
WHERE account_id=?2 AND op_key<>?3 AND (SELECT day FROM clock)=?4
  AND plan='free' AND kind IN ('generation','refine')
  AND state='reserved' AND dispatch_key IS NULL
  AND (day<(SELECT day FROM clock) OR created_at<(SELECT now FROM clock)-${RESERVED_STALE_MS})
  AND NOT EXISTS (
    SELECT 1 FROM account_operations AS replay WHERE replay.account_id=?2 AND replay.op_key=?3
  )
  AND EXISTS (
    SELECT 1 FROM auth_account_sessions s
    JOIN auth_accounts a ON a.id=s.account_id
    JOIN public_oauth_session_links l ON l.digest=s.digest
    JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
    CROSS JOIN clock
    WHERE s.digest=?1 AND a.id=?2 AND a.issuer='https://accounts.google.com'
      AND s.revoked=0 AND s.expires_at>clock.now AND a.active=1
  )
  AND EXISTS (
    SELECT 1 FROM clock
    LEFT JOIN generation_quota attempts ON attempts.day=clock.day
    LEFT JOIN generation_quota compute ON compute.day='!neurons:' || clock.day
    WHERE ${safeCounter("COALESCE(attempts.count,0)")}
      AND ${safeCounter("COALESCE(compute.count,0)")}
      AND COALESCE(compute.count,0)>=COALESCE(attempts.count,0)
      AND (COALESCE(attempts.count,0)>0 OR COALESCE(compute.count,0)=0)
      AND COALESCE(attempts.count,0)>=(SELECT COUNT(*) FROM account_operations o WHERE o.day=clock.day)
      AND COALESCE(compute.count,0)>=(SELECT COALESCE(SUM(o.units),0) FROM account_operations o WHERE o.day=clock.day)
  )
/*SOURCE_FENCE*/
RETURNING account_id,op_key,state
`;

const RESERVE_CONTEXT = `
WITH clock AS MATERIALIZED (
  SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now, date('now') AS day
), actor AS MATERIALIZED (
  SELECT a.id AS account_id, clock.now, clock.day
    FROM auth_account_sessions s
    JOIN auth_accounts a ON a.id = s.account_id
    JOIN public_oauth_session_links l ON l.digest = s.digest
    JOIN public_oauth_flows f ON f.state_digest = l.state_digest AND f.phase = 2
    CROSS JOIN clock
   WHERE s.digest = ?1 AND a.id = ?2 AND a.issuer = 'https://accounts.google.com'
     AND s.revoked = 0 AND s.expires_at > clock.now AND a.active = 1 AND clock.day=?8
   /*SOURCE_FENCE*/
), canonical_day AS MATERIALIZED (
  SELECT COUNT(*) AS attempts, COALESCE(SUM(o.units), 0) AS neurons,
         -- The founder's AI Studio testing: its own cap, outside the shared one.
         COALESCE(SUM(o.account_id IS ?9 AND o.units=${TESTING_UNITS}), 0) AS testing,
         COALESCE(SUM(o.account_id IS ?9 AND o.units=${TESTING_UNITS} AND o.state<>'released'), 0) AS testing_used
  FROM clock JOIN account_operations o ON o.day=clock.day
), spent AS MATERIALIZED (
  SELECT actor.*,
         COALESCE((SELECT count FROM generation_quota WHERE day = actor.day), 0) AS attempts,
         (SELECT count FROM generation_quota WHERE day = '!neurons:' || actor.day) AS neurons,
         -- Photo checks share the Neuron ceiling but are not generation attempts (#176).
         COALESCE((SELECT count FROM generation_quota WHERE day = '!photo:' || actor.day), 0) AS photo,
         canonical_day.attempts AS canonical_attempts, canonical_day.neurons AS canonical_neurons,
         canonical_day.testing, canonical_day.testing_used
    FROM actor CROSS JOIN canonical_day
), decision AS MATERIALIZED (
 SELECT spent.*,
 CASE
   WHEN NOT ${safeCounter("spent.attempts")}
     OR NOT ${safeCounter("COALESCE(spent.neurons,0)")}
     OR NOT ${safeCounter("spent.photo")}
     OR COALESCE(spent.neurons,0)<spent.attempts
     OR (spent.attempts=0 AND COALESCE(spent.neurons,0)<>0)
     OR spent.attempts<spent.canonical_attempts
     OR COALESCE(spent.neurons,0)<spent.canonical_neurons THEN 'unknown'
   WHEN EXISTS (
     SELECT 1 FROM account_operations active WHERE active.account_id=spent.account_id
       AND active.state IN ('reserved','dispatched','unknown')
   ) THEN 'active'
   WHEN spent.account_id IS NOT ?9 AND (
     SELECT COUNT(*) FROM account_operations personal WHERE personal.account_id=spent.account_id
       AND personal.kind=?5 AND personal.day=spent.day AND personal.state<>'released'
   ) >= CASE ?5 WHEN 'generation' THEN 2 WHEN 'refine' THEN 3 END
     THEN CASE ?5 WHEN 'generation' THEN 'personal_generate' ELSE 'personal_refine' END
   -- Only the attempt cap differs; the shared compute ceiling below holds for both.
   WHEN spent.account_id IS ?9 AND ?7=${TESTING_UNITS} AND spent.testing_used >= ${DAILY_TESTING_LIMIT}
     THEN 'testing_attempts'
   WHEN NOT (spent.account_id IS ?9 AND ?7=${TESTING_UNITS})
     AND spent.attempts - spent.testing >= ${DAILY_ATTEMPT_LIMIT} THEN 'shared_attempts'
   WHEN COALESCE(spent.neurons,0) + spent.photo > ${DAILY_NEURON_LIMIT} - ?7 THEN 'shared_compute'
   ELSE 'eligible'
 END AS reason
 FROM spent
)
`;

const RESERVE_FREE = `${RESERVE_CONTEXT}
INSERT INTO account_operations
  (account_id, op_key, receipt, kind, day, fingerprint, units, plan, state, created_at, updated_at)
SELECT account_id, ?3, ?4, ?5, day, ?6, ?7, 'free', 'reserved', now, now
FROM decision WHERE reason='eligible'
ON CONFLICT (account_id, op_key) DO NOTHING
RETURNING account_id, op_key, receipt, kind, state, day
`;

// This same-batch status is only used if no original or inserted row exists.
const REFUSAL_FREE = `${RESERVE_CONTEXT}
SELECT account_id,day,reason FROM decision
WHERE NOT EXISTS (
  SELECT 1 FROM account_operations o WHERE o.account_id=decision.account_id AND o.op_key=?3
)
`;
const limitReasons = new Set([
  "personal_generate",
  "personal_refine",
  "shared_attempts",
  "shared_compute",
  "testing_attempts",
]);

const RECEIPT_FREE = `
SELECT o.account_id, o.op_key, o.receipt, o.kind, o.state, o.day, o.fingerprint, o.units
  FROM account_operations o
  JOIN auth_accounts a ON a.id = o.account_id
  JOIN auth_account_sessions s ON s.account_id = a.id
  JOIN public_oauth_session_links l ON l.digest = s.digest
  JOIN public_oauth_flows f ON f.state_digest = l.state_digest AND f.phase = 2
 WHERE s.digest = ?1 AND a.id = ?2 AND a.issuer = 'https://accounts.google.com'
   AND s.revoked = 0 AND s.expires_at > CAST(unixepoch('subsec')*1000 AS INTEGER)
   AND a.active = 1 AND o.op_key = ?3 AND o.plan = 'free'
   /*SOURCE_FENCE*/
`;

const IDENTIFIER = /^[A-Za-z0-9_-]{16,128}$/;
const DIGEST = /^[A-Za-z0-9_+/=-]{16,128}$/;
const FP = /^[0-9a-f]{64}$/;
const withFence = (sql, fence, start) =>
  sql.replace("/*SOURCE_FENCE*/", sourceFenceSql(fence, start));

export async function reserveFreeOperation(
  db,
  { sessionDigest, accountId, opKey, receipt, kind, fingerprint, units, sourceFence },
  founderAccount = null,
) {
  if (
    typeof sessionDigest !== "string" ||
    !DIGEST.test(sessionDigest) ||
    typeof accountId !== "string" ||
    !accountId ||
    accountId.length > 128 ||
    typeof opKey !== "string" ||
    !IDENTIFIER.test(opKey) ||
    typeof receipt !== "string" ||
    !IDENTIFIER.test(receipt) ||
    typeof fingerprint !== "string" ||
    !FP.test(fingerprint) ||
    !["generation", "refine"].includes(kind) ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > DAILY_NEURON_LIMIT
  )
    return { status: "not_admitted" };

  // One D1 transaction: for a new intentional request only, reconcile at most
  // one same-account never-dispatched, stale Free reservation; then reserve
  // normally. Reconciliation never changes shared counters. An original
  // operation replay (including a conflicting reuse) does not reconcile.
  // A lost or ambiguous response does not permit dispatch.
  try {
    // D1 checks that this server-side window is still the database's current
    // UTC day on each statement. Never describe a refusal from the next day.
    const expectedDay = new Date().toISOString().slice(0, 10);
    const args = [
      sessionDigest,
      accountId,
      opKey,
      receipt,
      kind,
      fingerprint,
      units,
      expectedDay,
      founderAllowanceAccount(founderAccount),
    ];
    const batch = await db.batch([
      db
        .prepare(withFence(RECLAIM_PRIOR_FREE, sourceFence, 5))
        .bind(sessionDigest, accountId, opKey, expectedDay, ...sourceFenceArgs(sourceFence)),
      db
        .prepare(withFence(RESERVE_FREE, sourceFence, 10))
        .bind(...args, ...sourceFenceArgs(sourceFence)),
      db
        .prepare(withFence(RECEIPT_FREE, sourceFence, 4))
        .bind(sessionDigest, accountId, opKey, ...sourceFenceArgs(sourceFence)),
      db
        .prepare(withFence(REFUSAL_FREE, sourceFence, 10))
        .bind(...args, ...sourceFenceArgs(sourceFence)),
    ]);
    if (
      !Array.isArray(batch) ||
      batch.length !== 4 ||
      batch.some(
        (entry) =>
          entry?.success !== true || !Array.isArray(entry.results) || entry.results.length > 1,
      )
    )
      return { status: "unknown" };
    const [recovered, inserted, original, refused] = batch;
    if (recovered.results.length) {
      const entry = recovered.results[0];
      if (
        !entry ||
        entry.account_id !== accountId ||
        typeof entry.op_key !== "string" ||
        !IDENTIFIER.test(entry.op_key) ||
        entry.op_key === opKey ||
        entry.state !== "released"
      )
        return { status: "unknown" };
    }
    const row = inserted.results[0];
    const previous = original.results[0];
    const valid = (value) =>
      value &&
      value.account_id === accountId &&
      value.op_key === opKey &&
      typeof value.receipt === "string" &&
      IDENTIFIER.test(value.receipt) &&
      typeof value.day === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
      ["generation", "refine"].includes(value.kind) &&
      ["reserved", "dispatched", "unknown", "finished", "failed_counted", "released"].includes(
        value.state,
      );
    if (inserted.results.length) {
      if (
        !valid(row) ||
        !valid(previous) ||
        row.kind !== kind ||
        row.receipt !== receipt ||
        row.state !== "reserved" ||
        previous.state !== "reserved" ||
        previous.receipt !== receipt ||
        previous.day !== row.day ||
        previous.kind !== kind ||
        previous.fingerprint !== fingerprint ||
        previous.units !== units
      )
        return { status: "unknown" };
      return { status: "reserved", row };
    }
    if (
      original.results.length &&
      (!valid(previous) ||
        typeof previous.fingerprint !== "string" ||
        !FP.test(previous.fingerprint) ||
        !Number.isSafeInteger(previous.units) ||
        previous.units < 1)
    )
      return { status: "unknown" };
    if (!previous) {
      const no = refused.results[0];
      if (
        !no ||
        no.account_id !== accountId ||
        no.day !== expectedDay ||
        (no.reason === "personal_generate" && kind !== "generation") ||
        (no.reason === "personal_refine" && kind !== "refine")
      )
        return { status: "not_admitted" };
      return no.reason === "active" || limitReasons.has(no.reason)
        ? { status: "not_admitted", reason: no.reason }
        : { status: "not_admitted" };
    }
    if (previous.kind !== kind || previous.fingerprint !== fingerprint || previous.units !== units)
      return { status: "conflict" };
    return {
      status: "original",
      row: {
        account_id: previous.account_id,
        op_key: previous.op_key,
        receipt: previous.receipt,
        kind: previous.kind,
        state: previous.state,
        day: previous.day,
      },
    };
  } catch {
    return { status: "unknown" };
  }
}
// Internal dispatcher boundary. The route must mint a fresh, unpredictable
// claim key privately, call the provider ONLY on a known "claimed" result,
// and never infer permission from the operation row or a retried response.
const CLAIM_FREE_DISPATCH = `
UPDATE account_operations
   SET state = 'dispatched', dispatch_key = ?8,
       updated_at = CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE account_id = ?2 AND op_key = ?3 AND receipt = ?4
   AND kind = ?5 AND fingerprint = ?6 AND units = ?7 AND plan = 'free'
   AND state = 'reserved' AND dispatch_key IS NULL AND day = date('now')
   AND created_at BETWEEN CAST(unixepoch('subsec')*1000 AS INTEGER) - 600000
                      AND CAST(unixepoch('subsec')*1000 AS INTEGER)
   AND EXISTS (
     SELECT 1 FROM auth_account_sessions s
     JOIN auth_accounts a ON a.id = s.account_id
     JOIN public_oauth_session_links l ON l.digest = s.digest
     JOIN public_oauth_flows f ON f.state_digest = l.state_digest AND f.phase = 2
     WHERE s.digest = ?1 AND a.id = ?2 AND a.issuer = 'https://accounts.google.com'
       AND s.revoked = 0 AND s.expires_at > CAST(unixepoch('subsec')*1000 AS INTEGER)
       AND a.active = 1
   )
/*SOURCE_FENCE*/
RETURNING account_id, op_key, receipt, state, dispatch_key
`;

// Settlement is for the trusted dispatcher only, using its private claim key
// and an authoritative provider result. Browser requests may not invoke it.
// It intentionally does not depend on a still-live browser session or day:
// users can sign out while an already-dispatched request is completing.
const SETTLE_FREE_DISPATCH = `
UPDATE account_operations
   SET state = ?5, updated_at = CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE account_id = ?1 AND op_key = ?2 AND receipt = ?3 AND dispatch_key = ?4
   AND plan = 'free' AND (state = 'dispatched' OR (state = 'unknown' AND ?5 <> 'unknown'))
/*SOURCE_FENCE*/
RETURNING account_id, op_key, receipt, state, dispatch_key
`;

function validDispatchIdentity({ accountId, opKey, receipt, claimKey }) {
  return (
    typeof accountId === "string" &&
    accountId.length > 0 &&
    accountId.length <= 128 &&
    [opKey, receipt, claimKey].every((id) => typeof id === "string" && IDENTIFIER.test(id))
  );
}

async function transition(db, sql, bindings, identity, expectedState, successStatus) {
  try {
    const result = await db
      .prepare(sql)
      .bind(...bindings)
      .all();
    if (result?.success !== true || !Array.isArray(result.results) || result.results.length > 1)
      return { status: "unknown" };
    if (result.results.length === 0) return { status: "no_transition" };
    const row = result.results[0];
    if (
      row?.account_id !== identity.accountId ||
      row.op_key !== identity.opKey ||
      row.receipt !== identity.receipt ||
      row.dispatch_key !== identity.claimKey ||
      row.state !== expectedState
    )
      return { status: "unknown" };
    return { status: successStatus };
  } catch {
    return { status: "unknown" };
  }
}

export async function claimFreeDispatch(db, request) {
  if (!validDispatchIdentity(request)) return { status: "no_transition" };
  const {
    sessionDigest,
    accountId,
    opKey,
    receipt,
    kind,
    fingerprint,
    units,
    claimKey,
    sourceFence,
  } = request;
  if (
    typeof sessionDigest !== "string" ||
    !DIGEST.test(sessionDigest) ||
    !["generation", "refine"].includes(kind) ||
    typeof fingerprint !== "string" ||
    !FP.test(fingerprint) ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > DAILY_NEURON_LIMIT
  )
    return { status: "no_transition" };
  try {
    return await transition(
      db,
      withFence(CLAIM_FREE_DISPATCH, sourceFence, 9),
      [
        sessionDigest,
        accountId,
        opKey,
        receipt,
        kind,
        fingerprint,
        units,
        claimKey,
        ...sourceFenceArgs(sourceFence),
      ],
      request,
      "dispatched",
      "claimed",
    );
  } catch {
    return { status: "unknown" };
  }
}

export async function settleFreeDispatch(db, request, authoritativeOutcome) {
  if (
    !validDispatchIdentity(request) ||
    !["finished", "failed_counted", "unknown"].includes(authoritativeOutcome)
  )
    return { status: "no_transition" };
  const { accountId, opKey, receipt, claimKey, sourceFence } = request;
  try {
    return await transition(
      db,
      withFence(SETTLE_FREE_DISPATCH, sourceFence, 6),
      [accountId, opKey, receipt, claimKey, authoritativeOutcome, ...sourceFenceArgs(sourceFence)],
      request,
      authoritativeOutcome,
      "settled",
    );
  } catch {
    return { status: "unknown" };
  }
}
