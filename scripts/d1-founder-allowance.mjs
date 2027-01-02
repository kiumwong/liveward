import { readFreeQuota } from "../src/free-quota-projection.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimFreeDispatch,
  reserveFreeOperation,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
import { DAILY_TESTING_LIMIT } from "../src/gemini-testing.mjs";
import { Miniflare } from "miniflare";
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
const migration = (name) =>
  readFileSync(
    new URL(
      name === "0010_account_usage.sql"
        ? "../tests/fixtures/canonical-free-account-usage.sql"
        : "../migrations/" + name,
      import.meta.url,
    ),
    "utf8",
  );

const persist = mkdtempSync(join(tmpdir(), "liveward-free-canonical-"));
const start = (name) =>
  new Miniflare({
    resourcePersistencePath: persist,
    unsafeDevRegistryPath: join(persist, name),
    workers: [
      {
        config: {
          name,
          compatibilityDate: "2026-03-24",
          env: { DB: { type: "d1", id: "free-canonical-local" } },
          manifest: {
            mainModule: "m.mjs",
            modules: {
              "m.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
// Independent local runtimes sharing one SQLite file may return a transient
// lock error to the losing reservation. Treat it as unknown, not as a quota
// refusal. Durable accounting still has exactly one winner; never auto-retry.
function assertRace(results) {
  assert.equal(results.filter(({ status }) => status === "reserved").length, 1);
  assert.ok(
    results.every(({ status }) => ["reserved", "not_admitted", "unknown"].includes(status)),
  );
}
const m1 = start("free-a");
let m2;
try {
  const a = await m1.getD1Database("DB");
  for (const file of [
    "0001_initial.sql",
    "0007_google_auth_test.sql",
    "0012_public_google_oauth.sql",
    "0010_account_usage.sql",
  ])
    await a.batch(statements(migration(file)).map((sql) => a.prepare(sql)));
  m2 = start("free-b");
  const b = await m2.getD1Database("DB");
  const sql = (query, ...args) => a.prepare(query).bind(...args);
  const time = await sql(
    "SELECT date('now') AS day, date('now','-2 months') AS old, CAST(unixepoch('subsec')*1000 AS INTEGER) AS now",
  ).first();
  let id = 0;
  const session = async (account, { linked = true, expires = time.now + 120000 } = {}) => {
    const key = "session-digest-" + String(++id).padStart(6, "0");
    const flow = "flow-" + key;
    const seed = [
      sql(
        "INSERT OR IGNORE INTO auth_accounts VALUES (?, 'https://accounts.google.com', ?, 1)",
        account,
        account,
      ),
      sql("INSERT INTO auth_account_sessions VALUES (?, ?, ?, 0)", key, account, expires),
    ];
    if (linked)
      seed.push(
        sql(
          "INSERT INTO public_oauth_flows VALUES (?, ?, ?, 'browser', '', '', ?, ?, 2)",
          flow,
          "intent-" + key,
          "token-" + key,
          time.now,
          time.now + 120000,
        ),
        sql("INSERT INTO public_oauth_session_links VALUES (?, ?)", flow, key),
      );
    await a.batch(seed);
    return key;
  };
  const req = (sessionDigest, accountId, n, kind, units = 25) => ({
    sessionDigest,
    accountId,
    opKey: "operation-key-" + n,
    receipt: "receipt-candidate-" + n,
    kind,
    fingerprint: "f".repeat(64),
    units,
  });
  const snapshot = async () =>
    [
      await sql("SELECT * FROM account_operations ORDER BY account_id, op_key").all(),
      await sql("SELECT * FROM generation_quota ORDER BY day").all(),
    ].map((x) => x.results);
  const ticket = (request, name = request.opKey) => ({
    ...request,
    claimKey: "claim-key-private-" + name,
  });
  const finish = async (request) => {
    const claimed = ticket(request);
    assert.equal((await claimFreeDispatch(a, claimed)).status, "claimed");
    assert.equal((await settleFreeDispatch(a, claimed, "finished")).status, "settled");
  };

  const account = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const first = await session(account);
  const second = await session(account);
  const normal = await session(other);
  for (const [kind, cap] of [
    ["generation", 2],
    ["refine", 3],
  ]) {
    for (let i = 0; i < cap; i++) {
      const r = req(first, account, kind + i, kind);
      assert.equal((await reserveFreeOperation(a, r, account)).status, "reserved");
      await finish(r);
    }
    const extra = req(second, account, kind + "-extra", kind);
    for (const config of [undefined, "", account + " ", other, { account }, true]) {
      const before = await snapshot();
      assert.equal(
        (await reserveFreeOperation(b, extra, config)).reason,
        kind === "generation" ? "personal_generate" : "personal_refine",
      );
      assert.deepEqual(await snapshot(), before);
    }
    assert.equal((await reserveFreeOperation(b, extra, account)).status, "reserved");
    assert.equal((await reserveFreeOperation(a, extra, account)).status, "original");
    assert.equal(
      (await reserveFreeOperation(a, req(first, account, kind + "-active", kind), account)).reason,
      "active",
    );
    await finish(extra);
  }
  const q = await readFreeQuota(b, { sessionDigest: first, accountId: account }, account);
  assert.equal(q.personalUnlimited, true);
  assert.equal(q.generateRemaining, 18);
  assert.equal(q.refineRemaining, 18);
  const ordinary = await readFreeQuota(b, { sessionDigest: normal, accountId: other }, account);
  assert.equal(ordinary.personalUnlimited, undefined);
  assert.equal(ordinary.generateRemaining, 2);
  assert.equal(ordinary.refineRemaining, 3);
  assert.deepEqual(await readFreeQuota(b, { sessionDigest: normal, accountId: account }, account), {
    status: "unknown",
  });
  const before = await snapshot();
  assert.equal(
    (await reserveFreeOperation(b, req(normal, account, "foreign-account", "generation"), account))
      .status,
    "not_admitted",
  );
  await a.batch([sql("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", first)]);
  assert.equal(
    (await reserveFreeOperation(b, req(first, account, "revoked-founder", "generation"), account))
      .status,
    "not_admitted",
  );
  assert.deepEqual(await readFreeQuota(b, { sessionDigest: first, accountId: account }, account), {
    status: "unknown",
  });
  assert.deepEqual(await snapshot(), before);
  await a.batch([
    sql("UPDATE generation_quota SET count=10000 WHERE day=?", "!neurons:" + time.day),
  ]);
  assert.equal(
    (await reserveFreeOperation(b, req(second, account, "compute-full", "refine"), account)).reason,
    "shared_compute",
  );
  await a.batch([
    sql("UPDATE generation_quota SET count=24 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=9975 WHERE day=?", "!neurons:" + time.day),
  ]);
  const race = await Promise.all([
    reserveFreeOperation(a, req(second, account, "founder-final", "generation"), account),
    reserveFreeOperation(b, req(normal, other, "customer-final", "refine"), account),
  ]);
  assertRace(race);
  assert.equal((await snapshot())[1].find((x) => x.day === time.day).count, 25);
  assert.equal((await snapshot())[1].find((x) => x.day === "!neurons:" + time.day).count, 10000);
  // AI Studio testing (1 unit each) has its own cap: the 25 shared attempts don't
  // stop it, and it takes nothing from the shared day.
  const testing = (n) => req(second, account, "testing-" + n, "generation", 1);
  await finish(
    race[0].status === "reserved"
      ? req(second, account, "founder-final", "generation")
      : req(normal, other, "customer-final", "refine"),
  );
  assert.equal(
    (await reserveFreeOperation(b, req(second, account, "shared-full", "refine"), account)).reason,
    "shared_attempts",
  );
  assert.equal((await reserveFreeOperation(b, testing("first"), null)).status, "not_admitted");
  assert.equal(
    (await reserveFreeOperation(b, req(normal, other, "customer-unit", "refine", 1), account))
      .reason,
    "shared_attempts",
  );
  // The shared compute ceiling still holds: the day is exactly full.
  assert.equal(
    (await reserveFreeOperation(b, testing("compute-full"), account)).reason,
    "shared_compute",
  );
  await a.batch([
    sql("UPDATE generation_quota SET count=9999 WHERE day=?", "!neurons:" + time.day),
  ]);
  assert.equal((await reserveFreeOperation(b, testing("first"), account)).status, "reserved");
  await finish(testing("first"));
  await a.batch([
    sql("UPDATE generation_quota SET count=11 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=9000 WHERE day=?", "!neurons:" + time.day),
  ]);
  const left = await readFreeQuota(b, { sessionDigest: second, accountId: account }, account);
  assert.equal(left.sharedAttemptsRemaining, 15, "11 attempts, 1 of them testing");
  await a.batch([
    sql(
      `INSERT INTO account_operations
         (account_id,op_key,receipt,kind,day,fingerprint,units,plan,state,created_at,updated_at)
       WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i+1 FROM n WHERE i<${DAILY_TESTING_LIMIT})
       SELECT ?1,'testing-operation-'||i,'testing-receipt-'||i,'generation',?2,?3,1,'free','finished',?4,?4 FROM n`,
      account,
      time.day,
      "f".repeat(64),
      time.now,
    ),
  ]);
  assert.equal(
    (await reserveFreeOperation(b, testing("last"), account)).reason,
    "testing_attempts",
    "the testing cap",
  );
  assert.equal(
    (await reserveFreeOperation(b, req(normal, other, "customer-next", "refine"), account)).status,
    "reserved",
    "customers keep their shared day",
  );
  console.log(
    "PASS founder-only personal exemption: 3 Generate/4 Refine, fail-closed private binding, revocation, replay, active, shared compute, two-runtime final-slot race and the separate AI Studio testing cap",
  );
} finally {
  await Promise.allSettled([m1.dispose(), m2?.dispose()]);
  rmSync(persist, { recursive: true, force: true });
}
