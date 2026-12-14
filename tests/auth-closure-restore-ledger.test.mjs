import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  closureLedgerSchema,
  createClosureRestoreLedger,
} from "../src/auth/closure-restore-ledger.mjs";

const id = "12345678-1234-4234-8234-123456789abc";
const other = "22345678-1234-4234-8234-123456789abc";
const expectedSourceId = "92345678-1234-4234-8234-123456789abc";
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
    source.exec(`CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT,active INTEGER);
      CREATE TABLE public_account_erasure_queue(account_id TEXT PRIMARY KEY,closed_at INTEGER,eligible_at INTEGER);
      CREATE TABLE deployment_identity(singleton INTEGER PRIMARY KEY,id TEXT,restore_ready INTEGER);`);
    source.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(expectedSourceId);
    for (const sql of closureLedgerSchema) ledger.exec(sql);
    ledger.prepare("INSERT INTO closure_lifecycle_control VALUES (1,?,0)").run(expectedSourceId);
    const insert = source.prepare(
      "INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?)",
    );
    insert.run(id, 0);
    insert.run(other, 1);
    source
      .prepare("INSERT INTO public_account_erasure_queue VALUES (?,unixepoch(),unixepoch()+660)")
      .run(id);
    const adapter = createClosureRestoreLedger({
      source: adapt(source),
      ledger: adapt(ledger),
      expectedSourceId,
    });
    await fn({ source, ledger, adapter });
  } finally {
    source.close();
    ledger.close();
  }
}

test("ledger refuses same binding and unconfirmed or non-UUID closure", async () => {
  const binding = {};
  assert.throws(() => createClosureRestoreLedger({ source: binding, ledger: binding }));
  await fixture(async ({ adapter }) => {
    assert.equal(await adapter.recordClosed(other), false);
    assert.equal(await adapter.recordClosed("not-an-id"), false);
    assert.deepEqual(await adapter.readPage(), []);
  });
});

test("verified receipt is idempotent and survives source replacement", async () => {
  await fixture(async ({ source, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    assert.equal(await adapter.recordClosed(id), true);
    const rows = await adapter.readPage();
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["account_id", "closed_at", "erased_at"]);
    source.exec("DELETE FROM public_account_erasure_queue; UPDATE auth_accounts SET active=1");
    assert.equal(await adapter.recordClosed(id), false);
    assert.equal(await adapter.recordErased(id), false);
    assert.deepEqual(await adapter.readPage(), rows);
  });
});

test("unfinished receipts are retained; completed receipts age out", async () => {
  await fixture(async ({ source, ledger, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    ledger.exec("UPDATE closure_restore_ledger SET closed_at=unixepoch()-900000");
    assert.equal(await adapter.prune(), true);
    assert.equal((await adapter.readPage()).length, 1);
    assert.equal(await adapter.recordErased(id), false);
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    assert.equal(await adapter.recordErased(id), true);
    assert.equal(await adapter.prune(), true);
    assert.equal((await adapter.readPage()).length, 1);
    ledger.exec("UPDATE closure_restore_ledger SET erased_at=unixepoch()-700000");
    assert.equal(await adapter.prune(), true);
    assert.deepEqual(await adapter.readPage(), []);
  });
});

test("restored account re-closure preserves first receipt and resets completion", async () => {
  await fixture(async ({ source, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    const [original] = await adapter.readPage();
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    assert.ok((await adapter.readPage())[0].erased_at >= original.closed_at);

    const restore = "INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',0)";
    source.prepare(restore).run(id);
    const update = "UPDATE public_account_erasure_queue SET closed_at=?,eligible_at=?";
    const later = original.closed_at + 60;
    source.prepare(update).run(later, later + 660);
    assert.equal(await adapter.recordClosed(id), true);
    const [reclosed] = await adapter.readPage();
    assert.equal(reclosed.closed_at, original.closed_at);
    assert.equal(reclosed.erased_at, null);
    assert.equal(await adapter.prune(), true);

    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    assert.ok((await adapter.readPage())[0].erased_at >= original.closed_at);
  });
});

test("earlier contradictory closure evidence cannot reset a completed receipt", async () => {
  await fixture(async ({ source, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    const [original] = await adapter.readPage();
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    const [completed] = await adapter.readPage();
    const restore = "INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',0)";
    source.prepare(restore).run(id);
    const update = "UPDATE public_account_erasure_queue SET closed_at=?";
    source.prepare(update).run(original.closed_at - 1);
    assert.equal(await adapter.recordClosed(id), false);
    assert.deepEqual(await adapter.readPage(), [completed]);
  });
});

test("frozen source cannot record closure or erasure", async () => {
  await fixture(async ({ source, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    const original = await adapter.readPage();
    source.exec("UPDATE deployment_identity SET restore_ready=0");
    assert.equal(await adapter.recordClosed(id), false);
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), false);
    assert.deepEqual(await adapter.readPage(), original);
  });
});

test("ledger freeze blocks receipts and pruning even when restored source is ready", async () => {
  await fixture(async ({ source, ledger, adapter }) => {
    assert.equal(await adapter.recordClosed(id), true);
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    ledger.exec(
      "UPDATE closure_restore_ledger SET closed_at=unixepoch()-900000,erased_at=unixepoch()-800000",
    );
    ledger.exec("UPDATE closure_lifecycle_control SET frozen=1");
    assert.equal(await adapter.isEnabled(), false);
    assert.equal(await adapter.recordErased(id), false);
    assert.equal(await adapter.prune(), false);
    assert.equal((await adapter.readPage()).length, 1);
  });
});

test("restored equal-timestamp receipt survives pruning until re-erasure", async () => {
  await fixture(async ({ source, ledger, adapter }) => {
    const oldClosure = "UPDATE public_account_erasure_queue SET closed_at=unixepoch()-900000";
    source.exec(oldClosure);
    assert.equal(await adapter.recordClosed(id), true);
    const [original] = await adapter.readPage();
    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    ledger.exec("UPDATE closure_restore_ledger SET erased_at=unixepoch()-800000");

    const restore = "INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',0)";
    source.prepare(restore).run(id);
    assert.equal(await adapter.recordClosed(id), true);
    assert.equal(await adapter.prune(), true);
    const [reclosed] = await adapter.readPage();
    assert.equal(reclosed.closed_at, original.closed_at);
    assert.equal(reclosed.erased_at, null);

    source.prepare("DELETE FROM auth_accounts WHERE id=?").run(id);
    assert.equal(await adapter.recordErased(id), true);
    assert.ok((await adapter.readPage())[0].erased_at >= original.closed_at);
  });
});
