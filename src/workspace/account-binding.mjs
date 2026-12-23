import { workspaceModeAllowed, workspaceSourceFence } from "../workspace-production-policy.mjs";
// Test-only server identity binding for the workspace mount contract.
// This is a display/buffer namespace, never an authorization credential.
// No public route, environment secret, cookie mutation or profile exposure.
import { digestToken, readSessionCookie } from "../auth/session.mjs";

import { sourceFenceSql, sourceFenceArgs } from "./source-fence.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const unavailable = () => ({ status: "unavailable" });
const encoder = new TextEncoder();

export async function createWorkspaceAccountBinding({ mode, db, key, clock = Date.now } = {}) {
  if (!workspaceModeAllowed(mode)) return async () => ({ status: "disabled" });
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) {
    throw Error("Explicit synthetic HMAC key required");
  }
  const sourceFence = workspaceSourceFence(mode);
  const signer = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  async function resolve(cookieHeader, expectedRef) {
    try {
      const token = readSessionCookie(cookieHeader);
      if (!token) return { status: "anonymous" };
      const digest = await digestToken(token);
      const now = clock();
      if (!digest || !Number.isSafeInteger(now) || now < 0) return unavailable();
      // Match public session provenance, current owner, revocation and both
      // clocks. A controlled test session alone cannot establish identity.
      const lookup = async (at) =>
        db
          .prepare(
            `SELECT a.id AS account_id,s.expires_at
          FROM public_oauth_session_links l JOIN auth_account_sessions s ON s.digest=l.digest
          JOIN auth_accounts a ON a.id=s.account_id
          JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
          WHERE s.digest=?1 AND a.issuer='https://accounts.google.com' AND s.revoked=0 AND a.active=1 AND s.expires_at>?2
          AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER) ${sourceFenceSql(sourceFence, 3)}`,
          )
          .bind(digest, at, ...sourceFenceArgs(sourceFence))
          .first();
      const row = await lookup(now);
      if (!row) return { status: "anonymous" };
      if (
        typeof row.account_id !== "string" ||
        !uuid.test(row.account_id) ||
        !Number.isSafeInteger(row.expires_at) ||
        row.expires_at <= now
      ) {
        return unavailable();
      }
      const message = encoder.encode("liveward:workspace-account-ref:v1:" + row.account_id);
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", signer, message));
      const encoded = btoa(String.fromCharCode(...mac))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      // Signing yields to the event loop. Recheck session provenance before
      // returning a namespace; the client still needs an epoch fence.
      const checkedAt = clock();
      if (!Number.isSafeInteger(checkedAt) || checkedAt < now) return unavailable();
      const current = await lookup(checkedAt);
      if (!current) return { status: "anonymous" };
      if (current.account_id !== row.account_id || current.expires_at !== row.expires_at) {
        return unavailable();
      }
      const accountRef = "w1_" + encoded;
      if (expectedRef !== undefined && expectedRef !== accountRef)
        return { status: "session_changed" };
      return {
        status: "authenticated",
        accountRef,
        expiresAt: new Date(row.expires_at).toISOString(),
        ...(expectedRef === undefined ? {} : { accountId: row.account_id }),
      };
    } catch {
      return unavailable();
    }
  }
  // The public-shaped reader never returns the raw owner. Only the server
  // adapter invokes authorize and passes its verified owner to the SQL scope.
  return Object.assign((cookie) => resolve(cookie), {
    authorize: (cookie, expectedRef) =>
      typeof expectedRef === "string" && /^w1_[A-Za-z0-9_-]{43}$/.test(expectedRef)
        ? resolve(cookie, expectedRef)
        : Promise.resolve({ status: "session_changed" }),
  });
}
