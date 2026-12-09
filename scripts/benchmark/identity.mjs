// Execution identity for the benchmark runner (docs/V0.5.1-benchmark.md,
// P2-1 of the protocol review: the identity must be NAMED and DEMONSTRATED
// before any benchmark attempt).
//
// NAMED IDENTITY
// --------------
// The runner executes through the operator's EXISTING authorized Cloudflare
// credential — the same credential wrangler uses for deploys and D1 access:
//   - Account: 3ebd6e1ef3ec9a510212708e40c49302 ("Kiumwong@gmail.com's Account")
//   - Operator: kiumwong@gmail.com
//   - Credential: CLOUDFLARE_API_TOKEN (API token) or the Cloudflare OAuth
//     account connection used by wrangler / the Cloudflare dashboard.
//   - It is NOT the founder PILOT_TOKEN, NOT a founder login, and NOT a new
//     secret, route, binding or credential. No production auth is removed or
//     changed.
//
// DEMONSTRATION (verified 2026-12-04, read-only, no quota consumed)
// ------------------------------------------------------------------
// `cloudflare whoami` returned user kiumwong@gmail.com
// (id user:e5e0e5ab762c6c1d87138a73b7e46cd9). A read-only API call confirmed
// the account id and name, and a read-only D1 SELECT on generation_quota
// returned the daily counts (2026-12-04: 3 attempts, 7 remaining of 10).
// The runner's verifyIdentity() performs the same three read-only checks
// before every run and records the result with a UTC timestamp, the account
// id and a SHA-256 prefix of the token — never the token itself.
// `/user/tokens/verify` returns 401 for OAuth credentials (it is an API-token
// endpoint); the runner records that as not_applicable instead of failing.
import { sha256Prefix } from "./environment.mjs";

export const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
export const LIVEWARD_ACCOUNT_ID = "3ebd6e1ef3ec9a510212708e40c49302";
export const LIVEWARD_D1_DATABASE_ID = "906c1b3b-01cd-41b3-a829-1074fc39fb24";
export const APP_DAILY_ATTEMPT_LIMIT = 10;

export class IdentityError extends Error {
  constructor(message) {
    super(message);
    this.name = "IdentityError";
  }
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

// Read-only D1 generation_quota count for today (the app's recorded
// attempts). Exported so the runner can re-read it immediately before a
// reservation: the preflight snapshot can go stale while another process
// reserves, so the reserve-time value — not the preflight one — is what
// the ledger reconciles against (ledger.mjs header: "the caller re-reads
// it before every reservation"). Returns { quotaToday, day }.
export async function readQuotaToday({
  fetchImpl = fetch,
  token,
  accountId = LIVEWARD_ACCOUNT_ID,
  databaseId = LIVEWARD_D1_DATABASE_ID,
} = {}) {
  if (typeof token !== "string" || token.length < 10)
    throw new IdentityError("a Cloudflare credential is required (CLOUDFLARE_API_TOKEN)");
  const day = todayUtc();
  const rows = await d1Query(
    fetchImpl,
    token,
    accountId,
    databaseId,
    `SELECT day, count FROM generation_quota WHERE day = '${day}'`,
  );
  const quotaToday = rows.length ? Number(rows[0].count) : 0;
  if (!Number.isFinite(quotaToday) || quotaToday < 0)
    throw new IdentityError("could not read today's app generation quota");
  return { quotaToday, day };
}

async function apiGet(fetchImpl, token, path) {
  const res = await fetchImpl(`${CLOUDFLARE_API_BASE}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.success === false) {
    const detail = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw new IdentityError(`Cloudflare API ${path} failed: ${detail}`);
  }
  return body?.result ?? body;
}

async function d1Query(fetchImpl, token, accountId, databaseId, sql) {
  const res = await fetchImpl(
    `${CLOUDFLARE_API_BASE}/accounts/${accountId}/d1/database/${databaseId}/query`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql }),
    },
  );
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.success === false) {
    const detail = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw new IdentityError(`D1 query failed: ${detail}`);
  }
  const first = Array.isArray(body?.result) ? body.result[0] : body?.result;
  return first?.results ?? [];
}

// Verify the operator's Cloudflare execution identity with read-only calls.
// `fetchImpl` is injected so tests can mock it; production passes global fetch.
// Returns the identity record; throws IdentityError on any failure.
// The token value is never returned, logged or stored — only its fingerprint.
export async function verifyIdentity({
  fetchImpl = fetch,
  token,
  accountId = LIVEWARD_ACCOUNT_ID,
  databaseId = LIVEWARD_D1_DATABASE_ID,
  tokenKind = "api_token",
} = {}) {
  if (typeof token !== "string" || token.length < 10)
    throw new IdentityError("a Cloudflare credential is required (CLOUDFLARE_API_TOKEN)");
  const verifiedAtUtc = new Date().toISOString();
  let tokenCheck = { method: "not_attempted", status: "unknown" };
  if (tokenKind === "api_token") {
    try {
      const result = await apiGet(fetchImpl, token, "/user/tokens/verify");
      tokenCheck = { method: "tokens/verify", status: String(result?.status ?? "unknown") };
      if (tokenCheck.status !== "active")
        throw new IdentityError(`Cloudflare token is not active: ${tokenCheck.status}`);
    } catch (error) {
      if (error instanceof IdentityError) throw error;
      throw new IdentityError(`token verification failed: ${error.message}`);
    }
  } else {
    tokenCheck = { method: "oauth", status: "not_applicable" };
  }
  const account = await apiGet(fetchImpl, token, `/accounts/${accountId}`);
  if (account?.id !== accountId) throw new IdentityError(`account mismatch: expected ${accountId}`);
  const { quotaToday } = await readQuotaToday({ fetchImpl, token, accountId, databaseId });
  return {
    identity: "operator-cloudflare-credential",
    accountId,
    accountName: account?.name ?? null,
    tokenFingerprint: sha256Prefix(token),
    tokenCheck,
    quotaToday,
    appDailyLimit: APP_DAILY_ATTEMPT_LIMIT,
    attemptsRemaining: Math.max(0, APP_DAILY_ATTEMPT_LIMIT - quotaToday),
    verifiedAtUtc,
  };
}
