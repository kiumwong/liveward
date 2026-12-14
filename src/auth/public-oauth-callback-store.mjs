import { googleProfile } from "./google-identity.mjs";

// Proposed additive schema, not a production migration. Uses canonical
// auth_accounts/auth_account_sessions, but marks public-session provenance.
// Only standalone login from a browser with no account cookie is supported.
export const publicCallbackSchema = [
  `CREATE TABLE auth_google_profiles (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id) ON DELETE CASCADE,
    profile_json TEXT NOT NULL CHECK (json_valid(profile_json) AND json_type(profile_json)='object'),
    first_public_login_at INTEGER NOT NULL,
    last_public_login_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE public_oauth_session_links (
    state_digest TEXT PRIMARY KEY REFERENCES public_oauth_flows(state_digest),
    digest TEXT NOT NULL UNIQUE REFERENCES auth_account_sessions(digest)
  ) STRICT`,
  `CREATE TABLE public_oauth_login_write (
    state_digest TEXT PRIMARY KEY, browser_digest TEXT NOT NULL,
    digest TEXT NOT NULL, subject TEXT NOT NULL, candidate TEXT NOT NULL,
    expires_at INTEGER NOT NULL, profile_json TEXT NOT NULL
  ) STRICT`,
  `CREATE TRIGGER public_oauth_login_commit AFTER INSERT ON public_oauth_login_write BEGIN
    INSERT INTO auth_accounts(id,issuer,subject,active)
      VALUES (NEW.candidate,'https://accounts.google.com',NEW.subject,1)
      ON CONFLICT(issuer,subject) DO NOTHING;
    INSERT INTO auth_google_profiles(account_id,profile_json,first_public_login_at,last_public_login_at)
      SELECT id,NEW.profile_json,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)
      FROM auth_accounts WHERE issuer='https://accounts.google.com' AND subject=NEW.subject AND active=1
      ON CONFLICT(account_id) DO UPDATE SET profile_json=excluded.profile_json,last_public_login_at=excluded.last_public_login_at;
    INSERT INTO auth_account_sessions(digest,account_id,expires_at,revoked)
      SELECT NEW.digest,id,NEW.expires_at,0 FROM auth_accounts
      WHERE issuer='https://accounts.google.com' AND subject=NEW.subject AND active=1;
    INSERT INTO public_oauth_session_links(state_digest,digest) VALUES (NEW.state_digest,NEW.digest);
    UPDATE public_oauth_flows SET phase=2,verifier='',nonce='' WHERE state_digest=NEW.state_digest;
    DELETE FROM public_oauth_login_write WHERE state_digest=NEW.state_digest;
  END`,
];
const digest = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v);
const time = (v) => Number.isSafeInteger(v) && v >= 0;
// Database time fences delayed writes, in addition to caller-supplied time.
const dbNow = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const one = (result) => result?.success === true && result.results?.length === 1;

export function createPublicOAuthCallbackStore(db) {
  return {
    async consume({ mode, stateDigest, browserDigest, now }) {
      if (mode !== "public" || !digest(stateDigest) || !digest(browserDigest) || !time(now))
        return null;
      try {
        const r = await db
          .prepare(
            `UPDATE public_oauth_flows SET phase=1
          WHERE state_digest=?1 AND browser_digest=?2 AND phase=0
            AND expires_at>?3 AND expires_at>${dbNow}
          RETURNING verifier,nonce,expires_at`,
          )
          .bind(stateDigest, browserDigest, now)
          .all();
        if (!one(r)) return null;
        const row = r.results[0];
        return { verifier: row.verifier, nonce: row.nonce, expiresAt: row.expires_at / 1000 };
      } catch {
        return null;
      }
    },
    async commit({
      mode,
      stateDigest,
      browserDigest,
      identity,
      previousDigest,
      sessionDigest,
      now,
      expiresAt,
    }) {
      if (
        mode !== "public" ||
        previousDigest !== null ||
        !digest(stateDigest) ||
        !digest(browserDigest) ||
        !digest(sessionDigest) ||
        identity?.issuer !== "https://accounts.google.com" ||
        typeof identity.subject !== "string" ||
        !/^[\x21-\x7e]{1,255}$/.test(identity.subject) ||
        !time(now) ||
        !time(expiresAt) ||
        expiresAt <= now ||
        expiresAt - now > 3600000
      )
        return false;
      try {
        const r = await db
          .prepare(
            `INSERT INTO public_oauth_login_write
          SELECT ?1,?2,?3,?4,?5,?6,?8
          WHERE EXISTS (SELECT 1 FROM public_oauth_flows
            WHERE state_digest=?1 AND browser_digest=?2 AND phase=1 AND expires_at>?7 AND expires_at>${dbNow})
          AND ?6>${dbNow}
          AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE issuer='https://accounts.google.com' AND subject=?4 AND active=0)
          RETURNING digest`,
          )
          .bind(
            stateDigest,
            browserDigest,
            sessionDigest,
            identity.subject,
            crypto.randomUUID(),
            expiresAt,
            now,
            JSON.stringify(googleProfile(identity.profile)),
          )
          .all();
        return one(r) && r.results[0].digest === sessionDigest;
      } catch {
        return false;
      }
    },
    // A controlled session has no public provenance row and cannot authorize
    // a public capability. This lookup grants no capability by itself.
    async lookupPublicSession(sessionDigest, now) {
      if (!digest(sessionDigest) || !time(now)) return null;
      try {
        return await db
          .prepare(
            `SELECT a.id AS account_id,s.expires_at
          FROM public_oauth_session_links l JOIN auth_account_sessions s ON s.digest=l.digest
          JOIN auth_accounts a ON a.id=s.account_id
          WHERE s.digest=?1 AND s.revoked=0 AND a.active=1 AND s.expires_at>?2 AND s.expires_at>${dbNow}`,
          )
          .bind(sessionDigest, now)
          .first();
      } catch {
        return null;
      }
    },
    // Cancellation and a concurrent commit serialize. Keep replay tombstones.
    // This cancels only the exact flow bound to the public browser cookie.
    async cancel({ mode, stateDigest, browserDigest }) {
      if (mode !== "public" || !digest(stateDigest) || !digest(browserDigest)) return false;
      try {
        const r = await db.batch([
          db
            .prepare(
              `UPDATE auth_account_sessions SET revoked=1 WHERE digest IN (
            SELECT l.digest FROM public_oauth_session_links l JOIN public_oauth_flows f ON f.state_digest=l.state_digest
            WHERE f.state_digest=?1 AND f.browser_digest=?2)`,
            )
            .bind(stateDigest, browserDigest),
          db
            .prepare(
              `UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest=?1 AND browser_digest=?2`,
            )
            .bind(stateDigest, browserDigest),
        ]);
        return Array.isArray(r) && r.length === 2 && r.every((x) => x.success === true);
      } catch {
        return false;
      }
    },
  };
}
