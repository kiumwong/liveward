// Real local D1 (workerd via Miniflare) for the #128 per-account ledger:
// migrations 0001, 0007, 0008 and 0010 applied as D1 statements, then the
// reserve, replay, capacity refusal and write-once dispatch paths, dispatch
// expiry, and a restart with persisted state. No credentials, network or
// inference.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  RESERVATION_TTL_MS,
  markDispatched,
  releaseUsage,
  reserveUsage,
  usage,
} from "../src/plan-usage.mjs";
import { DAILY_ATTEMPT_LIMIT } from "../src/generation.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-plan-usage-d1-"));
const start = () =>
  new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "d1-plan-usage",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "plan-usage-local" } },
          manifest: {
            mainModule: "m.mjs",
            modules: {
              "m.mjs": { type: "esm", contents: "export default{fetch(){return new Response()}}" },
            },
          },
        },
      },
    ],
    cf: false,
  });
function statements(sql) {
  const out = [];
  let current = "";
  let inTrigger = false;
  for (const raw of sql.split("\n")) {
    const line = raw.replace(/--.*$/, "");
    if (!line.trim()) continue;
    current += line + "\n";
    if (/^\s*CREATE TRIGGER/i.test(line)) inTrigger = true;
    if (inTrigger ? /^\s*END;\s*$/i.test(line) : /;\s*$/.test(line)) {
      out.push(current.trim());
      current = "";
      inTrigger = false;
    }
  }
  assert.equal(current.trim(), "", "migration ends with a complete statement");
  return out;
}
const migration = (name) => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");
const NOW = Date.UTC(2030, 0, 15, 12);
const DAY = "2030-01-15";
const SESSION = "session-digest-d1-0001";
const ENV = { STRIPE_MODE: "test" };
const FP = "f".repeat(64);
const op = (opKey, receipt, now = NOW) => ({
  sessionDigest: SESSION,
  accountId: "acct-1",
  opKey,
  receipt,
  now,
  env: ENV,
});
const reserve = (db, opKey, over = {}) =>
  reserveUsage(db, {
    sessionDigest: SESSION,
    opKey,
    kind: "generation",
    fingerprint: FP,
    units: 100,
    now: NOW,
    env: ENV,
    ...over,
  });

let mf = start();
try {
  let db = await mf.getD1Database("DB");
  for (const file of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0008_entitlements.sql",
    "0010_account_usage.sql",
  ])
    await db.batch(statements(migration(file)).map((s) => db.prepare(s)));
  await db.batch([
    db.prepare("INSERT INTO auth_accounts VALUES ('acct-1', 'google', 'sub-1', 1)"),
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?1, 'acct-1', ?2, 0)")
      .bind(SESSION, NOW + 86400000),
    db
      .prepare(
        "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?1, ?2)",
      )
      .bind(NOW + 86400000, NOW),
  ]);
  const shared = async () => [
    (await db.prepare("SELECT count FROM generation_quota WHERE day = ?1").bind(DAY).first())
      ?.count ?? 0,
    (
      await db
        .prepare("SELECT count FROM generation_quota WHERE day = ?1")
        .bind("!neurons:" + DAY)
        .first()
    )?.count ?? 0,
  ];

  // 1. First reserve: one row, both shared ledgers charged by the trigger.
  const first = await reserve(db, "d1-first-000000001");
  assert.deepEqual(
    [first.ok, first.accountId, first.plan, first.replay],
    [true, "acct-1", "pro", false],
  );
  assert.deepEqual(await shared(), [1, 100]);

  // 2. Replay of the same key (lost ack): original receipt, no new charge.
  const replay = await reserve(db, "d1-first-000000001", { receipt: "another-receipt-0000001" });
  assert.deepEqual(replay, { ...first, replay: true, state: "reserved" });
  assert.deepEqual(await shared(), [1, 100]);
  assert.deepEqual(await reserve(db, "d1-first-000000001", { fingerprint: "e".repeat(64) }), {
    ok: false,
    code: "conflict",
  });

  // 3. Write-once dispatch, re-checked inside the write.
  assert.deepEqual(await markDispatched(db, op("d1-first-000000001", first.receipt)), {
    state: "dispatched",
    changed: true,
  });
  assert.deepEqual(await markDispatched(db, op("d1-first-000000001", first.receipt)), {
    state: "dispatched",
    changed: false,
  });
  assert.equal(await releaseUsage(db, op("d1-first-000000001", first.receipt)), "dispatched");
  // A stale reservation never dispatches, and is released.
  const stale = await reserve(db, "d1-stale-000000001");
  assert.deepEqual(
    await markDispatched(db, op("d1-stale-000000001", stale.receipt, NOW + RESERVATION_TTL_MS)),
    { state: "released", changed: false, reason: "expired" },
  );
  await assert.rejects(
    db.prepare("UPDATE account_operations SET state = 'reserved'").run(),
    /immutable/,
  );
  await assert.rejects(db.prepare("DELETE FROM account_operations").run(), /kept/);

  // 4. Refusal at the shared daily capacity: nothing written to either ledger.
  await db
    .prepare("UPDATE generation_quota SET count = ?1 WHERE day = ?2")
    .bind(DAILY_ATTEMPT_LIMIT, DAY)
    .run();
  const before = (await db.prepare("SELECT COUNT(*) AS n FROM account_operations").first()).n;
  assert.deepEqual(await reserve(db, "d1-full-0000000001"), {
    ok: false,
    code: "capacity",
    day: DAY,
  });
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS n FROM account_operations").first()).n,
    before,
  );
  assert.deepEqual(await shared(), [DAILY_ATTEMPT_LIMIT, 200]);

  // 5. Restart: persisted rows and counts survive; the dispatched op stays final.
  await mf.dispose();
  mf = start();
  db = await mf.getD1Database("DB");
  assert.deepEqual(await usage(db, { accountId: "acct-1", kind: "generation", now: NOW }), {
    day: 1,
    month: 1,
  });
  assert.deepEqual(await markDispatched(db, op("d1-first-000000001", first.receipt)), {
    state: "dispatched",
    changed: false,
  });
  console.log(
    "PASS: local D1 plan ledger — reserve, replay and conflict, write-once dispatch, expiry release, capacity refusal, immutability, restart",
  );
} finally {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
