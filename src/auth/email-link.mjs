// Offline #61 email-link sign-in candidate. Not wired into the Worker and
// sends no email: createSignInLink returns a delivery object that a sender
// adapter (chosen later) must deliver, and that must never reach the browser.
//
// Properties:
// - The link token is 32 random bytes; only its SHA-256 digest is stored.
// - Tokens expire after 15 minutes and are consumed once, atomically.
// - The raw email address is never stored; accounts are keyed by a
//   domain-separated SHA-256 digest of the normalized address.
// - The browser gets the same response for a new address, a known address
//   and a throttled request, so the endpoint does not reveal accounts.
// - Accounts created here are "member" only. Founder access is never granted
//   by email; it needs a separate audited binding.
// Times are integer milliseconds, matching session.mjs.
import { digestToken } from "./session.mjs";

export const LINK_TTL_MS = 15 * 60 * 1000;
export const LINKS_PER_ADDRESS_PER_DAY = 3;
// Stays under the smallest free sender tier we are considering (100/day).
export const LINKS_PER_DAY = 90;
const DAY_MS = 86400000;
const MAX_EMAIL = 254;

export const EMAIL_LINK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS email_link_intents (
    token_digest TEXT PRIMARY KEY,
    email_digest TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS email_link_sends (
    scope TEXT NOT NULL,
    day INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (scope, day)
  )`,
  `CREATE TABLE IF NOT EXISTS email_accounts (
    id TEXT PRIMARY KEY,
    email_digest TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role = 'member'),
    created_at INTEGER NOT NULL
  )`,
];

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const validTime = (now) => Number.isSafeInteger(now) && now >= 0;

// Deliberately conservative: one @, no spaces, quotes or control characters,
// a dotted domain. Lower-cases the whole address so one person maps to one
// account; we do not strip dots or "+tags" because providers differ.
export function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return null;
  const [local, domain] = email.split("@");
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  if (domain.split(".").some((label) => !label || label.startsWith("-") || label.endsWith("-")))
    return null;
  return email;
}

export async function emailDigest(email) {
  const bytes = new TextEncoder().encode("liveward-email-v1:" + email);
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

// The only thing the browser ever sees from a request.
export const SIGN_IN_RESPONSE = Object.freeze({
  status: "check_email",
  message: "If that address can receive email, a sign-in link is on its way.",
});

// origin is the app origin, e.g. https://liveward.example. The token is put in
// the URL fragment so it never reaches server logs or link-scanning GETs; the
// landing page posts it to the consume endpoint after a click.
export async function createSignInLink({ store, email, origin, now }) {
  if (!validTime(now)) throw Error("Invalid time");
  if (typeof origin !== "string" || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin))
    throw Error("Invalid origin");
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, error: "invalid_email" };
  const digest = await emailDigest(normalized);
  const day = Math.floor(now / DAY_MS);
  const admitted = await store.admitSend({
    digest,
    day,
    perAddress: LINKS_PER_ADDRESS_PER_DAY,
    perDay: LINKS_PER_DAY,
  });
  if (admitted !== true) return { ok: true, response: SIGN_IN_RESPONSE, delivery: null };
  const token = encode(crypto.getRandomValues(new Uint8Array(32)));
  const tokenDigest = await digestToken(token);
  const expiresAt = now + LINK_TTL_MS;
  await store.saveIntent({ tokenDigest, emailDigest: digest, expiresAt });
  return {
    ok: true,
    response: SIGN_IN_RESPONSE,
    delivery: { to: normalized, url: `${origin}/signin#token=${token}`, expiresAt },
  };
}

// Returns a principal for issueSession, or null. A wrong, expired or reused
// token all give null. Accounts are created on first successful sign-in
// (open access), never on request, so requesting a link writes no account.
export async function consumeSignInLink({ store, token, now }) {
  if (!validTime(now)) return null;
  const tokenDigest = await digestToken(token);
  if (!tokenDigest) return null;
  const intent = await store.consumeIntent({ tokenDigest, now });
  if (!intent || typeof intent.emailDigest !== "string") return null;
  const account = await store.resolveAccount({
    emailDigest: intent.emailDigest,
    newId: encode(crypto.getRandomValues(new Uint8Array(16))),
    now,
  });
  if (!account || typeof account.id !== "string" || account.role !== "member") return null;
  return { kind: "account", id: account.id };
}

// D1 adapter. Each method is a single statement so it is atomic in D1.
export function d1EmailLinkStore(db) {
  return {
    async admitSend({ digest, day, perAddress, perDay }) {
      const bump = (scope, limit) =>
        db
          .prepare(
            `INSERT INTO email_link_sends (scope, day, count) VALUES (?1, ?2, 1)
             ON CONFLICT (scope, day) DO UPDATE SET count = count + 1 WHERE count < ?3
             RETURNING count`,
          )
          .bind(scope, day, limit)
          .first();
      // Per-address first, so one address cannot drain the shared budget.
      if (!(await bump("address:" + digest, perAddress))) return false;
      return Boolean(await bump("all", perDay));
    },
    async saveIntent({ tokenDigest, emailDigest, expiresAt }) {
      await db
        .prepare(
          "INSERT INTO email_link_intents (token_digest, email_digest, expires_at) VALUES (?1, ?2, ?3)",
        )
        .bind(tokenDigest, emailDigest, expiresAt)
        .run();
    },
    async consumeIntent({ tokenDigest, now }) {
      const row = await db
        .prepare(
          `DELETE FROM email_link_intents WHERE token_digest = ?1 AND expires_at > ?2
           RETURNING email_digest AS emailDigest`,
        )
        .bind(tokenDigest, now)
        .first();
      return row ? { emailDigest: row.emailDigest } : null;
    },
    async resolveAccount({ emailDigest, newId, now }) {
      await db
        .prepare(
          `INSERT INTO email_accounts (id, email_digest, role, created_at)
           VALUES (?1, ?2, 'member', ?3) ON CONFLICT (email_digest) DO NOTHING`,
        )
        .bind(newId, emailDigest, now)
        .run();
      return db
        .prepare("SELECT id, role FROM email_accounts WHERE email_digest = ?1")
        .bind(emailDigest)
        .first();
    },
    async prune(now) {
      const day = Math.floor(now / DAY_MS);
      await db.prepare("DELETE FROM email_link_intents WHERE expires_at <= ?1").bind(now).run();
      await db
        .prepare("DELETE FROM email_link_sends WHERE day < ?1")
        .bind(day - 1)
        .run();
    },
  };
}
