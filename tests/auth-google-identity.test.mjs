import test from "node:test";
import assert from "node:assert/strict";
import {
  createGoogleIntent,
  identityFromVerifiedClaims,
  matchesFounderBinding,
} from "../src/auth/google-identity.mjs";

const now = 1800000000;
const nonce = "A".repeat(43);
const issuer = "https://accounts.google.com";
const options = { clientId: "fixture-client", nonce, now, intentExpiresAt: now + 300 };
const claims = {
  iss: issuer,
  aud: options.clientId,
  sub: "synthetic-subject",
  nonce,
  iat: now - 10,
  exp: now + 300,
};
const identity = { issuer, subject: claims.sub };

test("OAuth intent uses fresh independent secrets and S256 PKCE", async () => {
  const a = await createGoogleIntent(now);
  const b = await createGoogleIntent(now);
  assert.equal(new Set([a.state, a.nonce, a.verifier, b.state, b.nonce, b.verifier]).size, 6);
  for (const value of [a.state, a.nonce, a.verifier, a.challenge])
    assert.match(value, /^[A-Za-z0-9_-]{43}$/);
  const expected = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(a.verifier)),
  ).toString("base64url");
  assert.equal(a.challenge, expected);
  assert.equal(a.challengeMethod, "S256");
  assert.equal(a.expiresAt, now + 600);
});

test("verified claims map to stable issuer and subject only", () => {
  assert.deepEqual(
    identityFromVerifiedClaims(
      { ...claims, email: "fixture@example.invalid", role: "founder" },
      options,
    ),
    identity,
  );
  assert.deepEqual(
    identityFromVerifiedClaims({ ...claims, iss: "accounts.google.com" }, options),
    identity,
  );
});

test("issuer, audience, authorized party, nonce and subject mismatches are denied", () => {
  for (const bad of [
    { iss: "https://other.invalid" },
    { aud: "other" },
    { aud: [options.clientId] },
    { azp: "other" },
    { nonce: "different" },
    { sub: "" },
    { sub: "two words" },
    { sub: 42 },
  ]) {
    assert.equal(identityFromVerifiedClaims({ ...claims, ...bad }, options), null);
  }
});

test("expiration, future issuance, not-before and expired intent are denied", () => {
  for (const bad of [
    { exp: now },
    { exp: String(now + 30) },
    { iat: now + 61 },
    { iat: -1 },
    { iat: now + 300 },
    { nbf: now + 1 },
  ]) {
    assert.equal(identityFromVerifiedClaims({ ...claims, ...bad }, options), null);
  }
  for (const expiry of [now, now - 1, now + 601, null]) {
    assert.equal(identityFromVerifiedClaims(claims, { ...options, intentExpiresAt: expiry }), null);
  }
});

test("founder privileges require exact active stable identity binding", () => {
  assert.equal(matchesFounderBinding(identity, { ...identity, active: true }), true);
  assert.equal(matchesFounderBinding(identity, { ...identity, active: false }), false);
  assert.equal(
    matchesFounderBinding(identity, {
      issuer,
      subject: "other",
      active: true,
      email: "fixture@example.invalid",
    }),
    false,
  );
  assert.equal(
    matchesFounderBinding(identity, { email: "fixture@example.invalid", active: true }),
    false,
  );
  assert.equal(matchesFounderBinding(identity, null), false);
});
