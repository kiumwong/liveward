// Read-only projection of the existing canonical #128 schema.
// This module is only wired to local synthetic candidate fixtures for now.
import { founderAllowanceAccount } from "./founder-personal-allowance.mjs";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "./generation.mjs";
import { TESTING_UNITS } from "./gemini-testing.mjs";

const SQL = `
WITH clock AS MATERIALIZED (
 SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now, date('now') AS day
), actor AS MATERIALIZED (
 SELECT a.id AS account_id,s.digest,clock.now,clock.day
 FROM auth_account_sessions s JOIN auth_accounts a ON a.id=s.account_id
 JOIN public_oauth_session_links l ON l.digest=s.digest
 JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
 CROSS JOIN clock
 WHERE s.digest=?1 AND a.id=?2 AND a.issuer='https://accounts.google.com'
 AND s.revoked=0 AND s.expires_at>clock.now AND a.active=1
), canonical_day AS MATERIALIZED (
 SELECT COUNT(*) AS attempts, COALESCE(SUM(o.units), 0) AS neurons,
 COALESCE(SUM(o.account_id IS ?3 AND o.units=${TESTING_UNITS}), 0) AS testing
 FROM clock JOIN account_operations o ON o.day=clock.day
)
SELECT actor.*, (actor.account_id IS ?3) AS personal_unlimited,
 (SELECT COUNT(*) FROM account_operations o WHERE o.account_id=actor.account_id
 AND o.day=actor.day AND o.kind='generation' AND o.state<>'released') AS used_generate,
 (SELECT COUNT(*) FROM account_operations o WHERE o.account_id=actor.account_id
 AND o.day=actor.day AND o.kind='refine' AND o.state<>'released') AS used_refine,
 EXISTS(SELECT 1 FROM account_operations o WHERE o.account_id=actor.account_id
 AND o.state IN ('reserved','dispatched','unknown')) AS in_flight,
 (SELECT count FROM generation_quota WHERE day=actor.day) AS attempts,
 (SELECT count FROM generation_quota WHERE day='!neurons:'||actor.day) AS neurons,
 COALESCE((SELECT count FROM generation_quota WHERE day='!photo:'||actor.day),0) AS photo
 ,canonical_day.attempts AS canonical_attempts,
 canonical_day.neurons AS canonical_neurons,
 canonical_day.testing
FROM actor CROSS JOIN canonical_day
`;
export async function readFreeQuota(db, ctx, founderAccount = null) {
  try {
    const result = await db
      .withSession("first-primary")
      .prepare(SQL)
      .bind(ctx.sessionDigest, ctx.accountId, founderAllowanceAccount(founderAccount))
      .all();
    if (result?.success !== true || !Array.isArray(result.results) || result.results.length !== 1)
      return { status: "unknown" };
    const r = result.results[0];
    const counted = (n) => Number.isSafeInteger(n) && n >= 0;
    const attempts = r.attempts === null ? 0 : r.attempts;
    const neurons = r.neurons === null ? 0 : r.neurons;
    if (
      r.account_id !== ctx.accountId ||
      r.digest !== ctx.sessionDigest ||
      !Number.isSafeInteger(r.now) ||
      r.now < 0 ||
      !counted(r.used_generate) ||
      !counted(r.used_refine) ||
      !counted(r.canonical_attempts) ||
      !counted(r.canonical_neurons) ||
      !counted(r.testing) ||
      ![0, 1].includes(r.in_flight) ||
      ![0, 1].includes(r.personal_unlimited) ||
      !counted(attempts) ||
      !counted(neurons) ||
      !counted(r.photo) ||
      (attempts === 0 && neurons !== 0) ||
      neurons < attempts ||
      attempts < r.canonical_attempts ||
      neurons < r.canonical_neurons ||
      r.canonical_attempts < r.used_generate + r.used_refine
    )
      return { status: "unknown" };
    const next = new Date((Math.floor(r.now / 86400000) + 1) * 86400000).toISOString();
    if (new Date(r.now).toISOString().slice(0, 10) !== r.day) return { status: "unknown" };
    const shared = Math.max(0, DAILY_ATTEMPT_LIMIT - (attempts - r.testing));
    const unlimited = r.personal_unlimited === 1;
    return {
      ...ctx,
      ...(unlimited ? { personalUnlimited: true } : {}),
      status: "known",
      observedAtMs: r.now,
      resetAtUtc: next,
      generateRemaining: unlimited ? shared : Math.max(0, 2 - r.used_generate),
      refineRemaining: unlimited ? shared : Math.max(0, 3 - r.used_refine),
      sharedAttemptsRemaining: shared,
      sharedComputeExhausted: neurons + r.photo >= DAILY_NEURON_LIMIT,
      inFlight: r.in_flight === 1,
    };
  } catch {
    return { status: "unknown" };
  }
}
