// Read-only delivery fence, not an admission or settlement permission.
// The original claimed attempt must settle even when its session is revoked.
import { sourceFenceSql, sourceFenceArgs } from "./workspace/source-fence.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digestPattern = /^[A-Za-z0-9_-]{43}$/;

export function createAccountGenerationDelivery({ db, clock = Date.now, sourceFence } = {}) {
  return async ({ accountId, sessionDigest } = {}) => {
    if (
      typeof accountId !== "string" ||
      !uuid.test(accountId) ||
      typeof sessionDigest !== "string" ||
      !digestPattern.test(sessionDigest)
    )
      return "unknown";
    try {
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0) return "unknown";
      // Start a fresh primary-constrained session for each decision. Never
      // accept a cached pre-dispatch read or fall back to an unverified replica.
      const primary = db.withSession("first-primary");
      const result = await primary
        .prepare(
          `SELECT s.digest AS session_digest,a.id AS account_id,s.expires_at
          FROM public_oauth_session_links l
          JOIN auth_account_sessions s ON s.digest=l.digest
          JOIN auth_accounts a ON a.id=s.account_id
          JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
          WHERE s.digest=?1 AND a.id=?2 AND a.issuer='https://accounts.google.com' AND s.revoked=0 AND a.active=1
          AND s.expires_at>?3 AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER) ${sourceFenceSql(sourceFence, 4)}`,
        )
        .bind(sessionDigest, accountId, now, ...sourceFenceArgs(sourceFence))
        .all();
      if (result?.success !== true || !Array.isArray(result.results)) return "unknown";
      if (result.results.length === 0) return "session_changed";
      if (result.results.length !== 1) return "unknown";
      const row = result.results[0];
      const checkedAt = clock();
      if (
        row?.session_digest !== sessionDigest ||
        row.account_id !== accountId ||
        !Number.isSafeInteger(row.expires_at) ||
        !Number.isSafeInteger(checkedAt) ||
        checkedAt < now
      )
        return "unknown";
      return row.expires_at > checkedAt ? "authorized" : "session_changed";
    } catch {
      return "unknown";
    }
  };
}
