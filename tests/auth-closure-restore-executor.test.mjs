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
  verifyRestoreSweep,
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
      contradictory: 0,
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
      contradictory: 0,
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

// A restore that lands after closure but before erasure brings back the queue row.
async function restoredQueued(ctx) {
  assert.equal(await closeA(ctx), true);
  ctx.snapshot();
  const [receipt] = await ctx.adapter().readPage();
  freeze(ctx.ledger, 1);
  ctx.restore();
  return receipt;
}

test("restore between closure and erasure: requeue keeps first closure time and a fresh fence", async () => {
  await drill(async (ctx) => {
    const receipt = await restoredQueued(ctx);
    const s = ctx.source;
    // Simulate a restored row whose fence already passed and which was deferred,
    // with a later (re-close) timestamp than the ledger's first closure.
    s.prepare(
      "UPDATE public_account_erasure_queue SET closed_at=?,eligible_at=unixepoch()-5,retry_after=unixepoch()+3600",
    ).run(receipt.closed_at + 30);
    assert.equal(
      (await verifyRestoreCoverage(ctx.args())).ready,
      false,
      "stale fence is not ready",
    );
    const result = await reapplyRestoredClosures(ctx.args());
    assert.equal(result.reclosed, 1);
    const q = s.prepare("SELECT * FROM public_account_erasure_queue").get();
    assert.equal(q.closed_at, receipt.closed_at);
    assert.ok(q.eligible_at >= Math.floor(Date.now() / 1000) + 600);
    assert.equal(q.retry_after, 0);
    // A longer existing fence is never shortened.
    s.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()+5000");
    await reapplyRestoredClosures(ctx.args());
    assert.ok(
      s.prepare("SELECT eligible_at e FROM public_account_erasure_queue").get().e >=
        Math.floor(Date.now() / 1000) + 4990,
    );
    assert.equal((await verifyRestoreCoverage(ctx.args())).ready, true);
  });
});

test("restore with earlier contradictory queue evidence is left untouched and never ready", async () => {
  await drill(async (ctx) => {
    const receipt = await restoredQueued(ctx);
    ctx.source
      .prepare("UPDATE public_account_erasure_queue SET closed_at=?,eligible_at=1")
      .run(receipt.closed_at - 1);
    const result = await reapplyRestoredClosures(ctx.args());
    assert.equal(result.contradictory, 1);
    assert.equal(result.reclosed, 0);
    const q = ctx.source
      .prepare("SELECT closed_at,eligible_at FROM public_account_erasure_queue")
      .get();
    assert.deepEqual({ ...q }, { closed_at: receipt.closed_at - 1, eligible_at: 1 });
    const coverage = await verifyRestoreCoverage(ctx.args());
    assert.equal(coverage.contradictory, 1);
    assert.equal(coverage.ready, false);
  });
});

test("an incomplete batch acknowledgment counts as unavailable, not re-closed", async () => {
  await drill(async (ctx) => {
    ctx.snapshot();
    assert.equal(await closeA(ctx), true);
    freeze(ctx.ledger, 1);
    ctx.restore();
    const args = ctx.args();
    const real = args.source;
    for (const acks of [
      async (statements) => (await real.batch(statements)).slice(1),
      async (statements) => {
        const out = await real.batch(statements);
        out[5] = { success: false };
        return out;
      },
      async () => {
        throw Error("lost acknowledgment");
      },
    ]) {
      const source = { ...real, batch: acks };
      const result = await reapplyRestoredClosures({ ...args, source });
      assert.equal(result.unavailable, 1);
      assert.equal(result.reclosed, 0);
    }
    // A separate verification pass then inspects the actual state.
    assert.equal((await verifyRestoreCoverage(args)).closed, 1);
  });
});

test("coverage negative controls: surviving proof, unscrubbed flow, wrong closure time, open flow past the fence", async () => {
  await drill(async (ctx) => {
    ctx.snapshot();
    assert.equal(await closeA(ctx), true);
    freeze(ctx.ledger, 1);
    ctx.restore();
    await reapplyRestoredClosures(ctx.args());
    const s = ctx.source;
    const ready = async () => (await verifyRestoreCoverage(ctx.args())).ready;
    assert.equal(await ready(), true);
    const start = Math.floor(Date.now() / 1000);
    const proof = s.prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)");
    proof.run(token(1), token(90), "member", "", "", start, start + 300);
    assert.equal(await ready(), false, "surviving proof");
    s.exec("DELETE FROM public_account_reconfirmation");
    s.prepare("UPDATE public_oauth_flows SET verifier='v' WHERE state_digest=?").run(token(11));
    assert.equal(await ready(), false, "unscrubbed linked flow");
    s.prepare("UPDATE public_oauth_flows SET verifier='' WHERE state_digest=?").run(token(11));
    const queued = s
      .prepare("SELECT closed_at,eligible_at FROM public_account_erasure_queue")
      .get();
    s.prepare("UPDATE public_account_erasure_queue SET closed_at=?").run(queued.closed_at + 1);
    assert.equal(await ready(), false, "queue closure time differs from ledger");
    s.prepare("UPDATE public_account_erasure_queue SET closed_at=?").run(queued.closed_at);
    // An open (phase 1) public flow expiring within 60 s of the fence: not ready.
    s.prepare("UPDATE public_oauth_flows SET phase=1 WHERE state_digest=?").run(token(13));
    assert.equal(await ready(), true, "fresh fence outlasts every allowed flow");
    s.exec("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()+600");
    assert.equal(await ready(), false, "fence does not outlast an open flow by 60 s");
    s.prepare("UPDATE public_account_erasure_queue SET eligible_at=?").run(queued.eligible_at);
    s.prepare("UPDATE public_oauth_flows SET phase=2 WHERE state_digest=?").run(token(13));
    assert.equal(await ready(), true);
  });
});

test("full sweep: ready only when every page is ready and the sweep reaches the end", async () => {
  await drill(async (ctx) => {
    freeze(ctx.ledger, 1);
    await reapplyRestoredClosures(ctx.args()); // pins the source marker frozen
    for (let i = 0; i < 7; i++)
      ctx.ledger
        .prepare("INSERT INTO closure_restore_ledger VALUES (?,1,NULL)")
        .run(`4${i}345678-1234-4234-8234-123456789abc`);
    const partial = await verifyRestoreSweep({ ...ctx.args(), maxPages: 1 });
    assert.equal(partial.complete, false);
    assert.equal(partial.ready, false);
    const full = await verifyRestoreSweep(ctx.args());
    assert.equal(full.complete, true);
    assert.equal(full.ready, true);
    assert.equal(full.absent, 7);
    assert.equal(full.pages, 2);
    ctx.source.exec("UPDATE deployment_identity SET restore_ready=1");
    assert.equal((await verifyRestoreSweep(ctx.args())).ready, false, "source unfrozen");
    assert.equal(await verifyRestoreSweep({ ...ctx.args(), maxPages: 6 }), null);
  });
});

test("the Worker never imports the restore executor", () => {
  for (const file of ["src/worker.mjs", "src/auth/public-account-closure-route.mjs"])
    assert.doesNotMatch(
      readFileSync(new URL("../" + file, import.meta.url), "utf8"),
      /closure-restore-executor/,
    );
});
