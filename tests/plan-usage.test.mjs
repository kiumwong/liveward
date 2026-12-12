import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { allowance, releaseUsage, reserveUsage, resets, usage } from "../src/plan-usage.mjs";

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12);
const migration = (n) => readFileSync(new URL("../migrations/" + n, import.meta.url), "utf8");

function d1({ fail = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const m of ["0007_google_auth_test.sql", "0008_entitlements.sql", "0010_account_usage.sql"])
    sqlite.exec(migration(m));
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-1', 'google', 'sub-1', 1)").run();
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-2', 'google', 'sub-2', 1)").run();
  const statement = (sql, params = []) => ({
    bind: (...p) => statement(sql, p),
    all: async () => {
      if (fail) throw Error("down");
      return { success: true, results: sqlite.prepare(sql).all(...params) };
    },
    first: async () => {
      if (fail) throw Error("down");
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    run: async () => {
      if (fail) throw Error("down");
      return { success: true, meta: { changes: sqlite.prepare(sql).run(...params).changes } };
    },
  });
  return { sqlite, db: { prepare: (sql) => statement(sql) } };
}
const take = (db, plan, kind, now = NOW, accountId = "acct-1") =>
  reserveUsage(db, { accountId, plan, kind, now });

test("allowances follow the approved plan table", () => {
  assert.deepEqual(allowance("free", "generation"), { perDay: 5, perMonth: null });
  assert.deepEqual(allowance("creator", "generation"), { perDay: 25, perMonth: 150 });
  assert.deepEqual(allowance("pro", "generation"), { perDay: 60, perMonth: 500 });
  assert.deepEqual(allowance("free", "rewrite"), { perDay: null, perMonth: 0 });
  assert.deepEqual(allowance("creator", "rewrite"), { perDay: null, perMonth: 500 });
  assert.deepEqual(allowance("pro", "rewrite"), { perDay: null, perMonth: 1500 });
  assert.deepEqual(allowance("enterprise", "generation"), { perDay: 0, perMonth: 0 });
  assert.deepEqual(allowance("pro", "images"), { perDay: 0, perMonth: 0 });
  assert.deepEqual(resets(NOW), { day: Date.UTC(2026, 11, 13), month: Date.UTC(2027, 0, 1) });
});

test("the daily limit stops at exactly the allowance and resets next UTC day", async () => {
  const { db } = d1();
  for (let i = 1; i <= 5; i++)
    assert.deepEqual(await take(db, "free", "generation"), { ok: true, day: i, month: i });
  assert.deepEqual(await take(db, "free", "generation"), {
    ok: false,
    code: "plan_limit",
    window: "day",
    resetsAt: Date.UTC(2026, 11, 13),
  });
  assert.deepEqual(
    await take(db, "free", "generation", NOW, "acct-2"),
    { ok: true, day: 1, month: 1 },
    "per account",
  );
  assert.equal((await take(db, "free", "generation", NOW + DAY)).ok, true);
});

test("the monthly limit counts every day of the UTC month only", async () => {
  const { sqlite, db } = d1();
  const put = sqlite.prepare("INSERT INTO account_usage VALUES ('acct-1', 'generation', ?, ?)");
  put.run("2026-11-30", 25); // last month: ignored
  for (let d = 1; d <= 11; d++)
    put.run("2026-12-" + String(d).padStart(2, "0"), d === 11 ? 39 : 11); // 149
  assert.deepEqual(await take(db, "creator", "generation"), { ok: true, day: 1, month: 150 });
  assert.deepEqual(await take(db, "creator", "generation"), {
    ok: false,
    code: "plan_limit",
    window: "month",
    resetsAt: Date.UTC(2027, 0, 1),
  });
  assert.equal((await take(db, "pro", "generation")).ok, true, "Pro allows 500 a month");
  assert.equal((await take(db, "creator", "generation", Date.UTC(2027, 0, 1, 0, 0, 1))).ok, true);
});

test("rewrites: Free has none; paid plans count per month; kinds are separate", async () => {
  const { db } = d1();
  assert.deepEqual(await take(db, "free", "rewrite"), {
    ok: false,
    code: "plan_limit",
    window: "month",
    resetsAt: Date.UTC(2027, 0, 1),
  });
  assert.deepEqual(await take(db, "creator", "rewrite"), { ok: true, day: 1, month: 1 });
  assert.deepEqual(await usage(db, { accountId: "acct-1", kind: "generation", now: NOW }), {
    day: 0,
    month: 0,
  });
});

test("a failed try gives its unit back, never below zero", async () => {
  const { db } = d1();
  await take(db, "free", "generation");
  assert.equal(await releaseUsage(db, { accountId: "acct-1", kind: "generation", now: NOW }), true);
  assert.equal(
    await releaseUsage(db, { accountId: "acct-1", kind: "generation", now: NOW }),
    false,
  );
  assert.deepEqual(await usage(db, { accountId: "acct-1", kind: "generation", now: NOW }), {
    day: 0,
    month: 0,
  });
});

test("fails closed: unreadable store, unknown account, bad input", async () => {
  assert.deepEqual(await take(d1({ fail: true }).db, "pro", "generation"), {
    ok: false,
    code: "usage_unavailable",
  });
  assert.deepEqual(await take(d1().db, "pro", "generation", NOW, "nobody"), {
    ok: false,
    code: "usage_unavailable",
  });
  assert.deepEqual(await take(d1().db, "pro", "generation", NaN), {
    ok: false,
    code: "usage_unavailable",
  });
  assert.equal(
    await usage(d1({ fail: true }).db, { accountId: "acct-1", kind: "rewrite", now: NOW }),
    null,
  );
});
