// Synthetic dispatch boundary only. No real provider, route or auth.
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../../src/generation.mjs";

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
  `CREATE TABLE fixture_public_operation (
    principal TEXT NOT NULL, op_key TEXT NOT NULL, project TEXT NOT NULL,
    expected_version INTEGER NOT NULL, fingerprint TEXT NOT NULL,
    day TEXT NOT NULL, units INTEGER NOT NULL CHECK (units > 0),
    PRIMARY KEY (principal, op_key)) STRICT`,
  `CREATE INDEX fixture_public_operation_day ON fixture_public_operation(principal, day)`,
  `CREATE TRIGGER fixture_public_charge AFTER INSERT ON fixture_public_operation BEGIN
    INSERT INTO generation_quota(day, count) VALUES (NEW.day, 1), ('!neurons:' || NEW.day, NEW.units)
      ON CONFLICT(day) DO UPDATE SET count = count + excluded.count;
  END`,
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

/** Offline sign-in-first reservation proof. Session and policy are seeded by the test. */
export async function reserveFixturePublicOperation(db, context, now) {
  const { session, project, version, key, fingerprint, units } = context;
  if (
    [session, project, key, fingerprint].some(
      (v) => typeof v !== "string" || !v || v.length > 128,
    ) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > 8640000000000000 ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > DAILY_NEURON_LIMIT
  )
    return "refused";
  const day = new Date(now).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "refused";

  try {
    const result = await db
      .prepare(
        `WITH spent AS MATERIALIZED (
          SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?7),0) AS attempts,
                 (SELECT count FROM generation_quota WHERE day='!neurons:' || ?7) AS units
        )
        INSERT INTO fixture_public_operation
          (principal, op_key, project, expected_version, fingerprint, day, units)
        SELECT s.principal, ?4, p.id, p.version, ?5, ?7, ?6
        FROM fixture_dispatch_session s
        JOIN fixture_admission a ON a.id=s.admission AND a.principal=s.principal
        JOIN fixture_dispatch_project p ON p.id=?2 AND p.principal=s.principal
        CROSS JOIN spent
        WHERE s.id=?1 AND s.kind='verified-account' AND s.revoked=0 AND s.expires>?8
          AND a.revoked=0 AND a.expires>?8 AND p.version=?3
          AND NOT EXISTS (
            SELECT 1 FROM fixture_public_operation o WHERE o.principal=s.principal AND o.day=?7
          )
          AND spent.attempts BETWEEN 0 AND ?9
          AND (spent.units IS NOT NULL OR spent.attempts=0)
          AND COALESCE(spent.units,0) BETWEEN 0 AND ?10
        ON CONFLICT(principal, op_key) DO NOTHING RETURNING op_key`,
      )
      .bind(
        session,
        project,
        version,
        key,
        fingerprint,
        units,
        day,
        now,
        DAILY_ATTEMPT_LIMIT - 1,
        DAILY_NEURON_LIMIT - units,
      )
      .all();
    if (result?.success !== true || !Array.isArray(result.results)) return "unknown";
    if (result.results.length === 0) return "refused";
    return result.results.length === 1 && result.results[0]?.op_key === key
      ? "reserved"
      : "unknown";
  } catch {
    return "unknown";
  }
}
