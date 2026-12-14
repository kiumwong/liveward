// Public admission verification only. A positive result is evidence, not an
// admission/dispatch permit. The caller must atomically consume the server-
// issued intent and evidence digest with current eligibility and quota.
const ENDPOINT = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_RESPONSE = 8192;
const AGE = 300000;
const SKEW = 10000;
const refused = () => ({ status: "refused" });
const unavailable = () => ({ status: "unavailable" });
const safe = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max;

async function readBounded(response) {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE)) {
    await response.body?.cancel();
    throw Error("Invalid response length");
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("Missing response body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) throw Error("Response too large");
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function verifyTurnstile(
  token,
  { secret, studioOrigin, action, intent, now, fetch: fetchImpl = globalThis.fetch },
) {
  // These inputs (apart from token) originate in trusted server configuration
  // and a preexisting, high-entropy, short-lived server-owned intent.
  let hostname;
  try {
    const url = new URL(studioOrigin);
    if (url.protocol !== "https:" || url.origin !== studioOrigin) return unavailable();
    hostname = url.hostname;
  } catch {
    return unavailable();
  }
  if (
    !safe(secret, 256) ||
    !safe(action, 32) ||
    !/^[A-Za-z0-9_-]+$/.test(action) ||
    !safe(intent, 128) ||
    !/^[A-Za-z0-9_-]{22,128}$/.test(intent) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > 8640000000000000 - AGE
  )
    return unavailable();
  if (!safe(token, 2048) || /\s/.test(token)) return refused();
  try {
    const response = await fetchImpl(ENDPOINT, {
      method: "POST",
      // Workerd rejects redirect: "error" before sending the request.
      // Manual mode never follows a redirect; only a direct 2xx is accepted.
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ secret, response: token }),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      return unavailable();
    }
    const value = await readBounded(response);
    if (!value || typeof value !== "object" || Array.isArray(value)) return unavailable();
    if (value.success === false) {
      const errors = value["error-codes"];
      if (
        Array.isArray(errors) &&
        errors.some((code) =>
          [
            "internal-error",
            "missing-input-secret",
            "invalid-input-secret",
            "bad-request",
          ].includes(code),
        )
      )
        return unavailable();
      return refused();
    }
    if (value.success !== true) return unavailable();
    if (value.hostname !== hostname || value.action !== action || value.cdata !== intent) {
      return refused();
    }
    if (
      typeof value.challenge_ts !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value.challenge_ts)
    ) {
      return refused();
    }
    const challengedAt = Date.parse(value.challenge_ts);
    if (!Number.isFinite(challengedAt) || challengedAt > now + SKEW || now - challengedAt >= AGE) {
      return refused();
    }
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const digest = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    // Recheck expiry against trusted time at atomic consumption. Do not log
    // the raw token, secret, provider payload, or digest. No retries here.
    return { status: "verified", intent, digest, expiresAt: challengedAt + AGE };
  } catch {
    return unavailable();
  }
}
