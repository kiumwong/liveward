import test from "node:test";
import assert from "node:assert/strict";
import { verifyGoogleToken } from "../src/auth/google-token.mjs";
const now = 1800000000;
const pair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const key = {
  ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
  kid: "fixture-key",
  use: "sig",
};
const options = {
  jwks: { keys: [key] },
  fetchedAt: now - 10,
  validUntil: now + 300,
  clientId: "fixture-client",
  nonce: "A".repeat(43),
  now,
  intentExpiresAt: now + 300,
};
const claims = {
  iss: "https://accounts.google.com",
  aud: options.clientId,
  sub: "test-user",
  nonce: options.nonce,
  iat: now - 5,
  exp: now + 300,
};
const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
async function sign(payload = claims, header = { alg: "RS256", kid: key.kid, typ: "JWT" }) {
  const body = enc(header) + "." + enc(payload);
  return (
    body +
    "." +
    Buffer.from(
      await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(body),
      ),
    ).toString("base64url")
  );
}
test("valid locally signed RS256 token yields stable identity", async () =>
  assert.deepEqual(await verifyGoogleToken(await sign(), options), {
    issuer: claims.iss,
    subject: claims.sub,
  }));
test("tampered claims and signature are rejected", async () => {
  const [h, p, s] = (await sign()).split(".");
  assert.equal(
    await verifyGoogleToken(h + "." + enc({ ...claims, sub: "attacker" }) + "." + s, options),
    null,
  );
  assert.equal(
    await verifyGoogleToken(h + "." + p + "." + (s[0] === "A" ? "B" : "A") + s.slice(1), options),
    null,
  );
});
test("untrusted key URLs, algorithms, unknown and duplicate kids are denied", async () => {
  for (const h of [
    { alg: "none", kid: key.kid },
    { alg: "HS256", kid: key.kid },
    { alg: "RS256", kid: key.kid, jku: "https://example.invalid" },
    { alg: "RS256", kid: "unknown" },
  ])
    assert.equal(await verifyGoogleToken(await sign(claims, h), options), null);
  assert.equal(
    await verifyGoogleToken(await sign(), { ...options, jwks: { keys: [key, key] } }),
    null,
  );
});
test("stale cache, wrong key policy and malformed tokens fail closed", async () => {
  const token = await sign();
  for (const o of [
    { validUntil: now },
    { fetchedAt: now + 1 },
    { validUntil: now + 3601 },
    { jwks: { keys: [{ ...key, use: "enc" }] } },
    { jwks: { keys: [{ ...key, n: "AQAB" }] } },
  ])
    assert.equal(await verifyGoogleToken(token, { ...options, ...o }), null);
  for (const bad of ["", "a.b.c", token + "=", "x".repeat(16385)])
    assert.equal(await verifyGoogleToken(bad, options), null);
});
test("valid signature cannot override bad audience nonce or expired claims", async () => {
  for (const c of [
    { aud: "wrong" },
    { nonce: "wrong" },
    { exp: now },
    { iss: "https://other.invalid" },
  ])
    assert.equal(await verifyGoogleToken(await sign({ ...claims, ...c }), options), null);
});

test("public profile excludes non-allowlisted claims and tolerates optional data", async () => {
  const token = await sign({
    ...claims,
    email: "member@example.invalid",
    email_verified: true,
    name: "Example Member",
    picture: "javascript:alert(1)",
    hd: "EXAMPLE.INVALID",
    locale: "en-us",
    access_token: "never-store",
    phone_number: "never-store",
  });
  const result = await verifyGoogleToken(token, { ...options, includeProfile: true });
  assert.deepEqual(result, {
    issuer: claims.iss,
    subject: claims.sub,
    profile: {
      email: "member@example.invalid",
      email_verified: true,
      name: "Example Member",
      given_name: null,
      family_name: null,
      picture: null,
      hd: "example.invalid",
      locale: "en-US",
    },
  });
  assert.deepEqual(await verifyGoogleToken(token, options), {
    issuer: claims.iss,
    subject: claims.sub,
  });
});
