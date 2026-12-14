import { verifyGoogleToken } from "./google-token.mjs";

// Fixed Google endpoints; never use a URL from a token, client or response.
// See https://developers.google.com/identity/openid-connect/openid-connect.
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const SECRET = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const MAX_BODY = 65536;
const MAX_CACHE = 3600;
const failure = () => ({ status: "restart_required" });
// Where a callback stopped, for controlled-mode diagnostics (LW61-ACCEPTANCE-31).
// A fixed word from this list only: never a URL, code, token, identifier,
// provider payload or secret.
export const CALLBACK_STAGES = Object.freeze([
  "input",
  "intent",
  "exchange",
  "token_response",
  "keys",
  "clock",
  "verify",
  "clock_changed",
]);
const validClock = (n) => Number.isSafeInteger(n) && n >= 0;

// Limit actual streamed bytes, not only the untrusted Content-Length.
async function boundedJson(res) {
  if (
    !res.ok ||
    res.redirected ||
    !/^application\/json(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "")
  )
    throw Error("Provider response rejected");
  const length = res.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY))
    throw Error("Provider response too large");
  if (!res.body) throw Error("Missing response body");
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY) throw Error("Provider response too large");
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw Error("Invalid provider data");
  return result;
}

function cacheLifetime(headers) {
  const cc = headers.get("cache-control") ?? "";
  if (/(?:^|,)\s*(?:no-cache|no-store)(?:\s*[=,]|\s*$)/i.test(cc)) return 0;
  const ages = [...cc.matchAll(/(?:^|,)\s*max-age\s*=\s*(\d+)\s*(?=,|$)/gi)];
  const age = headers.get("age") ?? "0";
  if (ages.length !== 1 || !/^\d+$/.test(age)) return 0;
  const maxAge = Number(ages[0][1]);
  const elapsed = Number(age);
  if (!Number.isSafeInteger(maxAge) || !Number.isSafeInteger(elapsed)) return 0;
  return Math.max(0, Math.min(MAX_CACHE, maxAge - elapsed));
}

// In-memory cache only. No stale-key fallback, no background fetch or
// unknown-kid retry storm. A rotation miss fails closed until a fresh fetch.
export function createGoogleKeyCache({ fetchImpl, clock }) {
  let cached = null;
  let pending = null;
  async function load() {
    const started = clock();
    if (!validClock(started)) throw Error("Invalid clock");
    const response = await fetchImpl(JWKS_URL, {
      method: "GET",
      // Workers' fetch rejects redirect: "error" (it throws before any
      // request). "manual" returns a 3xx as-is, and boundedJson refuses
      // anything that isn't a 2xx, so a redirect is never followed.
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "application/json" },
    });
    const ttl = cacheLifetime(response.headers);
    const jwks = await boundedJson(response);
    const now = clock();
    if (
      !validClock(now) ||
      now < started ||
      now >= started + ttl ||
      !Array.isArray(jwks.keys) ||
      jwks.keys.length < 1 ||
      jwks.keys.length > 32
    )
      throw Error("Unavailable fresh keys");
    cached = { jwks, fetchedAt: started, validUntil: started + ttl };
    return cached;
  }
  return async function getKeys() {
    const now = clock();
    if (!validClock(now)) throw Error("Invalid clock");
    if (cached && now >= cached.fetchedAt && now < cached.validUntil)
      return structuredClone(cached);
    cached = null;
    if (!pending)
      pending = load().finally(() => {
        pending = null;
      });
    return structuredClone(await pending);
  };
}

// This factory is configured by the server only. No real fetch is used by
// tests. The callback accepts an already validated initiating session and
// frozen handoff context from trusted server-side middleware; NOT body fields.
// It returns a verified identity for a later atomic claim/session rotation.
// It does not create accounts, authorize the handoff, grant founder rights,
// issue cookies or publish. Every ambiguous failure requires a new intent.
export function createGoogleCallback({
  clientId,
  clientSecret,
  studioOrigin,
  fetchImpl,
  clock,
  consumeIntent,
  report = () => {},
  includeProfile = false,
  requireReconfirmation = false,
}) {
  const origin = new URL(studioOrigin);
  if (
    origin.protocol !== "https:" ||
    origin.origin !== studioOrigin ||
    origin.username ||
    origin.password ||
    typeof clientId !== "string" ||
    !clientId ||
    typeof clientSecret !== "string" ||
    !clientSecret ||
    typeof fetchImpl !== "function" ||
    typeof clock !== "function" ||
    typeof consumeIntent !== "function"
  )
    throw Error("Invalid server configuration");
  const redirectUri =
    studioOrigin +
    (requireReconfirmation ? "/api/auth/google/reconfirm/callback" : "/api/auth/google/callback");
  const getKeys = createGoogleKeyCache({ fetchImpl, clock });
  const fail = (stage) => {
    try {
      report(CALLBACK_STAGES.includes(stage) ? stage : "input");
    } catch {
      // Diagnostics never change the outcome.
    }
    return failure();
  };
  return async function callback({ state, code, sessionDigest, handoffId }) {
    let stage = "input";
    try {
      const now = clock();
      if (
        !validClock(now) ||
        typeof state !== "string" ||
        !SECRET.test(state) ||
        typeof code !== "string" ||
        !/^[\x21-\x7e]{1,4096}$/.test(code) ||
        typeof sessionDigest !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(sessionDigest) ||
        typeof handoffId !== "string" ||
        !/^[A-Za-z0-9_-]{16,128}$/.test(handoffId)
      )
        return fail("input");
      stage = "intent";
      // Consume first: only one callback may exchange the authorization code.
      const intent = await consumeIntent({ state, sessionDigest, handoffId, now });
      if (
        !intent ||
        !SECRET.test(intent.verifier ?? "") ||
        !SECRET.test(intent.nonce ?? "") ||
        !validClock(intent.expiresAt) ||
        intent.expiresAt <= now ||
        intent.expiresAt - now > 600
      )
        return fail("intent");
      // In reconfirmation mode, the consumed server-owned intent must bind the target identity.
      if (requireReconfirmation && !intent.reconfirmation) return fail("intent");
      stage = "exchange";
      const body = new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: intent.verifier,
      });
      const response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body,
      });
      const result = await boundedJson(response);
      if (typeof result.id_token !== "string" || result.id_token.length > 16384)
        return fail("token_response");
      stage = "keys";
      const keys = await getKeys();
      const checkedAt = clock();
      if (!validClock(checkedAt) || checkedAt < now || checkedAt >= intent.expiresAt)
        return fail("clock");
      stage = "verify";
      const identity = await verifyGoogleToken(result.id_token, {
        ...keys,
        clientId,
        nonce: intent.nonce,
        now: checkedAt,
        intentExpiresAt: intent.expiresAt,
        includeProfile,
        reconfirmation: requireReconfirmation ? intent.reconfirmation : null,
      });
      if (!identity) return fail("verify");
      const finishedAt = clock();
      if (!validClock(finishedAt) || finishedAt !== checkedAt) {
        // Fail closed if the clock changes during verification; no identity
        // or tokens are returned after the checked time boundary.
        return fail("clock_changed");
      }
      return { status: "identity_verified", identity, handoffId, sessionDigest };
    } catch {
      // Never return/log provider payloads, codes, verifiers or secrets:
      // only the stage that threw.
      return fail(stage);
    }
  };
}
