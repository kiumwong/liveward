// Synthetic restore drill for the operator-only restore executor. Two SQLite
// files stand in for the source D1 and the independent ledger D1; a source
// restore is simulated by reopening a VACUUM INTO snapshot taken before
// closure. Synthetic data only; not a hosted D1 restore.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { publicReconfirmationSchema } from "../src/auth/public-account-reconfirmation.mjs";
import {
  closePublicAccount,
  eraseClosedPublicAccounts,
  publicClosureSchema,
} from "../src/auth/public-account-closure.mjs";
import {
  closureLedgerSchema,
  createClosureRestoreLedger,
} from "../src/auth/closure-restore-ledger.mjs";
import { closureSourceSchema } from "../src/auth/closure-source-identity.mjs";
import {
  RESTORE_PAGE_LIMIT,
  reapplyRestoredClosures,
  verifyRestoreCoverage,
} from "../src/auth/closure-restore-executor.mjs";

const SOURCE_ID = "92345678-1234-4234-8234-123456789abc";
const A = "12345678-1234-4234-8234-123456789abc";
const B = "22345678-1234-4234-8234-123456789abc";
const token = (n) => Buffer.alloc(32, n).toString("base64url");

// D1-shaped binding over node:sqlite, with an atomic batch.
function bind(sql) {
  const run = (query, args) => {
    const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
    return {
      query,
      values,
      async first() {
        return sql.prepare(query).get(values) ?? null;
      },
      async all() {
        return { success: true, results: sql.prepare(query).all(values) };
      },
    };
  };
  return {
    prepare: (query) => ({ bind: (...args) => run(query, args) }),
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const out = statements.map((s) => ({
          success: true,
          results: sql.prepare(s.query).all(s.values),
        }));
        sql.exec("COMMIT");
        return out;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function createSource(path) {
  const sql = new DatabaseSync(path);
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT;
    CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`);
  for (const ddl of [
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...publicReconfirmationSchema,
    ...publicClosureSchema,
    ...closureSourceSchema,
  ])
    sql.exec(ddl);
  sql.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(SOURCE_ID);
  const now = Date.now();
  for (const [n, account, subject] of [
    [1, A, "member"],
    [2, A, "member"],
    [3, B, "other"],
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
  sql
    .prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)")
    .run(token(1), token(80), "member", "", "", start, start + 300);
  return sql;
}

function createLedger(path) {
  const sql = new DatabaseSync(path);
  for (const ddl of closureLedgerSchema) sql.exec(ddl);
  sql.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,0)").run(SOURCE_ID);
  return sql;
}

const count = (sql, query, ...args) => sql.prepare(query).get(...args).n;
const freeze = (ledger, frozen) =>
  ledger.prepare("UPDATE closure_lifecycle_control SET frozen=?").run(frozen);

async function drill(fn) {
  const dir = mkdtempSync(join(tmpdir(), "liveward-restore-drill-"));
  const snapshot = join(dir, "source-before-closure.sqlite");
  let source = createSource(join(dir, "source.sqlite"));
  const ledger = createLedger(join(dir, "ledger.sqlite"));
  try {
    const ctx = {
      dir,
      ledger,
      get source() {
        return source;
      },
      args: () => ({ source: bind(source), ledger: bind(ledger), expectedSourceId: SOURCE_ID }),
      adapter: () =>
        createClosureRestoreLedger({
          source: bind(source),
          ledger: bind(ledger),
          expectedSourceId: SOURCE_ID,
        }),
      snapshot: () => source.exec(`VACUUM INTO '${snapshot}'`),
      restore() {
        source.close();
        source = new DatabaseSync(snapshot);
        source.exec("PRAGMA foreign_keys=ON");
      },
    };
    await fn(ctx);
  } finally {
    source.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const closeA = (ctx) =>
  closePublicAccount(
    bind(ctx.source),
    {
      sessionDigest: token(1),
      verifiedSubject: "member",
      protectedSubject: "founder",
      approved: true,
      confirmed: true,
    },
    ctx.adapter(),
  );
const makeDue = (ctx) =>
  ctx.source.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1");

test("restore drill: closed and erased account restored live is re-closed, verified, erased again", async () => {
  await drill(async (ctx) => {
    // 1. Normal operation: snapshot, then close and erase A with a real ledger.
    ctx.snapshot();
    assert.equal(await closeA(ctx), true);
    makeDue(ctx);
    assert.equal(await eraseClosedPublicAccounts(bind(ctx.source), ctx.adapter()), true);
    assert.equal(count(ctx.source, "SELECT count(*) n FROM auth_accounts WHERE id=?", A), 0);
    const [receipt] = await ctx.adapter().readPage();
    assert.equal(receipt.account_id, A);
    assert.ok(receipt.erased_at >= receipt.closed_at);

    // 2. Executor refuses while the independent ledger is not frozen, and writes nothing.
    assert.deepEqual(await reapplyRestoredClosures(ctx.args()), { refused: "ledger_not_frozen" });

    // 3. Freeze the ledger, then restore the source to before closure. The
    //    restored marker is rewound to enabled and A is live again.
    freeze(ctx.ledger, 1);
    ctx.restore();
    const s = ctx.source;
    assert.equal(s.prepare("SELECT restore_ready r FROM deployment_identity").get().r, 1);
    assert.equal(s.prepare("SELECT active FROM auth_accounts WHERE id=?").get(A).active, 1);
    assert.equal(count(s, "SELECT count(*) n FROM auth_account_sessions WHERE revoked=0"), 3);

    // The ledger freeze alone already stops closure and erasure on the restored source.
    assert.equal(await eraseClosedPublicAccounts(bind(s), ctx.adapter()), false);

    // 4. Coverage before the executor: not ready, A is open.
    const before = await verifyRestoreCoverage(ctx.args());
    assert.equal(before.ready, false);
    assert.equal(before.open, 1);

    // 5. Wrong identity is refused before any write: a different expected id
    //    fails the ledger check; a source bound to another database fails the marker.
    const otherId = "a2345678-1234-4234-8234-123456789abc";
    assert.deepEqual(await reapplyRestoredClosures({ ...ctx.args(), expectedSourceId: otherId }), {
      refused: "ledger_not_frozen",
    });
    s.prepare("UPDATE deployment_identity SET id=?").run(otherId);
    assert.deepEqual(await reapplyRestoredClosures(ctx.args()), { refused: "source_identity" });
    s.prepare("UPDATE deployment_identity SET id=?").run(SOURCE_ID);
    assert.equal(count(s, "SELECT count(*) n FROM auth_account_sessions WHERE revoked=0"), 3);

    // 6. Executor: re-closes A by exact UUID, pins the source marker frozen.
    const result = await reapplyRestoredClosures(ctx.args());
    assert.deepEqual(result, {
      reclosed: 1,
      absent: 0,
      unavailable: 0,
      dependencies: "clear",
      next: null,
    });
    assert.equal(s.prepare("SELECT restore_ready r FROM deployment_identity").get().r, 0);
    assert.equal(s.prepare("SELECT active FROM auth_accounts WHERE id=?").get(A).active, 0);
    assert.equal(
      count(s, "SELECT count(*) n FROM auth_account_sessions WHERE account_id=? AND revoked=0", A),
      0,
    );
    assert.equal(count(s, "SELECT count(*) n FROM auth_google_profiles WHERE account_id=?", A), 0);
    assert.equal(count(s, "SELECT count(*) n FROM public_account_reconfirmation"), 0);
    assert.equal(count(s, "SELECT count(*) n FROM public_oauth_flows WHERE phase=3"), 2);
    const queued = s.prepare("SELECT * FROM public_account_erasure_queue").get();
    assert.equal(queued.account_id, A);
    assert.equal(queued.closed_at, receipt.closed_at, "first closure time from the ledger");
    assert.ok(queued.eligible_at >= Math.floor(Date.now() / 1000) + 600, "fresh callback fence");
    // The unrelated account is untouched.
    assert.equal(s.prepare("SELECT active FROM auth_accounts WHERE id=?").get(B).active, 1);
    assert.equal(
      count(s, "SELECT count(*) n FROM auth_account_sessions WHERE account_id=? AND revoked=0", B),
      1,
    );
    assert.equal(count(s, "SELECT count(*) n FROM auth_google_profiles WHERE account_id=?", B), 1);

    // Idempotent: a second run changes nothing and still reports closed.
    assert.equal((await reapplyRestoredClosures(ctx.args())).reclosed, 1);
    assert.equal(count(s, "SELECT count(*) n FROM public_account_erasure_queue"), 1);

    // 7. Coverage is ready, and nothing reopened automatically.
    const after = await verifyRestoreCoverage(ctx.args());
    assert.deepEqual(after, {
      closed: 1,
      absent: 0,
      open: 0,
      unavailable: 0,
      dependencies: "clear",
      ready: true,
      next: null,
    });
    assert.equal(
      ctx.ledger.prepare("SELECT frozen FROM closure_lifecycle_control").get().frozen,
      1,
    );
    assert.equal(s.prepare("SELECT restore_ready r FROM deployment_identity").get().r, 0);
    assert.equal(
      (await ctx.adapter().readPage())[0].erased_at,
      receipt.erased_at,
      "ledger unchanged",
    );

    // 8. Manual reopen (both signals), then the normal pass erases A again.
    freeze(ctx.ledger, 0);
    s.exec("UPDATE deployment_identity SET restore_ready=1");
    makeDue(ctx);
    assert.equal(await eraseClosedPublicAccounts(bind(s), ctx.adapter()), true);
    assert.equal(count(s, "SELECT count(*) n FROM auth_accounts WHERE id=?", A), 0);
    assert.equal(count(s, "SELECT count(*) n FROM auth_accounts WHERE id=?", B), 1);
    const [final] = await ctx.adapter().readPage();
    assert.equal(final.closed_at, receipt.closed_at);
    assert.ok(final.erased_at >= final.closed_at);
  });
});

test("restore drill: an unknown account dependency blocks readiness but still re-closes", async () => {
  await drill(async (ctx) => {
    ctx.snapshot();
    assert.equal(await closeA(ctx), true);
    freeze(ctx.ledger, 1);
    ctx.restore();
    ctx.source.exec("CREATE TABLE future_projects(id TEXT PRIMARY KEY, owner TEXT)");
    const result = await reapplyRestoredClosures(ctx.args());
    assert.equal(result.reclosed, 1);
    assert.equal(result.dependencies, "blocked");
    const coverage = await verifyRestoreCoverage(ctx.args());
    assert.equal(coverage.closed, 1);
    assert.equal(coverage.ready, false);
  });
});

test("restore drill: a receipt whose account is absent after restore counts as absent", async () => {
  await drill(async (ctx) => {
    ctx.snapshot();
    assert.equal(await closeA(ctx), true);
    freeze(ctx.ledger, 1);
    ctx.restore();
    ctx.source.exec(`DELETE FROM public_account_reconfirmation;
      DELETE FROM public_oauth_session_links WHERE digest IN (SELECT digest FROM auth_account_sessions WHERE account_id='${A}');
      DELETE FROM auth_account_sessions WHERE account_id='${A}';
      DELETE FROM auth_google_profiles WHERE account_id='${A}';
      DELETE FROM auth_accounts WHERE id='${A}';`);
    const result = await reapplyRestoredClosures(ctx.args());
    assert.equal(result.absent, 1);
    assert.equal(result.reclosed, 0);
    assert.equal(count(ctx.source, "SELECT count(*) n FROM public_account_erasure_queue"), 0);
    assert.equal((await verifyRestoreCoverage(ctx.args())).ready, true);
  });
});

test("executor refuses bad input, unprovisioned ledger and an unfrozen source marker check", async () => {
  await drill(async (ctx) => {
    const args = ctx.args();
    for (const over of [
      { source: args.ledger },
      { expectedSourceId: "not-a-uuid" },
      { after: "x" },
      { limit: 0 },
      { limit: RESTORE_PAGE_LIMIT + 1 },
    ])
      assert.deepEqual(await reapplyRestoredClosures({ ...args, ...over }), { refused: "input" });
    assert.equal(await verifyRestoreCoverage({ ...args, limit: 6 }), null);
    ctx.ledger.exec("DELETE FROM closure_lifecycle_control");
    assert.deepEqual(await reapplyRestoredClosures(args), { refused: "ledger_not_frozen" });
    // Ledger frozen but source marker enabled: verification is never ready.
    ctx.ledger.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,1)").run(SOURCE_ID);
    assert.equal((await verifyRestoreCoverage(args)).ready, false);
  });
});

test("executor pages receipts within the query budget", async () => {
  await drill(async (ctx) => {
    freeze(ctx.ledger, 1);
    const ids = Array.from({ length: 7 }, (_, i) => `3${i}345678-1234-4234-8234-123456789abc`);
    for (const id of ids)
      ctx.ledger.prepare("INSERT INTO closure_restore_ledger VALUES (?,1,NULL)").run(id);
    const first = await reapplyRestoredClosures(ctx.args());
    assert.equal(first.absent, RESTORE_PAGE_LIMIT);
    assert.equal(first.next, ids[RESTORE_PAGE_LIMIT - 1]);
    const second = await reapplyRestoredClosures({ ...ctx.args(), after: first.next });
    assert.equal(second.absent, 2);
    assert.equal(second.next, null);
  });
});

test("the Worker never imports the restore executor", () => {
  for (const file of ["src/worker.mjs", "src/auth/public-account-closure-route.mjs"])
    assert.doesNotMatch(
      readFileSync(new URL("../" + file, import.meta.url), "utf8"),
      /closure-restore-executor/,
    );
});
