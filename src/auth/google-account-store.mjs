// D1 component for Google callback's trusted, already-verified identity.
// Install only on the coordinated auth branch after schema review. No live route.
const google = "https://accounts.google.com";
const digestPattern = /^[A-Za-z0-9_-]{43}$/;
const maxSessionMs = 86_400_000;

export const googleAccountSchema = [
  `CREATE TABLE auth_accounts (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    UNIQUE (issuer, subject)
  ) STRICT`,
  `CREATE TABLE auth_account_sessions (
    digest TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES auth_accounts(id),
    expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL CHECK (revoked IN (0, 1))
  ) STRICT`,
  `CREATE TABLE auth_login_flows (
    digest TEXT PRIMARY KEY, previous_digest TEXT, expires_at INTEGER NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1)),
    minted_digest TEXT
  ) STRICT`,
  "CREATE INDEX auth_login_flows_prior ON auth_login_flows(previous_digest)",
  `CREATE TABLE auth_login_write (
    digest TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
    candidate TEXT NOT NULL, previous_digest TEXT, expires_at INTEGER NOT NULL,
    flow_digest TEXT NOT NULL
  ) STRICT`,
  `CREATE TRIGGER auth_login_commit AFTER INSERT ON auth_login_write BEGIN
    INSERT INTO auth_accounts(id, issuer, subject, active)
      VALUES (NEW.candidate, NEW.issuer, NEW.subject, 1)
      ON CONFLICT(issuer, subject) DO NOTHING;
    INSERT INTO auth_account_sessions(digest, account_id, expires_at, revoked)
      SELECT NEW.digest, id, NEW.expires_at, 0 FROM auth_accounts
        WHERE issuer=NEW.issuer AND subject=NEW.subject AND active=1;
    UPDATE auth_account_sessions SET revoked=1 WHERE digest=NEW.previous_digest;
    UPDATE auth_login_flows SET minted_digest=NEW.digest WHERE digest=NEW.flow_digest;
    DELETE FROM auth_login_write WHERE digest=NEW.digest;
  END`,
];

const isDigest = (v) => typeof v === "string" && digestPattern.test(v);
const validTime = (v) => Number.isSafeInteger(v) && v >= 0;

export function createD1GoogleAccountStore(db) {
  return {
    // Standalone sign-in and same-account rotation only. An active guest draft
    // needs the explicit claim transaction; do not treat a guest as an account.
    async openFlow({ flowDigest, previousDigest, now, expiresAt }) {
      if (
        !isDigest(flowDigest) ||
        (previousDigest !== null && !isDigest(previousDigest)) ||
        !validTime(now) ||
        !validTime(expiresAt) ||
        expiresAt <= now ||
        expiresAt - now > 600_000
      )
        return false;
      try {
        const r = await db
          .prepare(
            "INSERT INTO auth_login_flows(digest, previous_digest, expires_at) VALUES (?, ?, ?) RETURNING digest",
          )
          .bind(flowDigest, previousDigest, expiresAt)
          .all();
        return (
          r?.success === true && r.results?.length === 1 && r.results[0]?.digest === flowDigest
        );
      } catch {
        return false;
      }
    },
    async commitLogin({ identity, previousDigest, digest, flowDigest, now, expiresAt }) {
      if (
        identity?.issuer !== google ||
        typeof identity.subject !== "string" ||
        !/^[\x21-\x7e]{1,255}$/.test(identity.subject) ||
        !isDigest(digest) ||
        !isDigest(flowDigest) ||
        (previousDigest !== null && !isDigest(previousDigest)) ||
        previousDigest === digest ||
        !validTime(now) ||
        !validTime(expiresAt) ||
        expiresAt <= now ||
        expiresAt - now > maxSessionMs
      )
        return false;
      try {
        const result = await db
          .prepare(
            `INSERT INTO auth_login_write
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?8
            WHERE NOT EXISTS (
              SELECT 1 FROM auth_accounts a WHERE a.issuer=?2 AND a.subject=?3 AND a.active=0
            )
            AND EXISTS (
              SELECT 1 FROM auth_login_flows f
              WHERE f.digest=?8 AND f.previous_digest IS ?5 AND f.expires_at>?7
                AND f.cancelled=0 AND f.minted_digest IS NULL
            )
            AND (?5 IS NULL OR EXISTS (
              SELECT 1 FROM auth_account_sessions s
              JOIN auth_accounts a ON a.id=s.account_id AND a.active=1
              WHERE s.digest=?5 AND s.revoked=0 AND s.expires_at>?7
                AND a.issuer=?2 AND a.subject=?3
            ))
            RETURNING digest`,
          )
          .bind(
            digest,
            google,
            identity.subject,
            crypto.randomUUID(),
            previousDigest,
            expiresAt,
            now,
            flowDigest,
          )
          .all();
        return (
          result?.success === true &&
          result.results?.length === 1 &&
          result.results[0]?.digest === digest
        );
      } catch {
        // Refuse the cookie. Unknown acknowledgment is never a retry signal.
        return false;
      }
    },
    async lookupActive(digest) {
      if (!isDigest(digest)) return null;
      const row = await db
        .prepare(
          `SELECT a.id, s.expires_at FROM auth_account_sessions s
          JOIN auth_accounts a ON a.id=s.account_id AND a.active=1
          WHERE s.digest=? AND s.revoked=0`,
        )
        .bind(digest)
        .first();
      if (!row) return null;
      // Expiry is checked against trusted current time by getSession.
      return {
        principalId: row.id,
        principalKind: "account",
        revoked: false,
        expiresAt: row.expires_at,
        principal: {
          id: row.id,
          kind: "account",
          active: true,
          role: "member",
        },
      };
    },
    async cancelLoginAndRevoke({ flowDigest, sessionDigest }) {
      if (
        (flowDigest !== null && !isDigest(flowDigest)) ||
        (sessionDigest !== null && !isDigest(sessionDigest))
      )
        return false;
      try {
        const results = await db.batch([
          db
            .prepare(
              `UPDATE auth_login_flows SET cancelled=1
             WHERE (digest=?1 AND (previous_digest IS ?2 OR minted_digest=?2))
                OR (?2 IS NOT NULL AND previous_digest=?2)`,
            )
            .bind(flowDigest, sessionDigest),
          db
            .prepare(
              `UPDATE auth_account_sessions SET revoked=1
             WHERE digest=?2 OR digest IN (
               SELECT minted_digest FROM auth_login_flows WHERE cancelled=1 AND (
                 (digest=?1 AND (previous_digest IS ?2 OR minted_digest=?2))
                 OR (?2 IS NOT NULL AND previous_digest=?2)
               )
             )`,
            )
            .bind(flowDigest, sessionDigest),
        ]);
        return results.length === 2 && results.every((r) => r.success === true);
      } catch {
        return false;
      }
    },
    async revoke(digest) {
      if (!isDigest(digest)) return false;
      return this.cancelLoginAndRevoke({
        flowDigest: null,
        sessionDigest: digest,
      });
    },
  };
}
