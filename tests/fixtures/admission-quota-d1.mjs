// Offline only. The caller represents an already verified synthetic admission.
// No provider dispatch, production migration, route or auth is included.
export const schema = [
  `CREATE TABLE fixture_admission (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL CHECK (revoked IN (0, 1)),
    remaining INTEGER NOT NULL CHECK (remaining >= 0)
  ) STRICT`,
  `CREATE TABLE fixture_invite_reservation (
    admission TEXT NOT NULL, op_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
    day TEXT NOT NULL, units INTEGER NOT NULL CHECK (units > 0),
    PRIMARY KEY (admission, op_key)
  ) STRICT`,
  `CREATE TRIGGER fixture_invite_charge AFTER INSERT ON fixture_invite_reservation
  BEGIN
    INSERT INTO generation_quota(day, count) VALUES (NEW.day, 1), ('!neurons:' || NEW.day, NEW.units)
      ON CONFLICT(day) DO UPDATE SET count = count + excluded.count;
    UPDATE fixture_admission SET remaining = remaining - 1 WHERE id = NEW.admission;
  END`,
];

export async function reserveAdmission(db, request, { attempts, neurons }) {
  const { admission, principal, key, fingerprint, now, units } = request;
  if (
    [admission, principal, key, fingerprint].some(
      (v) => typeof v !== "string" || v.length === 0 || v.length > 128,
    ) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > 8640000000000000 ||
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    units > neurons
  ) {
    return "refused";
  }
  const day = new Date(now).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "refused";
  try {
    const [write, lookup] = await db.batch([
      db
        .prepare(
          `WITH current AS MATERIALIZED (
        SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?5), 0) AS attempts,
          (SELECT count FROM generation_quota WHERE day='!neurons:' || ?5) AS units
      )
      INSERT INTO fixture_invite_reservation(admission, op_key, fingerprint, day, units)
        SELECT a.id, ?3, ?4, ?5, ?6 FROM fixture_admission a, current c
        WHERE a.id=?1 AND a.principal=?2 AND a.revoked=0 AND a.expires>?7 AND a.remaining>0
          AND c.attempts BETWEEN 0 AND ?8
          AND (c.units IS NOT NULL OR c.attempts=0)
          AND COALESCE(c.units,0) BETWEEN 0 AND ?9
        ON CONFLICT(admission, op_key) DO NOTHING RETURNING op_key`,
        )
        .bind(
          admission,
          principal,
          key,
          fingerprint,
          day,
          units,
          now,
          attempts - 1,
          neurons - units,
        ),
      db
        .prepare(
          `SELECT r.fingerprint, r.units FROM fixture_invite_reservation r
        JOIN fixture_admission a ON a.id=r.admission
        WHERE r.admission=?1 AND a.principal=?2 AND r.op_key=?3`,
        )
        .bind(admission, principal, key),
    ]);
    if (write?.success !== true || lookup?.success !== true) return "unknown";
    const record = lookup.results?.[0];
    if (record && (record.fingerprint !== fingerprint || record.units !== units)) return "conflict";
    if (write.results?.length === 1 && record) return "reserved";
    return record ? "recorded" : "refused";
  } catch {
    // A transport failure is not proof of rollback. Reconcile the same key.
    return "unknown";
  }
}
