import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import {
  createPublicReconfirmationStore,
  publicReconfirmationSchema,
} from "../src/auth/public-account-reconfirmation.mjs";

const token = (n) => Buffer.alloc(32, n).toString("base64url");
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
    CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  for (const ddl of [...publicOAuthSchema, ...publicCallbackSchema, ...publicReconfirmationSchema])
    sql.exec(ddl);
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
  return { sql, store: createPublicReconfirmationStore(db) };
}
const intent = {
  sessionDigest: token(1),
  stateDigest: token(50),
  verifier: token(51),
  nonce: token(52),
};

test("reconfirmation is session bound and single use", async () => {
  const f = fixture();
  try {
    assert.ok(await f.store.issue(intent));
    assert.equal(await f.store.issue({ ...intent, stateDigest: token(60) }), null);
    assert.equal(await f.store.consume({ ...intent, sessionDigest: token(3) }), null);
    const result = await f.store.consume(intent);
    assert.equal(result.reconfirmation.subject, "member");
    assert.equal(result.verifier, intent.verifier);
    assert.equal(result.nonce, intent.nonce);
    assert.equal(await f.store.consume(intent), null);
    assert.equal(await f.store.markVerified({ ...intent, subject: "other" }), false);
    assert.equal(await f.store.markVerified({ ...intent, subject: "member" }), true);
    assert.equal(await f.store.markVerified({ ...intent, subject: "member" }), false);
    assert.equal(await f.store.issue(intent), null);
    const row = f.sql.prepare("SELECT phase,verifier,nonce FROM public_account_reconfirmation");
    assert.deepEqual({ ...row.get() }, { phase: 2, verifier: "", nonce: "" });
  } finally {
    f.sql.close();
  }
});

test("expired and revoked sessions cannot consume reconfirmation", async () => {
  const f = fixture();
  try {
    assert.ok(await f.store.issue(intent));
    f.sql.exec("UPDATE public_account_reconfirmation SET started_at=1,expires_at=301");
    assert.equal(await f.store.consume(intent), null);
    const renewed = { ...intent, stateDigest: token(60) };
    assert.ok(await f.store.issue(renewed));
    f.sql.exec("UPDATE auth_account_sessions SET revoked=1");
    assert.equal(await f.store.consume(renewed), null);
    assert.equal(await f.store.issue(intent), null);
  } finally {
    f.sql.close();
  }
});
