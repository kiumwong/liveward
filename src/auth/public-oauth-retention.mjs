// Public OAuth only. Canonical accounts are never deleted by this task.
// Keep replay/rate tombstones past the longest permitted (24h) admission window.
const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const age = 86400000;
export const publicRetentionSchema = [
  "CREATE TABLE public_oauth_cleanup_sessions (digest TEXT PRIMARY KEY) STRICT",
  "CREATE INDEX public_oauth_challenge_issued ON public_oauth_challenges(issued_at)",
  "CREATE INDEX public_oauth_challenge_browser_issued ON public_oauth_challenges(browser_digest,issued_at)",
  "CREATE INDEX public_oauth_flow_expiry ON public_oauth_flows(expires_at)",
];

// One bounded transaction; never retry an ambiguous outcome in the same request.
// Database time, not a caller timestamp, determines expiration and retention.
export async function prunePublicOAuth(db, options = {}) {
  const { limit = 50, attemptAge = age, sessionAge = null } = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return false;
  if (!Number.isSafeInteger(attemptAge) || attemptAge < age || attemptAge > 30 * age) return false;
  if (
    sessionAge !== null &&
    (!Number.isSafeInteger(sessionAge) || sessionAge < attemptAge || sessionAge > 90 * age)
  )
    return false;
  try {
    const statements = [
      db
        .prepare(
          `UPDATE public_oauth_flows SET phase=3,verifier='',nonce=''
        WHERE state_digest IN (SELECT state_digest FROM public_oauth_flows
        WHERE phase IN (0,1) AND expires_at<=${now} ORDER BY expires_at LIMIT ?1)`,
        )
        .bind(limit),
    ];
    if (sessionAge !== null) {
      // Preserve ownership evidence until the session is eligible for deletion.
      // Queue the exact bounded set within this atomic D1 batch; no controlled sessions.
      const select = `INSERT INTO public_oauth_cleanup_sessions(digest)
          SELECT s.digest FROM auth_account_sessions s JOIN public_oauth_session_links l ON l.digest=s.digest
          JOIN public_oauth_flows f ON f.state_digest=l.state_digest
          WHERE s.expires_at<=${now}-?1 AND f.created_at<=${now}-?2
          ORDER BY s.expires_at,s.digest LIMIT ?3`;
      const clearLinks =
        "DELETE FROM public_oauth_session_links WHERE digest IN (SELECT digest FROM public_oauth_cleanup_sessions)";
      const clearSessions =
        "DELETE FROM auth_account_sessions WHERE digest IN (SELECT digest FROM public_oauth_cleanup_sessions)";
      const clearExpiredProofs = `DELETE FROM public_account_reconfirmation WHERE session_digest IN (
        SELECT session_digest FROM public_account_reconfirmation
        WHERE expires_at<=unixepoch() ORDER BY expires_at,session_digest LIMIT ?1)`;
      statements.push(
        db.prepare(clearExpiredProofs).bind(limit),
        db.prepare(select).bind(sessionAge, attemptAge, limit),
        db.prepare(clearLinks).bind(),
        db.prepare(clearSessions).bind(),
        db.prepare("DELETE FROM public_oauth_cleanup_sessions").bind(),
      );
    } else {
      statements.push(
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
          .bind(attemptAge, limit),
      );
    }
    statements.push(
      db
        .prepare(
          `DELETE FROM public_oauth_flows WHERE state_digest IN (
        SELECT f.state_digest FROM public_oauth_flows f
        WHERE f.created_at<=${now}-?1 AND f.expires_at<=${now}
        AND NOT EXISTS (SELECT 1 FROM public_oauth_session_links l WHERE l.state_digest=f.state_digest)
        ORDER BY f.created_at LIMIT ?2)`,
        )
        .bind(attemptAge, limit),
      db
        .prepare(
          `DELETE FROM public_oauth_challenges WHERE intent IN (
        SELECT c.intent FROM public_oauth_challenges c
        WHERE c.issued_at<=${now}-?1 AND c.expires_at<=${now}
        AND NOT EXISTS (SELECT 1 FROM public_oauth_flows f WHERE f.challenge_intent=c.intent)
        ORDER BY c.issued_at LIMIT ?2)`,
        )
        .bind(attemptAge, limit),
    );
    const batch = await db.batch(statements);
    return (
      Array.isArray(batch) &&
      batch.length === statements.length &&
      batch.every((r) => r?.success === true)
    );
  } catch {
    return false;
  }
}

// Scheduled entry point: disabled until the founder-approved policy is configured.
export async function runPublicAuthCleanup(env, prune = prunePublicOAuth) {
  if (env.PUBLIC_AUTH_CLEANUP_ENABLED !== "true") return "disabled";
  const attemptHours = Number(env.PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS);
  const sessionHours = Number(env.PUBLIC_AUTH_SESSION_RETENTION_HOURS);
  if (!Number.isSafeInteger(attemptHours) || attemptHours < 24 || attemptHours > 720)
    return "invalid_policy";
  if (!Number.isSafeInteger(sessionHours) || sessionHours < attemptHours || sessionHours > 2160)
    return "invalid_policy";
  if (!env.DB) return "unavailable";
  const ok = await prune(env.DB, {
    limit: 50,
    attemptAge: attemptHours * 3600000,
    sessionAge: sessionHours * 3600000,
  });
  return ok ? "completed" : "unavailable";
}
