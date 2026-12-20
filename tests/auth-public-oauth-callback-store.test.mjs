import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import {
  publicCallbackSchema,
  createPublicOAuthCallbackStore,
} from "../src/auth/public-oauth-callback-store.mjs";
const tok = (n) => Buffer.alloc(32, n).toString("base64url");
const identity = { issuer: "https://accounts.google.com", subject: "synthetic-subject" };
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
    CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  for (const s of [...publicOAuthSchema, ...publicCallbackSchema]) sql.exec(s);
  let lost = false;
  const db = {
    prepare(q) {
      return {
        bind(...args) {
          const stmt = sql.prepare(q);
          const v = Object.fromEntries(args.map((x, i) => [String(i + 1), x]));
          return {
            async all() {
              const results = stmt.all(v);
              if (lost) throw Error("lost acknowledgement");
              return { success: true, results };
            },
            async first() {
              return stmt.get(v) ?? null;
            },
            run() {
              stmt.run(v);
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const r = stmts.map((s) => s.run());
        sql.exec("COMMIT");
        return r;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const store = createPublicOAuthCallbackStore(db);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const seed = (n = 1, expiry = now + 599000) =>
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,0)")
      .run(
        tok(n),
        "challenge-" + n,
        tok(n + 10),
        tok(n + 20),
        tok(n + 30),
        tok(n + 40),
        now - 1000,
        expiry,
      );
  const ctx = (n = 1) => ({ mode: "public", stateDigest: tok(n), browserDigest: tok(n + 20), now });
  const commit = (n = 1, over = {}) =>
    store.commit({
      ...ctx(n),
      identity,
      previousDigest: null,
      sessionDigest: tok(n + 50),
      expiresAt: now + 3600000,
      ...over,
    });
  const count = (t) => sql.prepare("SELECT COUNT(*) AS n FROM " + t).get().n;
  return {
    sql,
    store,
    seed,
    ctx,
    commit,
    count,
    now,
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
run("public intent consumed once; wrong browser and controlled mode rejected", async (f) => {
  f.seed();
  assert.equal(await f.store.consume({ ...f.ctx(), mode: "test" }), null);
  assert.equal(await f.store.consume({ ...f.ctx(), browserDigest: tok(99) }), null);
  assert.ok(await f.store.consume(f.ctx()));
  assert.equal(await f.store.consume(f.ctx()), null);
});
run("successful commit creates canonical account and provenance once", async (f) => {
  f.seed();
  await f.store.consume(f.ctx());
  assert.equal(await f.commit(), true);
  assert.equal(await f.commit(), false);
  assert.equal(f.count("auth_accounts"), 1);
  assert.equal(f.count("auth_account_sessions"), 1);
  assert.ok(await f.store.lookupPublicSession(tok(51), f.now));
  const row = f.sql.prepare("SELECT phase,verifier,nonce FROM public_oauth_flows").get();
  assert.deepEqual({ ...row }, { phase: 2, verifier: "", nonce: "" });
});
run("returning identity reuses canonical account", async (f) => {
  f.seed(1);
  await f.store.consume(f.ctx(1));
  assert.equal(await f.commit(1), true);
  await f.store.cancel(f.ctx(1));
  f.seed(2);
  await f.store.consume(f.ctx(2));
  assert.equal(await f.commit(2), true);
  assert.equal(f.count("auth_accounts"), 1);
  assert.equal(f.count("auth_account_sessions"), 2);
  assert.equal(await f.store.lookupPublicSession(tok(51), f.now), null);
  assert.ok(await f.store.lookupPublicSession(tok(52), f.now));
});
run("controlled session cannot pass public provenance", async (f) => {
  f.sql
    .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
    .run("existing", identity.issuer, identity.subject);
  f.sql
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .run(tok(51), "existing", f.now + 60000);
  assert.equal(await f.store.lookupPublicSession(tok(51), f.now), null);
});
run("unconsumed, wrong browser, prior cookie and wrong mode cannot commit", async (f) => {
  f.seed();
  assert.equal(await f.commit(), false);
  await f.store.consume(f.ctx());
  for (const over of [{ mode: "test" }, { browserDigest: tok(98) }, { previousDigest: tok(99) }])
    assert.equal(await f.commit(1, over), false);
  assert.equal(f.count("auth_accounts"), 0);
});
run("database clock rejects expired intent even with earlier caller timestamp", async (f) => {
  f.seed(1, f.now);
  assert.equal(await f.store.consume({ ...f.ctx(), now: f.now - 2000 }), null);
  assert.equal(await f.commit(1, { now: f.now - 2000, expiresAt: f.now + 30000 }), false);
});
run("cancellation before commit fences callback; tombstone retained", async (f) => {
  f.seed();
  await f.store.consume(f.ctx());
  assert.equal(await f.store.cancel(f.ctx()), true);
  assert.equal(await f.commit(), false);
  assert.equal(f.count("public_oauth_flows"), 1);
  assert.equal(f.count("auth_accounts"), 0);
});
run("unknown commit ack returns false; cancel revokes committed successor", async (f) => {
  f.seed();
  await f.store.consume(f.ctx());
  f.lose();
  assert.equal(await f.commit(), false);
  assert.equal(f.count("auth_account_sessions"), 1);
  assert.equal(await f.store.cancel(f.ctx()), true);
  assert.equal(await f.store.lookupPublicSession(tok(51), f.now), null);
});
run("inactive canonical account cannot be enrolled again", async (f) => {
  f.sql
    .prepare("INSERT INTO auth_accounts VALUES (?,?,?,0)")
    .run("inactive", identity.issuer, identity.subject);
  f.seed();
  await f.store.consume(f.ctx());
  assert.equal(await f.commit(), false);
  assert.equal(f.count("auth_account_sessions"), 0);
});
