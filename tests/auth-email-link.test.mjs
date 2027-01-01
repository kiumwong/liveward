import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EMAIL_LINK_SCHEMA,
  LINK_TTL_MS,
  LINKS_PER_ADDRESS_PER_DAY,
  LINKS_PER_DAY,
  SIGN_IN_RESPONSE,
  consumeSignInLink,
  createSignInLink,
  d1EmailLinkStore,
  emailDigest,
  normalizeEmail,
} from "../src/auth/email-link.mjs";
import { issueSession } from "../src/auth/session.mjs";

// Minimal D1-shaped shim over node:sqlite, local tests only.
function d1(path = ":memory:") {
  const db = new DatabaseSync(path);
  for (const sql of EMAIL_LINK_SCHEMA) db.exec(sql);
  const shim = {
    raw: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      const bound = {
        bind(...values) {
          args = values;
          return bound;
        },
        async first() {
          const row = stmt.get(...args);
          return row ? { ...row } : null;
        },
        async run() {
          return stmt.run(...args);
        },
      };
      return bound;
    },
  };
  return shim;
}

const origin = "https://liveward.example";
const now = 1800000000000;
const tokenFrom = (url) => new URL(url).hash.slice("#token=".length);

test("normalizes plausible addresses and rejects malformed ones", () => {
  assert.equal(normalizeEmail("  Dana@Example.COM "), "dana@example.com");
  assert.equal(normalizeEmail("a+tag@sub.example.org"), "a+tag@sub.example.org");
  for (const bad of [
    "",
    "no-at",
    "a@b",
    "a@@b.com",
    "a b@c.com",
    ".a@b.com",
    "a..b@c.com",
    "a@-b.com",
    "a@b..com",
    "a\tb@c.com",
    '"q"@b.com',
    "x".repeat(65) + "@b.com",
    null,
  ])
    assert.equal(normalizeEmail(bad), null, String(bad));
});

test("link carries token in fragment, stores only digests, consumes once", async () => {
  const db = d1();
  const store = d1EmailLinkStore(db);
  const out = await createSignInLink({ store, email: "Dana@Example.com", origin, now });
  assert.deepEqual(out.response, SIGN_IN_RESPONSE);
  assert.equal(out.delivery.to, "dana@example.com");
  assert.match(out.delivery.url, /^https:\/\/liveward\.example\/signin#token=[A-Za-z0-9_-]{43}$/);
  assert.equal(out.delivery.expiresAt, now + LINK_TTL_MS);
  const token = tokenFrom(out.delivery.url);
  const dump = JSON.stringify(db.raw.prepare("SELECT * FROM email_link_intents").all());
  assert.ok(!dump.includes(token) && !dump.includes("dana"));
  // No account is written by a request.
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM email_accounts").get().n, 0);

  const principal = await consumeSignInLink({ store, token, now: now + 1000 });
  assert.equal(principal.kind, "account");
  assert.match(principal.id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(await consumeSignInLink({ store, token, now: now + 2000 }), null);
  const row = db.raw.prepare("SELECT email_digest, role FROM email_accounts").get();
  assert.equal(row.email_digest, await emailDigest("dana@example.com"));
  assert.equal(row.role, "member");

  // The principal works with the existing session issuer.
  let rotated;
  const cookie = await issueSession({
    store: { rotate: async (v) => ((rotated = v), true) },
    principal,
    now,
    expiresAt: now + 3600000,
  });
  assert.match(cookie, /^__Host-liveward_session=/);
  assert.deepEqual(rotated.principal, principal);
});

test("same address signs in to the same account", async () => {
  const store = d1EmailLinkStore(d1());
  const ids = [];
  for (const email of ["sam@example.com", "SAM@example.com"]) {
    const { delivery } = await createSignInLink({ store, email, origin, now });
    ids.push((await consumeSignInLink({ store, token: tokenFrom(delivery.url), now })).id);
  }
  assert.equal(ids[0], ids[1]);
});

test("expired, malformed and unknown tokens give null", async () => {
  const store = d1EmailLinkStore(d1());
  const { delivery } = await createSignInLink({ store, email: "a@b.co", origin, now });
  const token = tokenFrom(delivery.url);
  assert.equal(await consumeSignInLink({ store, token, now: now + LINK_TTL_MS }), null);
  assert.equal(await consumeSignInLink({ store, token: "short", now }), null);
  assert.equal(await consumeSignInLink({ store, token: "A".repeat(43), now }), null);
  assert.equal(await consumeSignInLink({ store, token, now: -1 }), null);
});

test("throttled requests look identical to the browser and send nothing", async () => {
  const store = d1EmailLinkStore(d1());
  const responses = [];
  for (let i = 0; i < LINKS_PER_ADDRESS_PER_DAY + 2; i++) {
    const out = await createSignInLink({ store, email: "c@d.io", origin, now });
    responses.push(out.response);
    assert.equal(out.delivery === null, i >= LINKS_PER_ADDRESS_PER_DAY);
  }
  assert.ok(responses.every((r) => r === SIGN_IN_RESPONSE));
  // The next UTC day resets the per-address count.
  const later = await createSignInLink({ store, email: "c@d.io", origin, now: now + 86400000 });
  assert.ok(later.delivery);
});

test("shared daily send budget holds across addresses", async () => {
  const store = d1EmailLinkStore(d1());
  let sent = 0;
  for (let i = 0; i < LINKS_PER_DAY + 5; i++) {
    const out = await createSignInLink({ store, email: `u${i}@example.com`, origin, now });
    if (out.delivery) sent++;
  }
  assert.equal(sent, LINKS_PER_DAY);
});

test("invalid input is rejected before any write", async () => {
  const store = {
    admitSend: () => assert.fail("unexpected write"),
    saveIntent: () => assert.fail("unexpected write"),
  };
  assert.deepEqual(await createSignInLink({ store, email: "nope", origin, now }), {
    ok: false,
    error: "invalid_email",
  });
  await assert.rejects(createSignInLink({ store, email: "a@b.co", origin: "http://x.io", now }));
  await assert.rejects(createSignInLink({ store, email: "a@b.co", origin, now: 1.5 }));
});

test("only member accounts become principals", async () => {
  const store = {
    consumeIntent: async () => ({ emailDigest: "x" }),
    resolveAccount: async () => ({ id: "acct", role: "founder" }),
  };
  assert.equal(await consumeSignInLink({ store, token: "A".repeat(43), now }), null);
});

test("one consumer wins across two connections to a persisted database", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lw-email-"));
  const path = join(dir, "db.sqlite");
  try {
    const a = d1(path);
    const b = d1(path);
    const { delivery } = await createSignInLink({
      store: d1EmailLinkStore(a),
      email: "race@example.com",
      origin,
      now,
    });
    const token = tokenFrom(delivery.url);
    const results = await Promise.all([
      consumeSignInLink({ store: d1EmailLinkStore(a), token, now }),
      consumeSignInLink({ store: d1EmailLinkStore(b), token, now }),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    a.raw.close();
    b.raw.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prune removes expired intents and old counters", async () => {
  const db = d1();
  const store = d1EmailLinkStore(db);
  await createSignInLink({ store, email: "p@q.io", origin, now });
  await store.prune(now + 3 * 86400000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM email_link_intents").get().n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM email_link_sends").get().n, 0);
});
