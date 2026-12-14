import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { closePublicAccount, publicClosureSchema } from "../src/auth/public-account-closure.mjs";
import { publicReconfirmationSchema } from "../src/auth/public-account-reconfirmation.mjs";

const token = (n) => Buffer.alloc(32, n).toString("base64url");
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
    CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  const schema = [
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...publicReconfirmationSchema,
    ...publicClosureSchema,
  ];
  for (const ddl of schema) sql.exec(ddl);
  const now = Date.now();
  for (const [n, account, subject] of [
    [1, "a", "member"],
    [2, "a", "member"],
    [3, "b", "other"],
  ]) {
    sql
      .prepare("INSERT OR IGNORE INTO auth_accounts VALUES (?,?,?,1)")
      .run(account, "https://accounts.google.com", subject);
    sql
      .prepare("INSERT OR IGNORE INTO auth_google_profiles VALUES (?,?,?,?)")
      .run(account, '{"name":"Fixture"}', now, now);
    sql
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .run(token(n), account, now + 3599000);
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
      .run(token(n + 10), "c" + n, token(n + 20), token(n + 30), "", "", now - 1000, now + 590000);
    sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(token(n + 10), token(n));
  }
  const start = Math.floor(now / 1000);
  const proof = sql.prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)");
  proof.run(token(1), token(80), "member", "", "", start, start + 300);
  proof.run(token(2), token(81), "member", "", "", start, start + 300);
  const db = {
    prepare(query) {
      return {
        bind(...args) {
          return {
            async all() {
              const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
              return { success: true, results: sql.prepare(query).all(values) };
            },
          };
        },
      };
    },
  };
  const close = (over = {}) =>
    closePublicAccount(db, {
      sessionDigest: token(1),
      verifiedSubject: "member",
      protectedSubject: "founder",
      approved: true,
      confirmed: true,
      ...over,
    });
  return { sql, close, now };
}
const run = (name, fn) =>
  test(name, async () => {
    const f = fixture();
    try {
      await fn(f);
    } finally {
      f.sql.close();
    }
  });

run("closure removes profile and revokes only the verified account", async (f) => {
  assert.equal(await f.close(), true);
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 0);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='b'").get().active, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 1);
  const revoked = f.sql.prepare("SELECT count(*) n FROM auth_account_sessions WHERE revoked=1");
  assert.equal(revoked.get().n, 2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_oauth_flows WHERE phase=3").get().n, 2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_closure_write").get().n, 0);
});

run("closure rejects missing approval, wrong identity and protected subject", async (f) => {
  for (const over of [
    { approved: false },
    { confirmed: false },
    { verifiedSubject: "other" },
    { protectedSubject: "member" },
    { protectedSubject: "" },
    { sessionDigest: token(99) },
  ])
    assert.equal(await f.close(over), false);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 2);
});

run("closure rejects stale or controlled session history", async (f) => {
  const expired = "UPDATE public_account_reconfirmation SET started_at=1,expires_at=301";
  f.sql.prepare(expired + " WHERE session_digest=?").run(token(1));
  assert.equal(await f.close(), false);
  f.sql
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .run(token(4), "a", f.now + 60000);
  assert.equal(await f.close({ sessionDigest: token(2) }), false);
});

run("closure requires a verified proof for the exact session", async (f) => {
  f.sql.prepare("UPDATE public_account_reconfirmation SET phase=1").run();
  assert.equal(await f.close(), false);
  assert.equal(await f.close({ sessionDigest: token(2) }), false);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 2);
});
