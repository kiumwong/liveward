// Synthetic dispatch boundary only. No real provider, route or auth.
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../../src/worker.mjs";

export const dispatchSchema = [
  `CREATE TABLE fixture_dispatch_session (id TEXT PRIMARY KEY, principal TEXT NOT NULL,
    admission TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('guest', 'verified-account'))) STRICT`,
  `CREATE TABLE fixture_dispatch_project (id TEXT PRIMARY KEY, principal TEXT NOT NULL,
    version INTEGER NOT NULL) STRICT`,
  `CREATE TABLE fixture_dispatch_binding (admission TEXT NOT NULL, op_key TEXT NOT NULL,
    project TEXT NOT NULL, expected_version INTEGER NOT NULL, provider TEXT NOT NULL,
    PRIMARY KEY (admission, op_key)) STRICT`,
  `CREATE TABLE fixture_dispatch_capacity (provider TEXT PRIMARY KEY, verified INTEGER NOT NULL,
    checked_at INTEGER NOT NULL, expires INTEGER NOT NULL, units INTEGER NOT NULL) STRICT`,
  `CREATE TABLE fixture_dispatch_permit (admission TEXT NOT NULL, op_key TEXT NOT NULL,
    claimed_at INTEGER NOT NULL, PRIMARY KEY (admission, op_key)) STRICT`,
];

export async function claimFixtureDispatch(db, context, now) {
  const { session, admission, key, fingerprint } = context;
  if (
    [session, admission, key, fingerprint].some(
      (v) => typeof v !== "string" || !v || v.length > 128,
    ) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > 8640000000000000
  )
    return "refused";
  const day = new Date(now).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "refused";
  try {
    const result = await db
      .prepare(
        `INSERT INTO fixture_dispatch_permit(admission, op_key, claimed_at)
        SELECT r.admission,r.op_key,?5
        FROM fixture_invite_reservation r
        JOIN fixture_admission a ON a.id=r.admission
        JOIN fixture_dispatch_session s ON s.admission=a.id AND s.principal=a.principal
        JOIN fixture_dispatch_binding b ON b.admission=r.admission AND b.op_key=r.op_key
        JOIN fixture_dispatch_project p ON p.id=b.project AND p.principal=a.principal
        JOIN fixture_dispatch_capacity c ON c.provider=b.provider
        JOIN generation_quota q ON q.day=r.day
        JOIN generation_quota n ON n.day='!neurons:' || r.day
        WHERE s.id=?1 AND r.admission=?2 AND r.op_key=?3 AND r.fingerprint=?4
          AND s.kind='verified-account' AND s.revoked=0 AND s.expires>?5
          AND a.revoked=0 AND a.expires>?5
          AND r.day=?6 AND p.version=b.expected_version
          AND c.verified=1 AND c.checked_at<=?5 AND c.expires>?5 AND c.units>=r.units
          AND typeof(q.count)='integer' AND q.count BETWEEN 1 AND ?7
          AND typeof(n.count)='integer' AND n.count BETWEEN r.units AND ?8
        ON CONFLICT(admission, op_key) DO NOTHING RETURNING claimed_at`,
      )
      .bind(session, admission, key, fingerprint, now, day, DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT)
      .all();
    if (result?.success !== true || !Array.isArray(result.results)) return "unknown";
    if (result.results.length === 0) return "refused";
    return result.results.length === 1 && result.results[0]?.claimed_at === now
      ? "permitted"
      : "unknown";
  } catch {
    // Unknown acknowledgment never returns a permit. The committed row, if
    // any, remains single-use and is never a reason to send a provider call.
    return "unknown";
  }
}
