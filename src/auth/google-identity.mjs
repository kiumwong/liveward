// Offline #61 Google OIDC contract. This module does NOT verify signatures,
// exchange authorization codes, issue sessions or consume a stored handoff.
// The callback adapter must verify the ID token cryptographically using
// Google's trusted keys, validate and consume the server-side one-use intent,
// and bind the code exchange to its PKCE verifier before calling this helper.
const ISSUER = "https://accounts.google.com";
const TOKEN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const MAX_INTENT_AGE = 600;
const SKEW = 60;

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const randomSecret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// The raw state, nonce and verifier stay in the server-owned intent flow;
// expose only state, nonce and challenge in the authorization request.
export async function createGoogleIntent(now) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid time");
  const state = randomSecret();
  const nonce = randomSecret();
  const verifier = randomSecret();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return {
    state,
    nonce,
    verifier,
    challenge: base64url(new Uint8Array(digest)),
    challengeMethod: "S256",
    expiresAt: now + MAX_INTENT_AGE,
  };
}

// Accept ONLY claims supplied by a trusted cryptographic ID-token verifier.
// Do not pass an unverified JWT payload or client request body here.
// Time is integer Unix seconds, not milliseconds.
export function identityFromVerifiedClaims(claims, { clientId, nonce, now, intentExpiresAt }) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  if (typeof clientId !== "string" || !clientId || !TOKEN.test(nonce ?? "")) return null;
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(intentExpiresAt)) return null;
  if (intentExpiresAt <= now || intentExpiresAt - now > MAX_INTENT_AGE) return null;
  if (![ISSUER, "accounts.google.com"].includes(claims.iss)) return null;
  // Require one exact configured audience; multi-audience tokens are not
  // supported in this pilot. An azp, when present, must agree.
  if (claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId)) return null;
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= now) return null;
  if (
    !Number.isSafeInteger(claims.iat) ||
    claims.iat < 0 ||
    claims.iat > now + SKEW ||
    claims.iat >= claims.exp
  )
    return null;
  if (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))
    return null;
  if (claims.nonce !== nonce) return null;
  if (typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return null;
  return { issuer: ISSUER, subject: claims.sub };
}

// Allowlisted profile snapshot only. Optional/invalid provider fields are null;
// no tokens, raw claims, permissions or inferred domain/location are retained.
export function googleProfile(claims = {}) {
  const safe = (value, max) =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      ? value
      : null;
  const email = safe(claims?.email, 320);
  const domain = safe(claims?.hd, 253);
  const locale = safe(claims?.locale, 64);
  let picture = null;
  try {
    const url = new URL(safe(claims?.picture, 2048));
    if (url.protocol === "https:" && !url.username && !url.password) picture = url.href;
  } catch {
    // Missing or invalid optional picture.
  }
  let language = null;
  try {
    if (locale) language = Intl.getCanonicalLocales(locale)[0] ?? null;
  } catch {
    // Missing or invalid optional locale.
  }
  const address = email && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
  return {
    email: address,
    email_verified:
      address && typeof claims.email_verified === "boolean" ? claims.email_verified : null,
    name: safe(claims?.name, 256),
    given_name: safe(claims?.given_name, 128),
    family_name: safe(claims?.family_name, 128),
    picture,
    hd: domain && /^[a-z0-9.-]+$/i.test(domain) ? domain.toLowerCase() : null,
    locale: language,
  };
}

// Founder access may only come from an explicitly authorized, server-side
// binding of the stable issuer/subject. No default founder, email-only grant,
// or user-provided role. This is a predicate, not the audited bootstrap write.
export function matchesFounderBinding(identity, binding) {
  return Boolean(
    identity &&
      binding &&
      binding.active === true &&
      identity.issuer === ISSUER &&
      binding.issuer === ISSUER &&
      typeof identity.subject === "string" &&
      identity.subject.length > 0 &&
      identity.subject === binding.subject,
  );
}
