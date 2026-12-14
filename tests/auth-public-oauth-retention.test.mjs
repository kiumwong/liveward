import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { publicReconfirmationSchema } from "../src/auth/public-account-reconfirmation.mjs";
import {
  publicRetentionSchema,
  prunePublicOAuth,
  runPublicAuthCleanup,
} from "../src/auth/public-oauth-retention.mjs";
const day = 86400000;
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
 CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  const schema = [
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...publicReconfirmationSchema,
    ...publicRetentionSchema,
  ];
  for (const s of schema) sql.exec(s);
  const now = Date.now();
  let fail = false,
    lost = false;
  const db = {
    prepare(q) {
      return {
        bind(...args) {
          return () => {
            const v = Object.fromEntries(args.map((x, i) => [String(i + 1), x]));
            sql.prepare(q).run(v);
            return { success: true };
          };
        },
      };
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const r = stmts.map((s, i) => {
          if (fail && i === 2) throw Error("injected");
          return s();
        });
        sql.exec("COMMIT");
        if (lost) return [];
        return r;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const seed = (n, age, phase = 0, session = null) => {
    const t = now - age;
    sql
      .prepare(
        "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
      )
      .run("c" + n, "b" + n, t, t + 300000);
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,?)")
      .run("f" + n, "c" + n, "t" + n, "b" + n, "secret", "nonce", t, t + 600000, phase);
    if (session) {
      sql
        .prepare("INSERT OR IGNORE INTO auth_accounts VALUES (?,?,?,1)")
        .run("acct", "https://accounts.google.com", "sub");
      sql
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
        .run("s" + n, "acct", session.expires, session.revoked ?? 0);
      sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run("f" + n, "s" + n);
    }
  };
  const count = (table) => sql.prepare("SELECT count(*) AS n FROM " + table).get().n;
  return {
    sql,
    db,
    now,
    seed,
    count,
    fail: () => {
      fail = true;
    },
    lose: () => {
      lost = true;
    },
  };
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
run("scrubs expired unconsumed intent but retains recent tombstone", async (f) => {
  f.seed(1, 700000);
  assert.equal(await prunePublicOAuth(f.db), true);
  assert.deepEqual(
    { ...f.sql.prepare("SELECT phase,verifier,nonce FROM public_oauth_flows").get() },
    { phase: 3, verifier: "", nonce: "" },
  );
  assert.equal(f.count("public_oauth_challenges"), 1);
});
run("preserves active intent and rolling rate history", async (f) => {
  f.seed(1, 1000);
  f.seed(2, day - 60000, 3);
  await prunePublicOAuth(f.db);
  assert.equal(f.count("public_oauth_flows"), 2);
  assert.equal(
    f.sql.prepare("SELECT verifier FROM public_oauth_flows WHERE state_digest='f1'").get().verifier,
    "secret",
  );
});
run("retains live provenance even after tombstone window", async (f) => {
  f.seed(1, day + 1000, 2, { expires: f.now + 60000 });
  await prunePublicOAuth(f.db);
  for (const t of [
    "public_oauth_flows",
    "public_oauth_session_links",
    "public_oauth_challenges",
    "auth_account_sessions",
    "auth_accounts",
  ])
    assert.equal(f.count(t), 1);
});
run("preserves expired and revoked session provenance without explicit policy", async (f) => {
  f.seed(1, day + 1000, 2, { expires: f.now - 1000 });
  f.seed(2, day + 2000, 2, { expires: f.now + 1000, revoked: 1 });
  assert.equal(await prunePublicOAuth(f.db), true);
  for (const table of [
    "public_oauth_flows",
    "public_oauth_session_links",
    "public_oauth_challenges",
    "auth_account_sessions",
  ])
    assert.equal(f.count(table), 2);
  assert.equal(f.count("auth_accounts"), 1);
});
run("bounds deletions per pass", async (f) => {
  for (let n = 1; n <= 3; n++) f.seed(n, day + 1000 * n, 3);
  assert.equal(await prunePublicOAuth(f.db, { limit: 1 }), true);
  assert.equal(f.count("public_oauth_flows"), 2);
  assert.equal(f.count("public_oauth_challenges"), 2);
});
run("rolls back entire batch on statement failure", async (f) => {
  f.seed(1, day + 1000, 2, { expires: f.now - 1000 });
  f.fail();
  assert.equal(await prunePublicOAuth(f.db), false);
  assert.equal(f.count("public_oauth_session_links"), 1);
  assert.equal(f.count("public_oauth_flows"), 1);
});
run("unknown acknowledgment fails closed and invalid bound performs no work", async (f) => {
  f.seed(1, day + 1000, 3);
  assert.equal(await prunePublicOAuth(f.db, { limit: 0 }), false);
  assert.equal(f.count("public_oauth_flows"), 1);
  f.lose();
  assert.equal(await prunePublicOAuth(f.db), false);
  assert.equal(f.count("public_oauth_flows"), 0);
});

run("approved cleanup deletes only eligible public sessions and preserves accounts", async (f) => {
  f.seed(1, 9 * day, 2, { expires: f.now - 8 * day });
  f.seed(2, 3 * day, 2, { expires: f.now - 2 * day });
  f.seed(3, 1000, 2, { expires: f.now + 60000 });
  f.sql
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
    .run("controlled", "acct", f.now - 8 * day, 1);
  assert.equal(await prunePublicOAuth(f.db, { attemptAge: 2 * day, sessionAge: 7 * day }), true);
  assert.equal(f.count("auth_account_sessions"), 3);
  assert.equal(f.count("public_oauth_session_links"), 2);
  assert.equal(f.count("auth_accounts"), 1);
  assert.equal(f.count("public_oauth_cleanup_sessions"), 0);
});
test("scheduled cleanup is explicitly gated and validates policy", async () => {
  const calls = [];
  const db = {};
  const prune = async (...args) => {
    calls.push(args);
    return true;
  };
  const config = {
    DB: db,
    PUBLIC_AUTH_CLEANUP_ENABLED: "true",
    PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "24",
    PUBLIC_AUTH_SESSION_RETENTION_HOURS: "168",
  };
  assert.equal(await runPublicAuthCleanup({ DB: db }, prune), "disabled");
  assert.equal(
    await runPublicAuthCleanup({ ...config, PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "1" }, prune),
    "invalid_policy",
  );
  assert.equal(calls.length, 0);
  assert.equal(await runPublicAuthCleanup(config, prune), "completed");
  assert.deepEqual(calls, [[db, { limit: 50, attemptAge: day, sessionAge: 7 * day }]]);
});

run("scheduled cleanup removes expired reconfirmation proofs in bounded batches", async (f) => {
  const now = Math.floor(f.now / 1000);
  const insert = f.sql.prepare(
    "INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,?)",
  );
  for (let n = 1; n <= 4; n++) {
    f.seed(n, 1000, 2, { expires: f.now + 60000 });
    const start = n === 4 ? now : now - 400 - n;
    insert.run("s" + n, "proof" + n, "sub", "secret", "nonce", start, start + 300, n % 3);
  }
  const options = { limit: 1, attemptAge: 2 * day, sessionAge: 7 * day };
  assert.equal(await prunePublicOAuth(f.db, options), true);
  assert.equal(f.count("public_account_reconfirmation"), 3);
  assert.equal(await prunePublicOAuth(f.db, options), true);
  assert.equal(await prunePublicOAuth(f.db, options), true);
  assert.equal(f.count("public_account_reconfirmation"), 1);
  const row = f.sql.prepare("SELECT session_digest FROM public_account_reconfirmation").get();
  assert.equal(row.session_digest, "s4");
  assert.equal(f.count("auth_account_sessions"), 4);
  assert.equal(f.count("auth_accounts"), 1);
});

run("failed cleanup rolls back expired proof removal", async (f) => {
  f.seed(1, 1000, 2, { expires: f.now + 60000 });
  const insert = "INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,?)";
  f.sql.prepare(insert).run("s1", "proof1", "sub", "secret", "nonce", 1, 301, 1);
  f.fail();
  const options = { attemptAge: 2 * day, sessionAge: 7 * day };
  assert.equal(await prunePublicOAuth(f.db, options), false);
  assert.equal(f.count("public_account_reconfirmation"), 1);
});

run("cleanup never detaches retained public session provenance", async (f) => {
  f.seed(1, 9 * day, 2, { expires: f.now - 8 * day });
  f.seed(2, 3 * day, 2, { expires: f.now - 2 * day });
  assert.equal(await prunePublicOAuth(f.db), true);
  assert.equal(f.count("public_oauth_session_links"), 2);
  const policy = { attemptAge: 2 * day, sessionAge: 7 * day };
  assert.equal(await prunePublicOAuth(f.db, policy), true);
  assert.equal(f.count("auth_account_sessions"), 1);
  assert.equal(f.count("public_oauth_session_links"), 1);
  const retained = f.sql.prepare("SELECT digest FROM public_oauth_session_links").get();
  assert.equal(retained.digest, "s2");
  assert.equal(f.count("auth_accounts"), 1);
});

run("24-hour retention preserves the rolling admission window", async (f) => {
  f.seed(1, day - 60000, 3);
  f.seed(2, day + 60000, 3);
  const options = { attemptAge: day, sessionAge: 7 * day };
  assert.equal(await prunePublicOAuth(f.db, options), true);
  assert.equal(f.count("public_oauth_flows"), 1);
  const row = f.sql.prepare("SELECT state_digest FROM public_oauth_flows").get();
  assert.equal(row.state_digest, "f1");
});
