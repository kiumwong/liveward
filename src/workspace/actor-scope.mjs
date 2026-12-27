// Local-only workspace SQL actor. Legacy fixture mode remains unchanged.
// Bound mode is constructed per request with a server-verified account id;
// neither browser-supplied identities nor preflight reads grant access.
import { sourceFenceSql, sourceFenceArgs } from "./source-fence.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function createWorkspaceActorScope(expectedAccountId, sourceFence) {
  const bound = expectedAccountId !== undefined;
  if (bound && (typeof expectedAccountId !== "string" || !uuid.test(expectedAccountId)))
    throw Error("Invalid server account scope");
  if (sourceFence !== undefined && !bound) throw Error("Source fence requires a bound actor");
  return {
    actor(index) {
      return `actor AS (
        SELECT a.id FROM auth_account_sessions s
        JOIN auth_accounts a ON a.id=s.account_id
        WHERE s.digest=?1 AND s.revoked=0 AND s.expires_at>?2 AND a.active=1
        ${
          bound
            ? `AND a.id=?${index}
          AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
          AND a.issuer='https://accounts.google.com'
          AND EXISTS(SELECT 1 FROM public_oauth_session_links l
            JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
            WHERE l.digest=s.digest)`
            : ""
        }
        ${sourceFenceSql(sourceFence, index + 1)}
      )`;
    },
    args(...args) {
      return bound ? [...args, expectedAccountId, ...sourceFenceArgs(sourceFence)] : args;
    },
  };
}
