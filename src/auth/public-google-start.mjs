import { allowSessionMutation } from "./request-security.mjs";

// Offline public Google start boundary, #61/#76. No route is mounted here.
// The caller must derive browserDigest from a server-issued HttpOnly cookie.
// The store must atomically consume the challenge and allocate a mode-bound
// OAuth intent (including the separate public start limits), not reserve a
// detached permit. It must return true only on a confirmed transaction.
const digest = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const intentId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);
const time = (value) => Number.isSafeInteger(value) && value >= 0;
const maxBody = 4096;
const maxChallengeAge = 300000;
const result = (status) => ({ status });

async function readBody(request) {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBody)) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBody);
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.byteLength > maxBody) {
        await reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
    const body = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 2 ||
      !intentId(body.intent) ||
      typeof body.token !== "string" ||
      !/^[\x21-\x7e]{1,2048}$/.test(body.token)
    )
      return null;
    return body;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

// No provider request or storage access for disabled, foreign, malformed or
// unbound starts. `verifyChallenge` is a trusted adapter to the existing
// Turnstile verifier; it normalizes verified timestamps to milliseconds.
export function createPublicGoogleStart({
  enabled = false,
  origin,
  clock = Date.now,
  lookupChallenge,
  verifyChallenge,
  allocateFlow,
}) {
  return async function authorize(request, browserDigest) {
    if (enabled !== true) return result("disabled");
    try {
      const url = new URL(request.url);
      if (
        !allowSessionMutation(request, origin) ||
        url.pathname !== "/api/auth/google/public/start" ||
        url.search ||
        request.method !== "POST" ||
        request.headers.has("Authorization") ||
        !digest(browserDigest)
      )
        return result("denied");
      const body = await readBody(request);
      if (!body) return result("denied");
      const before = clock();
      if (!time(before)) return result("unavailable");
      const challenge = await lookupChallenge({ intent: body.intent, browserDigest, now: before });
      if (
        challenge?.mode !== "public" ||
        challenge.intent !== body.intent ||
        challenge.browserDigest !== browserDigest ||
        !time(challenge.expiresAt) ||
        challenge.expiresAt <= before ||
        challenge.expiresAt - before > maxChallengeAge
      )
        return result("denied");
      const proof = await verifyChallenge({ token: body.token, intent: challenge.intent });
      const now = clock();
      if (!time(now) || now < before) return result("unavailable");
      if (proof?.status === "unavailable") return result("unavailable");
      if (
        proof?.status !== "verified" ||
        proof.intent !== challenge.intent ||
        !digest(proof.tokenDigest) ||
        !time(proof.expiresAt) ||
        proof.expiresAt <= now ||
        proof.expiresAt - now > maxChallengeAge ||
        challenge.expiresAt <= now
      )
        return result("denied");
      // Pass only digests and trusted, bounded expiry. The atomic adapter must
      // re-check current time, mode, browser binding, uniqueness and limits at
      // write time. No automatic retry after an uncertain acknowledgement.
      const committed = await allocateFlow({
        mode: "public",
        browserDigest,
        challengeIntent: challenge.intent,
        tokenDigest: proof.tokenDigest,
        expiresAt: Math.min(proof.expiresAt, challenge.expiresAt),
        now,
      });
      return result(committed === true ? "allocated" : "unavailable");
    } catch {
      // Never return provider details, raw tokens, request headers or identity.
      return result("unavailable");
    }
  };
}
