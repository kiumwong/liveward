import { workspaceModeAllowed, workspaceSourceFence } from "./workspace-production-policy.mjs";
// Read-only outcome of ONE of the signed-in account's own operations (#245).
// A page that reloaded during Create lost its response; this is the only
// authoritative way it can learn what that attempt did. It never admits,
// settles, refunds or returns generated content.
import { digestToken, readSessionCookie } from "./auth/session.mjs";
import { createAccountGenerationDelivery } from "./account-generation-delivery.mjs";
import { RESERVED_STALE_MS, DISPATCHED_STALE_MS } from "./free-usage-reservation.mjs";
import { sourceFenceSql, sourceFenceArgs } from "./workspace/source-fence.mjs";

export const GENERATION_STATUS_PATH = "/api/workspace/generation-status";

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status, body) => Response.json(body, { status, headers });
const deny = (status, code) => reply(status, { status: code });
const unknown = () => deny(503, "unknown");
const refPattern = /^w1_[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const cookieName = "__Host-liveward_session";

// LEFT JOIN: a verified actor with no such operation is a real answer
// ("not_found"); no actor row at all is a changed session, never not_found.
const STATUS = `
WITH clock AS MATERIALIZED (
  SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now
), actor AS MATERIALIZED (
  SELECT a.id AS account_id, clock.now
    FROM auth_account_sessions s
    JOIN auth_accounts a ON a.id = s.account_id
    JOIN public_oauth_session_links l ON l.digest = s.digest
    JOIN public_oauth_flows f ON f.state_digest = l.state_digest AND f.phase = 2
    CROSS JOIN clock
   WHERE s.digest = ?1 AND a.id = ?2 AND a.issuer = 'https://accounts.google.com'
     AND s.revoked = 0 AND s.expires_at > clock.now AND a.active = 1
   /*SOURCE_FENCE*/
)
SELECT actor.account_id, actor.now, o.op_key, o.state, o.created_at, o.updated_at
  FROM actor LEFT JOIN account_operations o
    ON o.account_id = actor.account_id AND o.op_key = ?3 AND o.plan = 'free'
`;

const time = (value) => Number.isSafeInteger(value) && value >= 0;

export async function readFreeOperationStatus(
  db,
  { accountId, sessionDigest, operationId },
  sourceFence,
) {
  try {
    const result = await db
      .withSession("first-primary")
      .prepare(STATUS.replace("/*SOURCE_FENCE*/", sourceFenceSql(sourceFence, 4)))
      .bind(sessionDigest, accountId, operationId, ...sourceFenceArgs(sourceFence))
      .all();
    if (result?.success !== true || !Array.isArray(result.results)) return null;
    if (result.results.length === 0) return { status: "session_changed" };
    const row = result.results[0];
    if (result.results.length !== 1 || row.account_id !== accountId || !time(row.now)) return null;
    const known = (state, releaseAt = row.now) => ({
      status: "known",
      state,
      // Whole seconds until an unfinished operation stops blocking a new Create.
      releaseInSeconds: Math.max(0, Math.ceil((releaseAt - row.now) / 1000)),
    });
    if (row.op_key === null) return known("not_found");
    if (row.op_key !== operationId || !time(row.created_at) || !time(row.updated_at)) return null;
    if (row.state === "finished" || row.state === "failed_counted" || row.state === "released")
      return known(row.state);
    // The same boundaries the next reservation uses to close a stale row.
    if (row.state === "reserved") {
      const releaseAt = row.created_at + RESERVED_STALE_MS;
      return releaseAt < row.now ? known("released") : known("in_progress", releaseAt);
    }
    if (row.state === "dispatched") {
      const releaseAt = row.updated_at + DISPATCHED_STALE_MS;
      return releaseAt < row.now ? known("interrupted") : known("in_progress", releaseAt);
    }
    // Settled with an uncertain provider outcome. No time limit ends it.
    if (row.state === "unknown") return known("unconfirmed");
    return null;
  } catch {
    return null;
  }
}

export function createAccountGenerationStatusHttp({ mode, studioOrigin, db, accountBinding } = {}) {
  const sourceFence = workspaceSourceFence(mode);
  const verifyCurrent = createAccountGenerationDelivery({ db, sourceFence });
  return async function handle(request) {
    if (!workspaceModeAllowed(mode)) return deny(404, "disabled");
    try {
      const url = new URL(request.url);
      const source = request.headers.get("Origin");
      const site = request.headers.get("Sec-Fetch-Site");
      if (url.pathname !== GENERATION_STATUS_PATH) return deny(404, "not_found");
      if (
        url.origin !== studioOrigin ||
        url.search ||
        request.headers.has("Authorization") ||
        (source !== null && source !== studioOrigin) ||
        (site !== null && site !== "same-origin")
      )
        return deny(403, "forbidden");
      if (request.method !== "GET") return deny(405, "method_not_allowed");
      const operationId = request.headers.get("X-Liveward-Operation");
      if (!uuid.test(operationId ?? "")) return deny(400, "invalid_operation");
      const cookie = request.headers.get("Cookie");
      const ref = request.headers.get("X-Liveward-Account-Ref");
      const sessions = (cookie ?? "")
        .split(";")
        .filter((part) => part.split("=", 1)[0].trim() === cookieName);
      const token = sessions.length === 1 ? readSessionCookie(cookie) : null;
      if (!token) return deny(401, "sign_in_required");
      if (!refPattern.test(ref ?? "")) return deny(409, "session_changed");
      const binding = await accountBinding.authorize(cookie, ref);
      if (binding?.status === "anonymous") return deny(401, "sign_in_required");
      if (binding?.status === "session_changed") return deny(409, "session_changed");
      if (
        binding?.status !== "authenticated" ||
        binding.accountRef !== ref ||
        !uuid.test(binding.accountId ?? "")
      )
        return unknown();
      const sessionDigest = await digestToken(token);
      if (!sessionDigest) return unknown();
      const actor = Object.freeze({ accountId: binding.accountId, sessionDigest });
      const outcome = await readFreeOperationStatus(db, { ...actor, operationId }, sourceFence);
      const checked = await verifyCurrent(actor);
      if (outcome?.status === "session_changed" || checked === "session_changed")
        return deny(409, "session_changed");
      if (!outcome || checked !== "authorized") return unknown();
      return reply(200, outcome);
    } catch {
      return unknown();
    }
  };
}
