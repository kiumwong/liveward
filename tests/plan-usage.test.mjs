import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  allowance,
  markDispatched,
  releaseUsage,
  RESERVATION_TTL_MS,
  reserveUsage,
  resets,
  usage,
} from "../src/plan-usage.mjs";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12);
const SESSION = { 1: "session-digest-one-0001", 2: "session-digest-two-0002" };
const migration = (n) => readFileSync(new URL("../migrations/" + n, import.meta.url), "utf8");

function d1({ fail = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const m of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0008_entitlements.sql",
    "0010_account_usage.sql",
  ])
    sqlite.exec(migration(m));
  for (const n of [1, 2]) {
    sqlite.prepare(`INSERT INTO auth_accounts VALUES ('acct-${n}', 'google', 'sub-${n}', 1)`).run();
    sqlite
      .prepare("INSERT INTO auth_account_sessions VALUES (?, ?, ?, 0)")
      .run(SESSION[n], "acct-" + n, NOW + 30 * DAY);
  }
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
const FP = (c = "a") => c.repeat(64);
const TEST_MODE = { STRIPE_MODE: "test" };
let serial = 0;
const key = (label = "op") => `${label}-${String(++serial).padStart(14, "0")}`;
const take = (db, over = {}) =>
  reserveUsage(db, {
    sessionDigest: SESSION[1],
    opKey: key(),
    kind: "generation",
    fingerprint: FP(),
    units: 100,
    now: NOW,
    env: TEST_MODE,
    ...over,
  });
const grant = (sqlite, plan, account = "acct-1", source = "stripe_test") =>
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, updated_at) VALUES (?, ?, 'active', ?, ?, ?)",
    )
    .run(account, plan, source, NOW + 30 * DAY, NOW);
const shared = (sqlite, day = "2026-12-12") =>
  [day, "!neurons:" + day].map(
    (d) => sqlite.prepare("SELECT count FROM generation_quota WHERE day = ?").get(d)?.count ?? 0,
  );
const ops = (sqlite) => sqlite.prepare("SELECT COUNT(*) AS n FROM account_operations").get().n;

test("allowances follow the Dec 13 plan table", () => {
  assert.deepEqual(allowance("free", "generation"), { perDay: 5, perMonth: null });
  assert.deepEqual(allowance("creator", "generation"), { perDay: 10, perMonth: 60 });
  assert.deepEqual(allowance("pro", "generation"), { perDay: 30, perMonth: 300 });
  assert.deepEqual(allowance("free", "rewrite"), { perDay: null, perMonth: 0 });
  assert.deepEqual(allowance("creator", "rewrite"), { perDay: null, perMonth: 300 });
  assert.deepEqual(allowance("pro", "rewrite"), { perDay: null, perMonth: 1000 });
  assert.deepEqual(allowance("enterprise", "generation"), { perDay: 0, perMonth: 0 });
  assert.deepEqual(allowance("pro", "images"), { perDay: 0, perMonth: 0 });
  assert.deepEqual(resets(NOW), { day: Date.UTC(2026, 11, 13), month: Date.UTC(2027, 0, 1) });
});

test("reserve charges both ledgers once; the daily limit stops exactly at the allowance", async () => {
  const { sqlite, db } = d1();
  for (let i = 1; i <= 5; i++) {
    const r = await take(db);
    assert.equal(r.ok, true);
    assert.deepEqual([r.accountId, r.plan, r.replay], ["acct-1", "free", false]);
  }
  assert.deepEqual(await take(db), {
    ok: false,
    code: "plan_limit",
    window: "day",
    resetsAt: Date.UTC(2026, 11, 13),
  });
  assert.deepEqual(shared(sqlite), [5, 500], "a refusal debits neither ledger");
  assert.equal(ops(sqlite), 5);
  assert.equal((await take(db, { sessionDigest: SESSION[2] })).ok, true, "per account");
  assert.equal((await take(db, { now: NOW + DAY })).ok, true, "next UTC day");
});

test("P1 regression: two reservations, then A released twice, leaves B charged", async () => {
  const { db } = d1();
  const a = await take(db, { opKey: "op-a-000000000001" });
  const b = await take(db, { opKey: "op-b-000000000001" });
  const opA = { accountId: "acct-1", opKey: "op-a-000000000001", receipt: a.receipt, now: NOW };
  assert.equal(await releaseUsage(db, opA), "released");
  assert.equal(await releaseUsage(db, opA), "already_released", "replayed refund is a no-op");
  assert.deepEqual(await usage(db, { accountId: "acct-1", kind: "generation", now: NOW }), {
    day: 1,
    month: 1,
  });
  assert.equal(b.ok, true);
});

test("replays: a lost reserve ack returns the original receipt; different input conflicts", async () => {
  const { sqlite, db } = d1();
  const opKey = "op-replay-0000001";
  const first = await take(db, { opKey });
  const again = await take(db, { opKey, receipt: "another-receipt-000001" });
  assert.deepEqual(again, { ...first, replay: true, state: "reserved" });
  assert.deepEqual(shared(sqlite), [1, 100], "a duplicate reserve never charges twice");
  assert.deepEqual(await take(db, { opKey, fingerprint: FP("b") }), {
    ok: false,
    code: "conflict",
  });
  assert.deepEqual(await take(db, { opKey, kind: "rewrite" }), { ok: false, code: "conflict" });
  assert.deepEqual(await take(db, { opKey, units: 101 }), { ok: false, code: "conflict" });
  const other = await take(db, { opKey, sessionDigest: SESSION[2] });
  assert.equal(other.accountId, "acct-2", "keys are per account");
  assert.notEqual(other.receipt, first.receipt);
});

test("release: only a reserved operation, once, on its own day; never after dispatch", async () => {
  const { sqlite, db } = d1();
  const r = await take(db, { opKey: "op-midnight-00001" });
  const op = { accountId: "acct-1", opKey: "op-midnight-00001", receipt: r.receipt };
  // The refund lands after UTC midnight: it still releases the original day.
  assert.equal(await releaseUsage(db, { ...op, now: NOW + DAY }), "released");
  assert.deepEqual(await usage(db, { accountId: "acct-1", kind: "generation", now: NOW }), {
    day: 0,
    month: 0,
  });
  assert.deepEqual(shared(sqlite), [1, 100], "the shared budget is never refunded");
  const d = await take(db, { opKey: "op-dispatched-001" });
  const dop = {
    accountId: "acct-1",
    opKey: "op-dispatched-001",
    receipt: d.receipt,
    now: NOW,
    sessionDigest: SESSION[1],
    env: TEST_MODE,
  };
  assert.deepEqual(await markDispatched(db, dop), { state: "dispatched", changed: true });
  assert.deepEqual(await markDispatched(db, dop), { state: "dispatched", changed: false });
  assert.equal(await releaseUsage(db, dop), "dispatched", "consumed attempts are never refunded");
  assert.equal(await releaseUsage(db, { ...dop, receipt: "wrong-receipt-00000" }), "not_found");
  assert.equal(await releaseUsage(db, { ...dop, accountId: "acct-2" }), "not_found");
  assert.equal(await releaseUsage(d1({ fail: true }).db, dop), "unknown");
  assert.deepEqual(await markDispatched(db, { ...dop, ...op, now: NOW }), {
    state: "released",
    changed: false,
  });
  assert.throws(
    () => sqlite.prepare("UPDATE account_operations SET day = '2026-12-13'").run(),
    /immutable/,
  );
  assert.throws(
    () => sqlite.prepare("UPDATE account_operations SET state = 'reserved'").run(),
    /immutable/,
  );
  assert.throws(() => sqlite.prepare("DELETE FROM account_operations").run(), /kept/);
});

test("the session is checked inside the write: revoked, expired, inactive or unknown", async () => {
  const { sqlite, db } = d1();
  assert.deepEqual(await take(db, { sessionDigest: "no-such-session-0001" }), {
    ok: false,
    code: "sign_in_required",
  });
  sqlite.prepare("UPDATE auth_account_sessions SET revoked = 1 WHERE digest = ?").run(SESSION[1]);
  assert.equal((await take(db)).code, "sign_in_required");
  assert.equal(
    (await take(db, { sessionDigest: SESSION[2], now: NOW + 31 * DAY })).code,
    "sign_in_required",
  );
  sqlite.prepare("UPDATE auth_accounts SET active = 0 WHERE id = 'acct-2'").run();
  assert.equal((await take(db, { sessionDigest: SESSION[2] })).code, "sign_in_required");
  assert.equal(ops(sqlite), 0);
  assert.deepEqual(shared(sqlite), [0, 0]);
});

test("the plan is read inside the write: upgrade, downgrade and test grants", async () => {
  const { sqlite, db } = d1();
  grant(sqlite, "pro");
  const pro = await take(db);
  assert.equal(pro.plan, "pro");
  // Outside Stripe test mode the same stored test grant is Free.
  assert.equal((await take(db, { env: {} })).plan, "free");
  // Downgrade between two requests: the next write uses Free limits at once.
  sqlite.prepare("DELETE FROM account_entitlements").run();
  for (let i = 0; i < 3; i++) assert.equal((await take(db)).plan, "free");
  assert.equal((await take(db)).code, "plan_limit", "5 used today against Free's 5");
  const stored = sqlite
    .prepare("SELECT plan FROM account_operations ORDER BY created_at, rowid")
    .all();
  assert.deepEqual(
    stored.map((r) => r.plan),
    ["pro", "free", "free", "free", "free"],
  );
});

test("monthly limit counts the UTC month; rewrites are separate and Free has none", async () => {
  const { sqlite, db } = d1();
  grant(sqlite, "creator");
  for (let d = 1; d <= 6; d++)
    for (let i = 0; i < 10; i++) {
      if (d === 6 && i === 9) break; // 59 this month
      const now = Date.UTC(2026, 11, d, 12);
      const opKey = key("month");
      const r = await take(db, { now, opKey });
      assert.equal(r.ok, true, `day ${d} #${i}`);
      // Earlier days count only once dispatched (reservations expire).
      const sent = await markDispatched(db, {
        sessionDigest: SESSION[1],
        accountId: "acct-1",
        opKey,
        receipt: r.receipt,
        now,
        env: TEST_MODE,
      });
      assert.equal(sent.changed, true);
      sqlite.prepare("DELETE FROM generation_quota").run(); // isolate from the shared cap
    }
  assert.equal((await take(db)).ok, true, "60th");
  assert.deepEqual(await take(db), {
    ok: false,
    code: "plan_limit",
    window: "month",
    resetsAt: Date.UTC(2027, 0, 1),
  });
  assert.equal((await take(db, { now: Date.UTC(2027, 0, 1, 0, 0, 1) })).ok, true);
  assert.equal((await take(db, { kind: "rewrite" })).ok, true, "rewrites count separately");
  assert.deepEqual(await take(db, { kind: "rewrite", sessionDigest: SESSION[2] }), {
    ok: false,
    code: "plan_limit",
    window: "month",
    resetsAt: Date.UTC(2027, 0, 1),
  });
});

test("a shared-cap refusal debits neither ledger", async () => {
  const { sqlite, db } = d1();
  grant(sqlite, "pro");
  sqlite
    .prepare("INSERT INTO generation_quota VALUES ('2026-12-12', ?), ('!neurons:2026-12-12', 0)")
    .run(DAILY_ATTEMPT_LIMIT);
  assert.deepEqual(await take(db), { ok: false, code: "capacity", day: "2026-12-12" });
  sqlite.prepare("UPDATE generation_quota SET count = ? WHERE day = '2026-12-12'").run(0);
  sqlite
    .prepare("UPDATE generation_quota SET count = ? WHERE day = '!neurons:2026-12-12'")
    .run(DAILY_NEURON_LIMIT - 50);
  assert.equal((await take(db, { units: 100 })).code, "capacity", "neurons too");
  assert.equal(ops(sqlite), 0);
  assert.deepEqual(shared(sqlite), [0, DAILY_NEURON_LIMIT - 50]);
  assert.equal((await take(db, { units: 50 })).ok, true, "exactly fits");
});

test("fails closed: unreadable store and bad input never reserve", async () => {
  assert.deepEqual(await take(d1({ fail: true }).db), { ok: false, code: "unknown" });
  for (const over of [
    { opKey: "short" },
    { opKey: "has space in it 0001" },
    { fingerprint: "x".repeat(64) },
    { kind: "images" },
    { units: 0 },
    { units: DAILY_NEURON_LIMIT + 1 },
    { now: NaN },
    { sessionDigest: "" },
  ])
    assert.deepEqual(
      await take(d1().db, over),
      { ok: false, code: "invalid" },
      JSON.stringify(over),
    );
  assert.equal(
    await usage(d1({ fail: true }).db, { accountId: "acct-1", kind: "rewrite", now: NOW }),
    null,
  );
});

test("dispatch re-checks session, plan, day and age; expired reservations stop counting", async () => {
  const { sqlite, db } = d1();
  const reserve = async (label, over = {}) => {
    const opKey = key(label);
    const r = await take(db, { opKey, ...over });
    assert.equal(r.ok, true, label);
    return {
      accountId: "acct-1",
      opKey,
      receipt: r.receipt,
      now: over.now ?? NOW,
      sessionDigest: SESSION[1],
      env: TEST_MODE,
    };
  };
  // Inside the TTL, same day, same plan, live session: dispatched once.
  const fresh = await reserve("fresh");
  assert.deepEqual(await markDispatched(db, { ...fresh, now: NOW + RESERVATION_TTL_MS - 1 }), {
    state: "dispatched",
    changed: true,
  });
  // Stockpiled past the TTL: never dispatched, and released at once.
  const old = await reserve("old");
  assert.deepEqual(await markDispatched(db, { ...old, now: NOW + RESERVATION_TTL_MS }), {
    state: "released",
    changed: false,
    reason: "expired",
  });
  // Reserved just before UTC midnight, dispatched just after: expired.
  const late = Date.UTC(2026, 11, 12, 23, 59);
  const eve = await reserve("eve", { now: late });
  assert.deepEqual(await markDispatched(db, { ...eve, now: late + 2 * 60000 }), {
    state: "released",
    changed: false,
    reason: "expired",
  });
  // A dispatch time before the reservation is refused too.
  const early = await reserve("early");
  assert.equal((await markDispatched(db, { ...early, now: NOW - 1 })).changed, false);
  await releaseUsage(db, early);
  // Plan changed between reserve and dispatch (upgrade or downgrade).
  const before = await reserve("plan");
  grant(sqlite, "pro");
  assert.deepEqual(await markDispatched(db, before), {
    state: "released",
    changed: false,
    reason: "plan_changed",
  });
  sqlite.exec("DELETE FROM account_entitlements");
  // A revoked session or deactivated account can't dispatch; another
  // account's session can't dispatch this account's operation.
  const revoked = await reserve("revoked");
  assert.deepEqual(await markDispatched(db, { ...revoked, sessionDigest: SESSION[2] }), {
    state: "reserved",
    changed: false,
    reason: "sign_in_required",
  });
  sqlite.prepare("UPDATE auth_account_sessions SET revoked = 1 WHERE digest = ?").run(SESSION[1]);
  assert.deepEqual(await markDispatched(db, revoked), {
    state: "reserved",
    changed: false,
    reason: "sign_in_required",
  });
  sqlite.prepare("UPDATE auth_account_sessions SET revoked = 0 WHERE digest = ?").run(SESSION[1]);
  sqlite.exec("UPDATE auth_accounts SET active = 0 WHERE id = 'acct-1'");
  assert.equal((await markDispatched(db, revoked)).reason, "sign_in_required");
  sqlite.exec("UPDATE auth_accounts SET active = 1 WHERE id = 'acct-1'");
  // Unknown store: null, never dispatch.
  assert.equal(await markDispatched(d1({ fail: true }).db, revoked), null);
  // The abandoned "revoked" reservation counts until its TTL, then not.
  const counted = (now) => usage(db, { accountId: "acct-1", kind: "generation", now });
  assert.deepEqual(await counted(NOW), { day: 2, month: 2 }, "fresh dispatched + revoked reserved");
  assert.deepEqual(await counted(NOW + RESERVATION_TTL_MS), { day: 1, month: 1 });
  // Free allows 5 a day: with expired reservations out of the count, the
  // account can reserve again later the same day.
  for (let i = 0; i < 4; i++) await reserve("fill" + i, { now: NOW + RESERVATION_TTL_MS });
  assert.equal((await take(db, { now: NOW + RESERVATION_TTL_MS })).code, "plan_limit");
  assert.equal((await take(db, { now: NOW + 2 * RESERVATION_TTL_MS + 1 })).ok, true);
});

test("only the operator runbook writes cleanup grants: the Worker never names the table", async () => {
  const { readdirSync } = await import("node:fs");
  const dir = new URL("../src/", import.meta.url);
  const offenders = readdirSync(dir, { recursive: true })
    .filter((f) => /\.(m?js)$/.test(f))
    .filter((f) => readFileSync(new URL(f, dir), "utf8").includes("account_operations_cleanup"));
  assert.deepEqual(offenders, []);
  assert.match(migration("0010_account_usage.sql"), /CREATE TABLE account_operations_cleanup/);
});
