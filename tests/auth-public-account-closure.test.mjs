import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import {
  closePublicAccount,
  closePublicAccountResult,
  eraseClosedPublicAccounts,
  publicClosureSchema,
  readErasureBacklog,
} from "../src/auth/public-account-closure.mjs";
import {
  createPublicReconfirmationStore,
  publicReconfirmationSchema,
} from "../src/auth/public-account-reconfirmation.mjs";
import { createAccountClosureRoute } from "../src/auth/public-account-closure-route.mjs";
import { digestToken } from "../src/auth/session.mjs";
import {
  closureLedgerSchema,
  createClosureRestoreLedger,
} from "../src/auth/closure-restore-ledger.mjs";
import { closureSourceSchema } from "../src/auth/closure-source-identity.mjs";

const expectedSourceId = "92345678-1234-4234-8234-123456789abc";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
function fixture(accountA = "a", accountB = "b") {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
    CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  const schema = [
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...publicReconfirmationSchema,
    ...publicClosureSchema,
    ...closureSourceSchema,
  ];
  for (const ddl of schema) sql.exec(ddl);
  sql.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(expectedSourceId);
  const now = Date.now();
  for (const [n, account, subject] of [
    [1, accountA, "member"],
    [2, accountA, "member"],
    [3, accountB, "other"],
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
            async first() {
              const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
              return sql.prepare(query).get(values) ?? null;
            },
            async all() {
              const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
              return { success: true, results: sql.prepare(query).all(values) };
            },
          };
        },
      };
    },
  };
  // Unit-only receipt stub; a separate integration test uses a real ledger DB.
  const ledger = {
    expectedSourceId,
    async isEnabled() {
      return true;
    },
    async recordClosed(id) {
      return !!sql.prepare("SELECT 1 FROM public_account_erasure_queue WHERE account_id=?").get(id);
    },
    async recordErased(id) {
      return !sql.prepare("SELECT 1 FROM auth_accounts WHERE id=?").get(id);
    },
  };
  const close = (over = {}, receipt = ledger) =>
    closePublicAccount(
      db,
      {
        sessionDigest: token(1),
        verifiedSubject: "member",
        protectedSubject: "founder",
        approved: true,
        confirmed: true,
        ...over,
      },
      receipt,
    );
  return { sql, db, close, now, ledger };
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

run("closure refuses unresolved dependency schemas without mutation", async (f) => {
  f.sql.exec("CREATE TABLE account_entitlements(account_id TEXT PRIMARY KEY)");
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_reconfirmation").get().n, 2);
});

async function routeFixture(f) {
  const raw = token(90);
  const digest = await digestToken(raw);
  f.sql.prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?").run(token(1));
  const insertSession = "INSERT INTO auth_account_sessions VALUES (?,?,?,0)";
  f.sql.prepare(insertSession).run(digest, "a", f.now + 3600000);
  f.sql
    .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
    .run(token(91), "c90", token(92), token(93), "", "", f.now, f.now + 600000);
  f.sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(token(91), digest);
  const store = createPublicReconfirmationStore(f.db);
  const intent = {
    sessionDigest: digest,
    stateDigest: token(94),
    verifier: token(95),
    nonce: token(96),
  };
  assert.ok(await store.issue(intent));
  assert.ok(await store.consume(intent));
  assert.equal(await store.markVerified({ ...intent, subject: "member" }), true);
  const origin = "https://studio.example";
  const route = createAccountClosureRoute({
    enabled: true,
    approved: true,
    origin,
    protectedSubject: "founder",
    store,
    close: (context) => closePublicAccount(f.db, context, f.ledger),
  });
  return (operation, body) =>
    route(
      new Request(origin + "/api/auth/account/closure/" + operation, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Cookie: "__Host-liveward_session=" + raw,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
}

run("real SQLite closure route consumes proof and cannot close a second time", async (f) => {
  const request = await routeFixture(f);
  assert.deepEqual(await (await request("status")).json(), {
    available: true,
    status: "verified",
  });
  assert.equal((await request("confirm", { confirmation: "delete" })).status, 403);
  const result = await request("confirm", { confirmation: "DELETE" });
  assert.deepEqual(await result.json(), { status: "closed" });
  assert.equal((await request("confirm", { confirmation: "DELETE" })).status, 403);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_reconfirmation").get().n, 0);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='b'").get().active, 1);
});

run("real SQLite cancellation invalidates a verified proof", async (f) => {
  const request = await routeFixture(f);
  assert.equal((await request("cancel", {})).status, 200);
  assert.equal((await request("confirm", { confirmation: "DELETE" })).status, 403);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
  const query = "SELECT verifier,nonce FROM public_account_reconfirmation WHERE phase=3";
  const row = f.sql.prepare(query);
  assert.deepEqual({ ...row.get() }, { verifier: "", nonce: "" });
});

run("closure refuses future account-owned sites without an erasure plan", async (f) => {
  f.sql.exec("CREATE TABLE sites(id TEXT PRIMARY KEY,owner TEXT)");
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 2);
});

run("hard erasure waits for callback fence and preserves unrelated accounts", async (f) => {
  assert.equal(await f.close(), true);
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_account_sessions").get().n, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_oauth_session_links").get().n, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_queue").get().n, 0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_write").get().n, 0);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='b'").get().active, 1);
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
});

run("hard erasure rechecks dependencies after closure", async (f) => {
  assert.equal(await f.close(), true);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  f.sql.exec("CREATE TABLE sites(id TEXT PRIMARY KEY,owner_id TEXT)");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_queue").get().n, 1);
});

run("unknown account foreign key blocks closure before mutation", async (f) => {
  f.sql.exec("CREATE TABLE future_content(id TEXT,owner TEXT REFERENCES auth_accounts(id))");
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_google_profiles").get().n, 2);
});

run("non-account-linked billing event table does not prevent closure", async (f) => {
  f.sql.exec("CREATE TABLE billing_events(id TEXT PRIMARY KEY,type TEXT,time INTEGER)");
  assert.equal(await f.close(), true);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
});

run("unknown session dependency introduced after closure blocks erasure", async (f) => {
  assert.equal(await f.close(), true);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  f.sql.exec(
    "CREATE TABLE future_session_data(id TEXT,session TEXT REFERENCES auth_account_sessions(digest))",
  );
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_queue").get().n, 1);
});

run("undeclared owner column in an unknown table blocks closure", async (f) => {
  f.sql.exec("CREATE TABLE future_assets(id TEXT,owner_id TEXT)");
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
});

run("one failed erasure does not block other accounts or expose identifiers", async (f) => {
  assert.equal(await f.close(), true);
  const start = Math.floor(f.now / 1000);
  const proof = f.sql.prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)");
  proof.run(token(3), token(82), "other", "", "", start, start + 300);
  assert.equal(await f.close({ sessionDigest: token(3), verifiedSubject: "other" }), true);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-90000");
  f.sql.exec(`CREATE TRIGGER fixture_block_a BEFORE DELETE ON auth_accounts
    WHEN OLD.id='a' BEGIN SELECT RAISE(ABORT,'fixture failure'); END`);
  assert.deepEqual(await readErasureBacklog(f.db), { pending: 2, overdue: 2, due: 2 });
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), false);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
  assert.equal(f.sql.prepare("SELECT id FROM auth_accounts").get().id, "a");
  const query = "SELECT retry_after>unixepoch() AS deferred FROM public_account_erasure_queue";
  const row = f.sql.prepare(query).get();
  assert.equal(row.deferred, 1);
  assert.deepEqual(await readErasureBacklog(f.db), { pending: 1, overdue: 1, due: 1 });
  f.sql.exec("DROP TRIGGER fixture_block_a");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
  f.sql.exec("UPDATE public_account_erasure_queue SET retry_after=0");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.deepEqual(await readErasureBacklog(f.db), { pending: 0, overdue: 0, due: 0 });
});

run("ledger outage blocks acknowledgment and hard erasure; queue survives", async (f) => {
  const unavailable = {
    expectedSourceId,
    isEnabled: async () => true,
    recordClosed: async () => false,
    recordErased: async () => false,
  };
  assert.equal(await f.close({}, unavailable), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 0);
  assert.equal(await eraseClosedPublicAccounts(f.db), false);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  assert.equal(await eraseClosedPublicAccounts(f.db, unavailable), false);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
  assert.deepEqual(await readErasureBacklog(f.db), { pending: 1, overdue: 0, due: 1 });
  f.sql.exec("UPDATE public_account_erasure_queue SET retry_after=0");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 1);
});

test("actual independent SQLite ledger receipt gates closure and hard erasure", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const other = "22345678-1234-4234-8234-123456789abc";
  const f = fixture(id, other);
  const sql = new DatabaseSync(":memory:");
  try {
    for (const ddl of closureLedgerSchema) sql.exec(ddl);
    sql.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,0)").run(expectedSourceId);
    const binding = {
      prepare(query) {
        return {
          bind(...args) {
            const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
            return {
              async first() {
                return sql.prepare(query).get(values) ?? null;
              },
              async all() {
                return { success: true, results: sql.prepare(query).all(values) };
              },
            };
          },
        };
      },
    };
    const ledger = createClosureRestoreLedger({
      source: f.db,
      ledger: binding,
      expectedSourceId,
    });
    sql.exec("UPDATE closure_lifecycle_control SET frozen=1");
    assert.equal(await f.close({}, ledger), false);
    sql.exec("UPDATE closure_lifecycle_control SET frozen=0");
    assert.equal(await f.close({}, ledger), true);
    const rows = await ledger.readPage();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account_id, id);
    assert.equal(rows[0].erased_at, null);
    f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
    assert.equal(await eraseClosedPublicAccounts(f.db, ledger, 6), false);
    sql.exec("UPDATE closure_lifecycle_control SET frozen=1");
    assert.equal(await eraseClosedPublicAccounts(f.db, ledger), false);
    assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
    sql.exec("UPDATE closure_lifecycle_control SET frozen=0");
    assert.equal(await eraseClosedPublicAccounts(f.db, ledger), true);
    const erased = await ledger.readPage();
    assert.equal(erased[0].closed_at, rows[0].closed_at);
    assert.ok(erased[0].erased_at >= erased[0].closed_at);
    assert.equal(f.sql.prepare("SELECT id FROM auth_accounts").get().id, other);
  } finally {
    sql.close();
    f.sql.close();
  }
});

run("source freeze prevents new closure and queued erasure writes", async (f) => {
  f.sql.exec("UPDATE deployment_identity SET restore_ready=0");
  assert.equal(await f.close(), false);
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
  f.sql.exec("UPDATE deployment_identity SET restore_ready=1");
  assert.equal(await f.close(), true);
  f.sql.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");
  f.sql.exec("UPDATE deployment_identity SET restore_ready=0");
  await eraseClosedPublicAccounts(f.db, f.ledger);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM auth_accounts").get().n, 2);
  f.sql.exec("UPDATE deployment_identity SET restore_ready=1");
  assert.equal(await eraseClosedPublicAccounts(f.db, f.ledger), true);
});

const closureContext = {
  sessionDigest: token(1),
  verifiedSubject: "member",
  protectedSubject: "founder",
  approved: true,
  confirmed: true,
};

run("closure result distinguishes committed source with missing receipt", async (f) => {
  const ledger = { ...f.ledger, recordClosed: async () => false };
  assert.equal(
    await closePublicAccountResult(f.db, closureContext, ledger),
    "closed_pending_confirmation",
  );
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_queue").get().n, 1);
});

run("lost source acknowledgment is not represented as closed", async (f) => {
  const db = {
    prepare(query) {
      return {
        bind(...args) {
          return {
            async all() {
              await f.db
                .prepare(query)
                .bind(...args)
                .all();
              throw Error("Fixture lost source acknowledgment");
            },
          };
        },
      };
    },
  };
  assert.equal(await closePublicAccountResult(db, closureContext, f.ledger), "unconfirmed");
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM public_account_erasure_queue").get().n, 1);
});

run("closure result reports not closed when the protected identity is denied", async (f) => {
  const context = { ...closureContext, protectedSubject: "member" };
  assert.equal(await closePublicAccountResult(f.db, context, f.ledger), "not_closed");
  assert.equal(f.sql.prepare("SELECT active FROM auth_accounts WHERE id='a'").get().active, 1);
});
