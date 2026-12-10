// Offline candidate for #61. Not wired into the Worker. The persistence
// adapter must enforce atomic rotation and current identity/admission checks.
const COOKIE = "__Host-liveward_session";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const DAY_MS = 86400000;

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function digestToken(token) {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return encode(new Uint8Array(digest));
}

export function readSessionCookie(header) {
  if (typeof header !== "string") return null;
  const matches = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(COOKIE + "="));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(COOKIE.length + 1);
  return TOKEN_PATTERN.test(token) ? token : null;
}

const expiredCookie = `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
export const clearSessionCookie = () => expiredCookie;

// Only a server-side verified principal may be supplied. The adapter must
// atomically revalidate it, insert the new digest and invalidate the old
// session, returning true only after confirmed commit. No cookie on ambiguity.
export async function issueSession({ store, principal, previousToken = null, now, expiresAt }) {
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt - now > DAY_MS
  ) {
    throw new Error("Invalid session lifetime");
  }
  if (
    !principal ||
    !["guest", "account"].includes(principal.kind) ||
    typeof principal.id !== "string" ||
    !principal.id
  ) {
    throw new Error("Invalid principal");
  }
  const previousDigest = previousToken === null ? null : await digestToken(previousToken);
  if (previousToken !== null && previousDigest === null) throw new Error("Invalid prior session");
  const token = encode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await digestToken(token);
  const committed = await store.rotate({
    digest,
    previousDigest,
    principal: { kind: principal.kind, id: principal.id },
    now,
    expiresAt,
  });
  if (committed !== true) throw new Error("Session outcome unavailable");
  const maxAge = Math.floor((expiresAt - now) / 1000);
  return `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function denied(status) {
  return {
    status,
    actor: "visitor",
    expiresAt: null,
    capacity: "unknown",
    capabilities: { generate: false, refine: false, manageInvites: false, publish: false },
  };
}

// lookupActive must return current, authoritative session + principal state
// from a consistent read. Session-stored role and caller hints are ignored.
export async function getSession({ store, cookieHeader, now, capacity = "unknown" }) {
  if (!Number.isSafeInteger(now)) return denied("unavailable");
  const token = readSessionCookie(cookieHeader);
  if (!token) return denied("anonymous");
  try {
    const digest = await digestToken(token);
    const record = await store.lookupActive(digest);
    if (
      !record ||
      record.revoked !== false ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt <= now
    )
      return denied("anonymous");
    const principal = record.principal;
    if (
      !principal ||
      principal.active !== true ||
      principal.id !== record.principalId ||
      principal.kind !== record.principalKind
    )
      return denied("anonymous");
    let actor;
    let expiry = record.expiresAt;
    if (principal.kind === "guest") {
      if (!Number.isSafeInteger(principal.expiresAt) || principal.expiresAt <= now)
        return denied("anonymous");
      expiry = Math.min(expiry, principal.expiresAt);
      actor = "guest";
    } else if (principal.kind === "account" && ["member", "founder"].includes(principal.role)) {
      actor = principal.role;
    } else return denied("anonymous");
    const knownCapacity = ["available", "unavailable", "unknown"].includes(capacity)
      ? capacity
      : "unknown";
    return {
      status: "authenticated",
      actor,
      expiresAt: new Date(expiry).toISOString(),
      capacity: knownCapacity,
      capabilities: {
        generate: knownCapacity === "available" && actor !== "guest",
        refine: knownCapacity === "available" && actor !== "guest",
        manageInvites: actor === "founder",
        publish: actor !== "guest",
      },
    };
  } catch {
    return denied("unavailable");
  }
}
