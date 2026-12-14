import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { closureLedgerSchema } from "../src/auth/closure-restore-ledger.mjs";
import { reconcilePendingReceipts } from "../src/auth/closure-restore-reconcile.mjs";

const id = (n) => `${n}2345678-1234-4234-8234-123456789abc`;
const expectedSourceId = id(9);
function adapt(sql) {
  return {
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
}

async function fixture(fn) {
  const source = new DatabaseSync(":memory:");
  const ledger = new DatabaseSync(":memory:");
  try {
    source.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY);
      CREATE TABLE public_account_erasure_queue(account_id TEXT PRIMARY KEY);
      CREATE TABLE deployment_identity(singleton INTEGER PRIMARY KEY,id TEXT,restore_ready INTEGER)`);
    source.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(expectedSourceId);
    for (const ddl of closureLedgerSchema) ledger.exec(ddl);
    ledger.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,0)").run(expectedSourceId);
    const insertSql = "INSERT INTO closure_restore_ledger VALUES (?,unixepoch()-60,NULL)";
    const insert = ledger.prepare(insertSql);
    for (let n = 1; n <= 3; n++) insert.run(id(n));
    source.prepare("INSERT INTO auth_accounts VALUES (?)").run(id(1));
    await fn({
      source: adapt(source),
      ledger: adapt(ledger),
      ledgerSql: ledger,
      sourceSql: source,
    });
  } finally {
    source.close();
    ledger.close();
  }
}

test("pending receipts paginate without starving later absent accounts", async () => {
  await fixture(async ({ source, ledger, ledgerSql }) => {
    const first = await reconcilePendingReceipts({ source, ledger, expectedSourceId, limit: 1 });
    assert.deepEqual(first, { completed: 0, pending: 1, unavailable: 0, next: id(1) });
    const second = await reconcilePendingReceipts({
      source,
      ledger,
      expectedSourceId,
      after: first.next,
    });
    assert.deepEqual(second, { completed: 2, pending: 0, unavailable: 0, next: null });
    const query = "SELECT account_id FROM closure_restore_ledger WHERE erased_at IS NULL";
    const row = ledgerSql.prepare(query).get();
    assert.equal(row.account_id, id(1));
  });
});

test("unknown source result never marks a receipt erased", async () => {
  await fixture(async ({ ledger, ledgerSql }) => {
    const source = {
      prepare() {
        throw Error("unavailable");
      },
    };
    const result = await reconcilePendingReceipts({ source, ledger, expectedSourceId });
    assert.deepEqual(result, { completed: 0, pending: 0, unavailable: 3, next: null });
    const query = "SELECT count(*) AS n FROM closure_restore_ledger WHERE erased_at IS NULL";
    const row = ledgerSql.prepare(query).get();
    assert.equal(row.n, 3);
  });
});

test("unsafe reconciliation limits or identical bindings are rejected", async () => {
  await fixture(async ({ source, ledger }) => {
    assert.equal(
      await reconcilePendingReceipts({ source, ledger, expectedSourceId, limit: 11 }),
      null,
    );
    const invalid = await reconcilePendingReceipts({
      source,
      ledger,
      expectedSourceId,
      after: "invalid",
    });
    assert.equal(invalid, null);
    assert.equal(
      await reconcilePendingReceipts({ source, ledger: source, expectedSourceId }),
      null,
    );
  });
});

test("wrong source marker or restore freeze prevents completion", async () => {
  await fixture(async ({ source, ledger, sourceSql, ledgerSql }) => {
    const wrong = await reconcilePendingReceipts({ source, ledger, expectedSourceId: id(8) });
    assert.equal(wrong, null);
    sourceSql.exec("UPDATE deployment_identity SET restore_ready=0");
    const frozen = await reconcilePendingReceipts({ source, ledger, expectedSourceId });
    assert.deepEqual(frozen, { completed: 0, pending: 0, unavailable: 3, next: null });
    const query = "SELECT count(*) AS n FROM closure_restore_ledger WHERE erased_at IS NULL";
    assert.equal(ledgerSql.prepare(query).get().n, 3);
  });
});

test("independent ledger freeze survives a ready source", async () => {
  await fixture(async ({ source, ledger, ledgerSql }) => {
    ledgerSql.exec("UPDATE closure_lifecycle_control SET frozen=1");
    assert.equal(await reconcilePendingReceipts({ source, ledger, expectedSourceId }), null);
    const query = "SELECT count(*) AS n FROM closure_restore_ledger WHERE erased_at IS NULL";
    assert.equal(ledgerSql.prepare(query).get().n, 3);
  });
});
