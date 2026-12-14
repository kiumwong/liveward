// Local schema proposal only. No numbered migration or mounted route.
// Public flow rows double as replay tombstones; cancellation must update phase,
// never delete rows before both replay and rolling limit windows have expired.
export const publicOAuthSchema = [
  `CREATE TABLE public_oauth_challenges (
    intent TEXT PRIMARY KEY, browser_digest TEXT NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0,1)),
    CHECK (expires_at > issued_at AND expires_at-issued_at <= 300000)
  ) STRICT`,
  `CREATE TABLE public_oauth_flows (
    state_digest TEXT PRIMARY KEY, challenge_intent TEXT NOT NULL UNIQUE,
    token_digest TEXT NOT NULL UNIQUE, browser_digest TEXT NOT NULL,
    verifier TEXT NOT NULL, nonce TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    phase INTEGER NOT NULL DEFAULT 0 CHECK (phase IN (0,1,2,3)),
    CHECK (expires_at > created_at AND expires_at-created_at <= 600000)
  ) STRICT`,
  `CREATE INDEX public_oauth_created ON public_oauth_flows(created_at)`,
  `CREATE INDEX public_oauth_browser_created ON public_oauth_flows(browser_digest,created_at)`,
];

const isDigest = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v);
const isIntent = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(v);
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const bounded = (v, max) => Number.isSafeInteger(v) && v > 0 && v <= max;

// No default limits. The policy is server-selected and must be reviewed before
// mounting. The public table is separate from the controlled 16-flow pool.
// `createFlow` is a trusted, server-side PKCE/state/nonce generator. Caller
// retains the corresponding authorization URL only if the write is confirmed.
export function createPublicOAuthAllocator({ db, clock, policy, createFlow }) {
  if (
    !bounded(policy?.windowMs, 86400000) ||
    policy.windowMs < 600000 ||
    !bounded(policy?.perBrowser, 100) ||
    !bounded(policy?.globalStarts, 10000) ||
    !bounded(policy?.activeGlobal, 1000) ||
    policy.perBrowser > policy.globalStarts ||
    policy.activeGlobal > policy.globalStarts
  )
    throw Error("Invalid public OAuth policy");
  const { windowMs, perBrowser, globalStarts, activeGlobal } = policy;
  return async function allocate(proof) {
    try {
      if (
        proof?.mode !== "public" ||
        !isDigest(proof.browserDigest) ||
        !isDigest(proof.tokenDigest) ||
        !isIntent(proof.challengeIntent) ||
        !isTime(proof.now) ||
        !isTime(proof.expiresAt)
      )
        return false;
      const flow = await createFlow();
      const now = clock();
      if (
        !isTime(now) ||
        now < proof.now ||
        now >= proof.expiresAt ||
        proof.expiresAt - now > 300000 ||
        !isDigest(flow?.stateDigest) ||
        !isDigest(flow.verifier) ||
        !isDigest(flow.nonce) ||
        !isTime(flow.expiresAt) ||
        flow.expiresAt <= now ||
        flow.expiresAt - now > 600000
      )
        return false;
      // One SQLite statement: replay uniqueness + current challenge + rate
      // fences + actual flow allocation. No SELECT/INSERT race or second permit.
      const dbNow = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
      const result = await db
        .prepare(
          `INSERT INTO public_oauth_flows
        (state_digest,challenge_intent,token_digest,browser_digest,verifier,nonce,created_at,expires_at,phase)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8,0
        WHERE ?7<=${dbNow} AND ?8>${dbNow} AND ?8<=${dbNow}+600000 AND ?9>${dbNow}
        AND EXISTS (SELECT 1 FROM public_oauth_challenges c
          WHERE c.intent=?2 AND c.browser_digest=?4 AND c.cancelled=0 AND c.issued_at<=?7
            AND c.expires_at>?7 AND c.expires_at>${dbNow} AND c.expires_at>=?9)
        AND NOT EXISTS (SELECT 1 FROM public_oauth_flows f
          WHERE f.challenge_intent=?2 OR f.token_digest=?3)
        AND NOT EXISTS (SELECT 1 FROM public_oauth_flows f
          WHERE f.browser_digest=?4 AND f.phase IN (0,1,2) AND f.expires_at>${dbNow})
        AND (SELECT COUNT(*) FROM public_oauth_flows WHERE created_at>${dbNow}-?10 AND browser_digest=?4) < ?11
        AND (SELECT COUNT(*) FROM public_oauth_flows WHERE created_at>${dbNow}-?10) < ?12
        AND (SELECT COUNT(*) FROM public_oauth_flows WHERE phase IN (0,1) AND expires_at>${dbNow}) < ?13
        RETURNING state_digest`,
        )
        .bind(
          flow.stateDigest,
          proof.challengeIntent,
          proof.tokenDigest,
          proof.browserDigest,
          flow.verifier,
          flow.nonce,
          now,
          flow.expiresAt,
          proof.expiresAt,
          windowMs,
          perBrowser,
          globalStarts,
          activeGlobal,
        )
        .all();
      return (
        result?.success === true &&
        result.results?.length === 1 &&
        result.results[0].state_digest === flow.stateDigest
      );
    } catch {
      // Never retry an unknown outcome or return an authorization URL.
      return false;
    }
  };
}
