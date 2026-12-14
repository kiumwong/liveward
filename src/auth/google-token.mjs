import { googleProfile, identityFromVerifiedClaims } from "./google-identity.mjs";

// Offline verifier. The caller must supply fresh keys from a separately
// trusted Google JWKS fetch/cache, never a URL or key from the JWT itself.
function decode(value, maxBytes) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > Math.ceil((maxBytes * 4) / 3) ||
    value.length % 4 === 1
  )
    throw Error("Invalid encoding");
  const bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
  const canonical = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  if (bytes.length > maxBytes || canonical !== value) throw Error("Invalid encoding");
  return bytes;
}
function objectPart(value, maxBytes) {
  const result = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(decode(value, maxBytes)),
  );
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw Error("Invalid JSON object");
  return result;
}

export async function verifyGoogleToken(
  token,
  {
    jwks,
    fetchedAt,
    validUntil,
    clientId,
    nonce,
    now,
    intentExpiresAt,
    includeProfile = false,
    reconfirmation = null,
  },
) {
  try {
    // Freshness uses server-owned Unix seconds, with a bounded cache age.
    if (
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(fetchedAt) ||
      !Number.isSafeInteger(validUntil) ||
      fetchedAt > now ||
      now >= validUntil ||
      validUntil - fetchedAt > 3600
    )
      return null;
    if (typeof token !== "string" || token.length > 16384) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = objectPart(headerPart, 1024);
    // Strict header allowlist: reject alternate algorithms, key hints and extensions.
    if (
      Object.keys(header).some((k) => !["alg", "kid", "typ"].includes(k)) ||
      header.alg !== "RS256" ||
      (header.typ !== undefined && header.typ !== "JWT") ||
      typeof header.kid !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid)
    )
      return null;
    if (!Array.isArray(jwks?.keys) || jwks.keys.length > 32) return null;
    const matches = jwks.keys.filter((key) => key && key.kid === header.kid);
    if (matches.length !== 1) return null;
    const key = matches[0];
    if (
      key.kty !== "RSA" ||
      (key.alg !== undefined && key.alg !== "RS256") ||
      (key.use !== undefined && key.use !== "sig") ||
      (key.key_ops !== undefined &&
        (!Array.isArray(key.key_ops) || key.key_ops.length !== 1 || key.key_ops[0] !== "verify")) ||
      ["d", "p", "q", "dp", "dq", "qi", "oth"].some((k) => Object.hasOwn(key, k))
    )
      return null;
    const modulus = decode(key.n, 512);
    if (
      modulus.length < 256 ||
      modulus[0] === 0 ||
      (modulus.length === 256 && modulus[0] < 128) ||
      key.e !== "AQAB"
    )
      return null;
    const signature = decode(signaturePart, 512);
    if (signature.length !== modulus.length) return null;
    const imported = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: key.n, e: key.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        imported,
        signature,
        new TextEncoder().encode(headerPart + "." + payloadPart),
      ))
    )
      return null;
    const claims = objectPart(payloadPart, 8192);
    const identity = identityFromVerifiedClaims(claims, {
      clientId,
      nonce,
      now,
      intentExpiresAt,
    });
    if (!identity) return null;
    // A freshly issued token is not proof of fresh Google authentication.
    // Only a trusted server-side deletion intent may supply these constraints.
    if (reconfirmation !== null) {
      const { subject, startedAt } = reconfirmation;
      if (
        subject !== identity.subject ||
        !Number.isSafeInteger(startedAt) ||
        startedAt < 0 ||
        startedAt > now ||
        now - startedAt > 300 ||
        !Number.isSafeInteger(claims.auth_time) ||
        claims.auth_time < startedAt ||
        claims.auth_time > now ||
        claims.auth_time > claims.iat
      )
        return null;
      // Do not propagate profile data or authorization claims in this mode.
      return identity;
    }
    if (!includeProfile) return identity;
    return { ...identity, profile: googleProfile(claims) };
  } catch {
    return null;
  }
}
