// Unmounted, purpose-specific reconfirmation intent. No account mutation.
// All arguments come from trusted cookie/intent adapters, never request JSON.
export const publicReconfirmationSchema = [
  `CREATE TABLE public_account_reconfirmation (
    session_digest TEXT PRIMARY KEY REFERENCES auth_account_sessions(digest) ON DELETE CASCADE,
    state_digest TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    phase INTEGER NOT NULL DEFAULT 0 CHECK (phase IN (0,1,2,3)),
    CHECK (expires_at=started_at+300)
  ) STRICT`,
  "CREATE INDEX public_account_reconfirmation_expiry ON public_account_reconfirmation(expires_at)",
];

const token = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
const validSession = `SELECT 1 FROM auth_account_sessions s
  JOIN auth_accounts a ON a.id=s.account_id
  JOIN public_oauth_session_links l ON l.digest=s.digest
  JOIN public_oauth_flows f ON f.state_digest=l.state_digest
  WHERE s.digest=?1 AND s.revoked=0 AND a.active=1 AND f.phase=2
    AND a.issuer='https://accounts.google.com'
    AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)`;

export function createPublicReconfirmationStore(db) {
  return {
    async issue({ sessionDigest, stateDigest, verifier, nonce }) {
      if (![sessionDigest, stateDigest, verifier, nonce].every(token)) return null;
      try {
        const result = await db
          .prepare(
            `INSERT INTO public_account_reconfirmation
            (session_digest,state_digest,subject,verifier,nonce,started_at,expires_at)
            SELECT ?1,?2,a.subject,?3,?4,unixepoch(),unixepoch()+300
            FROM auth_accounts a JOIN auth_account_sessions s ON s.account_id=a.id
            WHERE s.digest=?1 AND EXISTS (${validSession})
            ON CONFLICT(session_digest) DO UPDATE SET
              state_digest=excluded.state_digest,subject=excluded.subject,
              verifier=excluded.verifier,nonce=excluded.nonce,
              started_at=excluded.started_at,expires_at=excluded.expires_at,phase=0
            WHERE public_account_reconfirmation.expires_at<=unixepoch()
            RETURNING started_at,expires_at`,
          )
          .bind(sessionDigest, stateDigest, verifier, nonce)
          .all();
        if (result?.success !== true || result.results?.length !== 1) return null;
        const row = result.results[0];
        return { startedAt: row.started_at, expiresAt: row.expires_at };
      } catch {
        return null;
      }
    },
    async status({ sessionDigest }) {
      if (!token(sessionDigest)) return null;
      try {
        return await db
          .prepare(
            `SELECT a.subject,p.phase,p.expires_at FROM auth_accounts a
            JOIN auth_account_sessions s ON s.account_id=a.id
            LEFT JOIN public_account_reconfirmation p ON p.session_digest=s.digest
              AND p.expires_at>unixepoch()
            WHERE s.digest=?1 AND EXISTS (${validSession})`,
          )
          .bind(sessionDigest)
          .first();
      } catch {
        return null;
      }
    },
    async cancel({ sessionDigest }) {
      if (!token(sessionDigest)) return false;
      try {
        const result = await db
          .prepare(
            `UPDATE public_account_reconfirmation SET phase=3,verifier='',nonce=''
            WHERE session_digest=?1 AND expires_at>unixepoch()
              AND EXISTS (${validSession}) RETURNING session_digest`,
          )
          .bind(sessionDigest)
          .all();
        return result?.success === true && result.results?.length === 1;
      } catch {
        return false;
      }
    },
    async isActive({ sessionDigest, subject }) {
      if (!token(sessionDigest) || typeof subject !== "string" || !subject) return false;
      try {
        const row = await db
          .prepare(`SELECT 1 AS active WHERE EXISTS (${validSession} AND a.subject=?2)`)
          .bind(sessionDigest, subject)
          .first();
        return row?.active === 1;
      } catch {
        return false;
      }
    },
    async markVerified({ sessionDigest, stateDigest, subject }) {
      if (![sessionDigest, stateDigest].every(token) || typeof subject !== "string" || !subject)
        return false;
      try {
        const result = await db
          .prepare(
            `UPDATE public_account_reconfirmation SET phase=2,verifier='',nonce=''
            WHERE session_digest=?1 AND state_digest=?2 AND subject=?3 AND phase=1
              AND expires_at>unixepoch() AND EXISTS (${validSession} AND a.subject=?3)
            RETURNING state_digest`,
          )
          .bind(sessionDigest, stateDigest, subject)
          .all();
        return result?.success === true && result.results?.length === 1;
      } catch {
        return false;
      }
    },
    async consume({ sessionDigest, stateDigest }) {
      if (![sessionDigest, stateDigest].every(token)) return null;
      try {
        // Atomically claim the intent before exchange. Keep its replay fence
        // until expiry; verified completion scrubs the verifier and nonce.
        const result = await db
          .prepare(
            `UPDATE public_account_reconfirmation SET phase=1
            WHERE session_digest=?1 AND state_digest=?2 AND phase=0 AND expires_at>unixepoch()
              AND EXISTS (${validSession})
            RETURNING subject,verifier,nonce,started_at,expires_at`,
          )
          .bind(sessionDigest, stateDigest)
          .all();
        if (result?.success !== true || result.results?.length !== 1) return null;
        const row = result.results[0];
        return {
          verifier: row.verifier,
          nonce: row.nonce,
          expiresAt: row.expires_at,
          reconfirmation: { subject: row.subject, startedAt: row.started_at },
        };
      } catch {
        return null;
      }
    },
  };
}
