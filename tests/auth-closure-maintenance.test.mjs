import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { closureLedgerSchema } from "../src/auth/closure-restore-ledger.mjs";
import { maintenanceQueryBudget, runClosureMaintenance } from "../src/auth/closure-maintenance.mjs";

const sourceId = "92345678-1234-4234-8234-123456789abc";
const accountId = (n) => `${n.toString(16).padStart(8, "0")}-1234-4234-8234-123456789abc`;
function adapt(sql, count) {
  return {
    prepare(query) {
      const bind = (...args) => {
        const values = Object.fromEntries(args.map((value, i) => [String(i + 1), value]));
        const statement = sql.prepare(query);
        return {
          async first() {
            count.calls++;
            return args.length ? (statement.get(values) ?? null) : (statement.get() ?? null);
          },
          async all() {
            count.calls++;
            return {
              success: true,
              results: args.length ? statement.all(values) : statement.all(),
            };
          },
        };
      };
      return { bind, first: () => bind().first() };
    },
  };
}
async function fixture(fn) {
  const source = new DatabaseSync(":memory:");
  const ledger = new DatabaseSync(":memory:");
  const count = { calls: 0 };
  try {
    source.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY);
      CREATE TABLE public_account_erasure_queue(account_id TEXT PRIMARY KEY);
      CREATE TABLE deployment_identity(singleton INTEGER PRIMARY KEY,id TEXT,restore_ready INTEGER);`);
    for (const ddl of closureLedgerSchema) ledger.exec(ddl);
    source.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(sourceId);
    ledger.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,0)").run(sourceId);
    ledger.exec("INSERT INTO closure_reconcile_cursor(singleton) VALUES(1)");
    const env = {
      DB: adapt(source, count),
      CLOSURE_LEDGER: adapt(ledger, count),
      CLOSURE_SOURCE_ID: sourceId,
      ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
    };
    await fn({ env, source, ledger, count });
  } finally {
    source.close();
    ledger.close();
  }
}

test("maintenance is explicitly enabled and fails closed on an independent freeze", async () => {
  await fixture(async ({ env, ledger, count }) => {
    assert.deepEqual(await runClosureMaintenance({}, "erase"), { status: "disabled" });
    assert.deepEqual(await runClosureMaintenance(env, "both"), { status: "invalid_operation" });
    assert.equal(count.calls, 0);
    ledger.exec("UPDATE closure_lifecycle_control SET frozen=1");
    assert.deepEqual(await runClosureMaintenance(env, "reconcile"), { status: "frozen" });
    assert.equal(count.calls, 1);
  });
});

test("separate reconciliation ticks advance checkpoint within the query budget", async () => {
  await fixture(async ({ env, source, ledger, count }) => {
    const insert = ledger.prepare(
      "INSERT INTO closure_restore_ledger VALUES (?,unixepoch()-60,NULL)",
    );
    for (let n = 1; n <= 11; n++) insert.run(accountId(n));
    source.prepare("INSERT INTO auth_accounts VALUES (?)").run(accountId(1));
    const first = await runClosureMaintenance(env, "reconcile");
    assert.deepEqual(first, {
      status: "completed",
      completed: 9,
      pending: 1,
      unavailable: 0,
      sweepComplete: false,
    });
    assert.ok(count.calls <= maintenanceQueryBudget.reconcile);
    count.calls = 0;
    const second = await runClosureMaintenance(env, "reconcile");
    assert.deepEqual(second, {
      status: "completed",
      completed: 1,
      pending: 0,
      unavailable: 0,
      sweepComplete: true,
    });
    assert.ok(count.calls <= maintenanceQueryBudget.reconcile);
    const checkpoint = ledger.prepare("SELECT cursor,revision FROM closure_reconcile_cursor").get();
    assert.equal(checkpoint.cursor, "");
    assert.equal(checkpoint.revision, 2);
    const query = "SELECT count(*) n FROM closure_restore_ledger WHERE erased_at IS NULL";
    const pending = ledger.prepare(query).get();
    assert.equal(pending.n, 1);
  });
});

test("maintenance query budgets require distinct invocations", () => {
  assert.ok(maintenanceQueryBudget.erase < 50);
  assert.ok(maintenanceQueryBudget.reconcile < 50);
  assert.ok(maintenanceQueryBudget.erase + maintenanceQueryBudget.reconcile > 50);
});

test("source freeze is detected before either maintenance pass", async () => {
  await fixture(async ({ env, source }) => {
    source.exec("UPDATE deployment_identity SET restore_ready=0");
    assert.deepEqual(await runClosureMaintenance(env, "erase"), {
      status: "source_unavailable",
    });
    assert.deepEqual(await runClosureMaintenance(env, "reconcile"), {
      status: "source_unavailable",
    });
  });
});

test("a failed earlier page prevents pruning when a later page completes", async () => {
  await fixture(async ({ env, ledger }) => {
    const insert = ledger.prepare("INSERT INTO closure_restore_ledger VALUES (?,?,?)");
    const now = Math.floor(Date.now() / 1000);
    insert.run(accountId(99), now - 900000, now - 800000);
    ledger.exec("UPDATE closure_reconcile_cursor SET sweep_failed=1");
    const result = await runClosureMaintenance(env, "reconcile");
    assert.equal(result.status, "incomplete");
    assert.equal(result.sweepComplete, true);
    assert.equal(ledger.prepare("SELECT count(*) n FROM closure_restore_ledger").get().n, 1);
    const next = await runClosureMaintenance(env, "reconcile");
    assert.equal(next.status, "completed");
    assert.equal(ledger.prepare("SELECT count(*) n FROM closure_restore_ledger").get().n, 0);
  });
});

test("legacy closure cron cannot reconcile or prune once Workspace schema exists", async () => {
  await fixture(async ({ env, source, ledger }) => {
    const now = Math.floor(Date.now() / 1000);
    ledger
      .prepare("INSERT INTO closure_restore_ledger VALUES (?,?,?)")
      .run(accountId(92), now - 900000, now - 800000);
    for (const ddl of [
      "CREATE TABLE workspace_projects(id TEXT,owner TEXT)",
      "CREATE TABLE future_owner_table(id TEXT,account_id TEXT)",
    ]) {
      source.exec(ddl);
      const receipts = ledger.prepare("SELECT * FROM closure_restore_ledger").all();
      const checkpoint = ledger.prepare("SELECT * FROM closure_reconcile_cursor").all();
      for (const operation of ["erase", "reconcile"])
        assert.deepEqual(await runClosureMaintenance(env, operation), {
          status: "source_unavailable",
        });
      assert.deepEqual(ledger.prepare("SELECT * FROM closure_restore_ledger").all(), receipts);
      assert.deepEqual(ledger.prepare("SELECT * FROM closure_reconcile_cursor").all(), checkpoint);
      source.exec("DROP TABLE " + ddl.split(" ")[2].split("(")[0]);
    }
  });
});
