// Offline storage experiment. No provider handoff, browser route or migration.
import { initClaim } from "./claim-fixture.mjs";

export function projectClaimSchema() {
  let original = "";
  initClaim({ exec: (sql) => (original = sql) });
  return [
    ...original
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean),
    `CREATE TABLE fixture_verified_handoff (
      handoff TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
      initiating_session TEXT NOT NULL, confirmed INTEGER NOT NULL CHECK(confirmed IN (0,1)),
      expires INTEGER NOT NULL
    ) STRICT`,
    `CREATE TABLE fixture_claim_staging (
      handoff TEXT PRIMARY KEY, account TEXT NOT NULL, guest TEXT NOT NULL,
      project TEXT NOT NULL, draft TEXT NOT NULL, version INTEGER NOT NULL,
      prior_session TEXT NOT NULL, next_session TEXT NOT NULL, next_expiry INTEGER NOT NULL
    ) STRICT`,
    `CREATE TRIGGER fixture_commit_claim AFTER INSERT ON fixture_claim_staging BEGIN
      UPDATE projects SET kind='account',owner=NEW.account
        WHERE id=NEW.project AND kind='guest' AND owner=NEW.guest
          AND draft=NEW.draft AND version=NEW.version AND live IS NULL;
      UPDATE handoffs SET state='claimed' WHERE id=NEW.handoff AND state='pending';
      UPDATE sessions SET revoked=1 WHERE digest=NEW.prior_session AND revoked=0;
      INSERT INTO sessions VALUES(NEW.next_session,'account',NEW.account,NEW.next_expiry,0);
      INSERT INTO outcomes VALUES(NEW.handoff,NEW.account,NEW.project,NEW.draft,NEW.version);
      DELETE FROM fixture_claim_staging WHERE handoff=NEW.handoff;
    END`,
  ];
}

const id = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
export async function commitFixtureClaim(db, verified, now) {
  const { handoff, previousDigest, nextDigest, expires } = verified;
  if (
    ![handoff, previousDigest, nextDigest].every(id) ||
    previousDigest === nextDigest ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(expires) ||
    expires <= now ||
    expires - now > 86400000
  )
    return "refused";
  try {
    const result = await db
      .prepare(
        `INSERT INTO fixture_claim_staging
      SELECT h.id,i.account_id,s.owner,p.id,p.draft,p.version,s.digest,?3,?4
      FROM handoffs h
      JOIN fixture_verified_handoff v ON v.handoff=h.id AND v.initiating_session=h.session
      JOIN identities i ON i.issuer=v.issuer AND i.subject=v.subject
      JOIN sessions s ON s.digest=h.session
      JOIN admissions a ON a.guest=s.owner
      JOIN projects p ON p.id=h.project
      WHERE h.id=?1 AND h.session=?2 AND h.state='pending' AND h.expires>?5
        AND v.issuer='https://accounts.google.com' AND v.confirmed=1 AND v.expires>?5
        AND i.active=1 AND s.kind='guest' AND s.revoked=0 AND s.expires>?5
        AND a.active=1 AND a.expires>?5 AND p.kind='guest' AND p.owner=s.owner
        AND p.draft=h.draft AND p.version=h.version AND p.live IS NULL
        AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.id=h.id)
      RETURNING handoff`,
      )
      .bind(handoff, previousDigest, nextDigest, expires, now)
      .all();
    if (result?.success !== true || !Array.isArray(result.results)) return "unknown";
    if (result.results.length === 0) return "refused";
    return result.results.length === 1 && result.results[0]?.handoff === handoff
      ? "claimed"
      : "unknown";
  } catch {
    return "unknown";
  }
}

export async function lookupFixtureClaim(db, handoff, accountSession, now) {
  if (![handoff, accountSession].every(id) || !Number.isSafeInteger(now) || now < 0) return null;
  return db
    .prepare(
      `SELECT o.project,o.draft,o.version FROM outcomes o
    JOIN sessions s ON s.owner=o.account AND s.kind='account'
    JOIN identities i ON i.account_id=o.account
    JOIN projects p ON p.id=o.project AND p.kind='account' AND p.owner=o.account
    WHERE o.id=?1 AND s.digest=?2 AND s.revoked=0 AND s.expires>?3 AND i.active=1`,
    )
    .bind(handoff, accountSession, now)
    .first();
}
