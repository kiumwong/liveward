// Public OAuth only. Never delete canonical accounts or sessions here.
// Keep replay/rate tombstones past the longest permitted (24h) admission window.
const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const age = 86400000;
export const publicRetentionSchema = [
  "CREATE INDEX public_oauth_challenge_issued ON public_oauth_challenges(issued_at)",
  "CREATE INDEX public_oauth_challenge_browser_issued ON public_oauth_challenges(browser_digest,issued_at)",
  "CREATE INDEX public_oauth_flow_expiry ON public_oauth_flows(expires_at)",
];

// One bounded transaction; never retry an ambiguous outcome in the same request.
// Database time, not a caller timestamp, determines expiration and retention.
export async function prunePublicOAuth(db, { limit = 50 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return false;
  try {
    const batch = await db.batch([
      db
        .prepare(
          `UPDATE public_oauth_flows SET phase=3,verifier='',nonce=''
        WHERE state_digest IN (SELECT state_digest FROM public_oauth_flows
        WHERE phase IN (0,1) AND expires_at<=${now} ORDER BY expires_at LIMIT ?1)`,
        )
        .bind(limit),
      db
        .prepare(
          `DELETE FROM public_oauth_session_links WHERE state_digest IN (
        SELECT l.state_digest FROM public_oauth_session_links l
        JOIN public_oauth_flows f ON f.state_digest=l.state_digest
        JOIN auth_account_sessions s ON s.digest=l.digest
        WHERE f.created_at<=${now}-?1 AND f.expires_at<=${now}
        AND (s.revoked=1 OR s.expires_at<=${now})
        ORDER BY f.created_at LIMIT ?2)`,
        )
        .bind(age, limit),
      db
        .prepare(
          `DELETE FROM public_oauth_flows WHERE state_digest IN (
        SELECT f.state_digest FROM public_oauth_flows f
        WHERE f.created_at<=${now}-?1 AND f.expires_at<=${now}
        AND NOT EXISTS (SELECT 1 FROM public_oauth_session_links l WHERE l.state_digest=f.state_digest)
        ORDER BY f.created_at LIMIT ?2)`,
        )
        .bind(age, limit),
      db
        .prepare(
          `DELETE FROM public_oauth_challenges WHERE intent IN (
        SELECT c.intent FROM public_oauth_challenges c
        WHERE c.issued_at<=${now}-?1 AND c.expires_at<=${now}
        AND NOT EXISTS (SELECT 1 FROM public_oauth_flows f WHERE f.challenge_intent=c.intent)
        ORDER BY c.issued_at LIMIT ?2)`,
        )
        .bind(age, limit),
    ]);
    return Array.isArray(batch) && batch.length === 4 && batch.every((r) => r?.success === true);
  } catch {
    return false;
  }
}
