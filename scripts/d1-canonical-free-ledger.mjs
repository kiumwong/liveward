import { readFreeQuota } from "../src/free-quota-projection.mjs";
import { PHOTO_NEURONS, reservePhotoCheck } from "../src/photo-inspiration.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimFreeDispatch,
  reserveFreeOperation,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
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
  const reserve = (db, request) => reserveFreeOperation(db, request);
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

  const a1 = await session("acct-a");
  const a2 = await session("acct-a");
  const plain = await session("acct-a", { linked: false });
  const expired = await session("acct-a", { expires: time.now - 1 });
  const before = await snapshot();
  for (const denied of [
    req(plain, "acct-a", "plain", "generation"),
    req(expired, "acct-a", "expired", "generation"),
    req(a1, "acct-other", "fence", "generation"),
  ]) {
    assert.equal((await reserve(a, denied)).status, "not_admitted");
  }
  assert.deepEqual(await snapshot(), before);

  for (const result of [
    [],
    [
      { success: false, results: [] },
      { success: true, results: [] },
    ],
    [
      { success: true, results: [] },
      { success: true, results: [null] },
    ],
    [
      { success: true, results: [{}] },
      { success: true, results: [] },
    ],
  ]) {
    const fake = {
      prepare: () => ({ bind: () => ({}) }),
      batch: async () => result,
    };
    assert.equal((await reserve(fake, req(a1, "acct-a", "shape", "generation"))).status, "unknown");
  }
  const g = req(a1, "acct-a", "race-g", "generation");
  const r = req(a2, "acct-a", "race-r", "refine");
  const contenders = await Promise.all([reserve(a, g), reserve(b, r)]);
  assertRace(contenders);
  const winner = contenders[0].status === "reserved" ? g : r;
  const reservation = contenders.find((x) => x.status === "reserved");
  assert.deepEqual((await snapshot())[1], [
    { day: "!neurons:" + time.day, count: 25 },
    { day: time.day, count: 1 },
  ]);
  const replay = await reserve(b, {
    ...winner,
    sessionDigest: a2,
    receipt: "replacement-receipt",
  });
  assert.equal(replay.status, "original");
  assert.deepEqual(replay.row, reservation.row);
  assert.equal(
    (
      await reserve(a, {
        ...winner,
        kind: winner.kind === "generation" ? "refine" : "generation",
      })
    ).status,
    "conflict",
  );
  const ticketA = ticket(winner, "dispatch-race-a");
  const ticketB = ticket({ ...winner, sessionDigest: a2 }, "dispatch-race-b");
  assert.equal(
    (await claimFreeDispatch(a, ticket({ ...winner, sessionDigest: expired }))).status,
    "no_transition",
  );
  let invokes = 0;
  const dispatchMock = async (db, claim) => {
    const result = await claimFreeDispatch(db, claim);
    if (result.status === "claimed") invokes += 1;
    return result.status;
  };
  const claims = await Promise.all([dispatchMock(a, ticketA), dispatchMock(b, ticketB)]);
  assert.equal(claims.filter((x) => x === "claimed").length, 1);
  assert.ok(claims.every((x) => ["claimed", "no_transition", "unknown"].includes(x)));
  const claimed = claims[0] === "claimed" ? ticketA : ticketB;
  const other = claims[0] === "claimed" ? ticketB : ticketA;
  assert.equal(await dispatchMock(a, claimed), "no_transition");
  assert.equal(invokes, 1);
  assert.equal((await settleFreeDispatch(b, other, "finished")).status, "no_transition");
  assert.equal((await settleFreeDispatch(a, claimed, "finished")).status, "settled");
  assert.equal((await settleFreeDispatch(b, claimed, "failed_counted")).status, "no_transition");
  assert.deepEqual((await snapshot())[1], [
    { day: "!neurons:" + time.day, count: 25 },
    { day: time.day, count: 1 },
  ]);

  for (const [kind, cap] of [
    ["generation", 2],
    ["refine", 3],
  ]) {
    const already = winner.kind === kind ? 1 : 0;
    for (let i = already; i < cap; i += 1) {
      const key = kind + "-bucket-" + i;
      assert.equal((await reserve(b, req(a2, "acct-a", key, kind))).status, "reserved");
      await finish(req(a2, "acct-a", key, kind));
    }
    const prior = await snapshot();
    assert.equal(
      (await reserve(a, req(a1, "acct-a", kind + "-denied", kind))).status,
      "not_admitted",
    );
    assert.deepEqual(await snapshot(), prior);
  }

  const lostSession = await session("acct-lost");
  const lost = ticket(req(lostSession, "acct-lost", "lost-claim", "generation"));
  assert.equal((await reserve(a, lost)).status, "reserved");
  const loseReply = {
    prepare: (query) => ({
      bind: (...args) => ({
        all: async () => {
          await a
            .prepare(query)
            .bind(...args)
            .all();
          throw Error("fixture lost acknowledged reply");
        },
      }),
    }),
  };
  assert.equal(await dispatchMock(loseReply, lost), "unknown");
  assert.equal(await dispatchMock(b, lost), "no_transition");
  assert.equal(invokes, 1);
  assert.equal((await settleFreeDispatch(a, lost, "unknown")).status, "settled");
  const pendingOps = (await snapshot())[0].filter((row) => row.account_id === "acct-lost");
  assert.equal(pendingOps.length, 1);
  assert.equal(pendingOps[0].state, "unknown");
  assert.equal(
    (await reserve(b, req(lostSession, "acct-lost", "lost-next", "refine"))).status,
    "not_admitted",
  );

  const rolled = await session("acct-rolled");
  await sql(
    "INSERT INTO account_operations VALUES (?, ?, ?, 'generation', ?, ?, 25, 'free', 'unknown', ?, ?, 'claim-key-private-old')",
    "acct-rolled",
    "operation-key-old",
    "receipt-candidate-old",
    time.old,
    "f".repeat(64),
    time.now - 62 * 86400000,
    time.now - 62 * 86400000,
  ).run();
  const unknown = await snapshot();
  assert.equal(
    (await reserve(b, req(rolled, "acct-rolled", "rolled-denied", "refine"))).status,
    "not_admitted",
  );
  await assert.rejects(
    a.batch([
      sql("INSERT INTO account_operations_cleanup VALUES ('closed_months', ?)", time.now),
      sql("DELETE FROM account_operations WHERE op_key = 'operation-key-old'"),
    ]),
  );
  assert.deepEqual(await snapshot(), unknown);
  await sql("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", rolled).run();
  const prior = {
    ...req(rolled, "acct-rolled", "old", "generation"),
    claimKey: "claim-key-private-old",
  };
  assert.equal((await settleFreeDispatch(a, prior, "failed_counted")).status, "settled");
  const renewed = await session("acct-rolled");
  assert.equal(
    (await reserve(a, req(renewed, "acct-rolled", "rolled-pass", "refine"))).status,
    "reserved",
  );

  const recovery = await session("acct-recovery");
  const done = req(recovery, "acct-recovery", "recovery-done", "generation");
  const aging = ticket(req(recovery, "acct-recovery", "recovery-aging", "generation"));
  const next = req(recovery, "acct-recovery", "recovery-next", "generation");
  assert.equal((await reserve(a, done)).status, "reserved");
  await finish(done);
  // Seed the already-recorded historical reservation and its two shared tallies.
  // Do not edit immutable operation timestamps after insertion.
  await a.batch([
    sql(
      "INSERT INTO account_operations VALUES (?, ?, ?, 'generation', ?, ?, 25, 'free', 'reserved', ?, ?, NULL)",
      aging.accountId,
      aging.opKey,
      aging.receipt,
      time.day,
      aging.fingerprint,
      time.now - 601000,
      time.now - 601000,
    ),
    sql("UPDATE generation_quota SET count=count+1 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=count+25 WHERE day=?", "!neurons:" + time.day),
  ]);
  const priorCounters = (await snapshot())[1];
  assert.equal(
    (await reserve(a, aging)).row.state,
    "reserved",
    "same request does not release itself",
  );
  assert.equal(
    (await reserve(b, done)).row.state,
    "finished",
    "another previously recorded request is read-only",
  );
  assert.deepEqual((await snapshot())[1], priorCounters);
  const beforeFresh = (await snapshot())[0].find((x) => x.op_key === aging.opKey);
  assert.equal(beforeFresh.state, "reserved");
  const nextRefine = req(recovery, "acct-recovery", "recovery-next-refine", "refine");
  const cross = await Promise.all([reserve(a, next), reserve(b, nextRefine)]);
  assertRace(cross);
  const won = cross[0].status === "reserved" ? next : nextRefine;
  assert.equal((await claimFreeDispatch(b, aging)).status, "no_transition");
  assert.equal((await reserve(a, aging)).row.state, "released");
  await finish(won);
  if (won === nextRefine) {
    assert.equal((await reserve(a, next)).status, "reserved");
    await finish(next);
  }
  const afterCounters = (await snapshot())[1];
  assert.deepEqual(
    afterCounters
      .map((row, i) => [row.day, row.count - priorCounters[i].count])
      .filter(([, d]) => d),
    [
      ["!neurons:" + time.day, won === next ? 25 : 50],
      [time.day, won === next ? 1 : 2],
    ],
  );
  assert.equal(
    (await reserve(a, req(recovery, "acct-recovery", "recovery-extra", "generation"))).status,
    "not_admitted",
  );
  console.log(
    "PASS atomic same-day recovery: replay read-only, one concurrently admitted operation, one personal Generate returned, shared counters never refunded",
  );
  const healthyShared = (await snapshot())[1].filter((row) =>
    [time.day, "!neurons:" + time.day].includes(row.day),
  );
  const inconsistentSession = await session("acct-shared-evidence");
  for (const [attempts, compute] of [
    [1, 0],
    [2, 1],
    [0, 1],
  ]) {
    await a.batch([
      sql("UPDATE generation_quota SET count=? WHERE day=?", attempts, time.day),
      sql("UPDATE generation_quota SET count=? WHERE day=?", compute, "!neurons:" + time.day),
    ]);
    const before = await snapshot();
    const candidate = req(
      inconsistentSession,
      "acct-shared-evidence",
      "bad-shared-" + attempts,
      "generation",
    );
    assert.equal((await reserve(b, candidate)).status, "not_admitted");
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(
      await readFreeQuota(b, {
        sessionDigest: inconsistentSession,
        accountId: "acct-shared-evidence",
      }),
      { status: "unknown" },
    );
  }
  await a.batch([
    sql("UPDATE generation_quota SET count=4 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=4 WHERE day=?", "!neurons:" + time.day),
  ]);
  const noHistory = await session("acct-new-after-restore");
  const noHistoryCheck = req(
    noHistory,
    "acct-new-after-restore",
    "different-owner-incomplete",
    "generation",
  );
  const incompleteRestore = await snapshot();
  const nextOnRestored = req(recovery, "acct-recovery", "bad-restored-usage", "refine");
  assert.equal((await reserve(b, nextOnRestored)).status, "not_admitted");
  assert.deepEqual(await snapshot(), incompleteRestore);
  assert.deepEqual(
    await readFreeQuota(b, { sessionDigest: recovery, accountId: "acct-recovery" }),
    { status: "unknown" },
  );
  assert.deepEqual(
    await readFreeQuota(b, { sessionDigest: noHistory, accountId: "acct-new-after-restore" }),
    { status: "unknown" },
  );
  assert.equal((await reserve(b, noHistoryCheck)).status, "not_admitted");
  assert.deepEqual(await snapshot(), incompleteRestore);
  const plan = (
    await sql(`EXPLAIN QUERY PLAN
     WITH clock AS MATERIALIZED (SELECT date('now') AS day)
     SELECT COUNT(*), COALESCE(SUM(o.units),0) FROM clock JOIN account_operations o ON o.day=clock.day`).all()
  ).results;
  assert.match(
    plan.map((x) => x.detail).join("\n"),
    /COVERING INDEX account_operations_shared_day/,
  );
  await a.batch(
    healthyShared.map((row) =>
      sql("UPDATE generation_quota SET count=? WHERE day=?", row.count, row.day),
    ),
  );
  console.log(
    "PASS paired shared evidence: three impossible totals refuse admission without debits",
  );
  const beforeOverCap = (await snapshot())[1];
  await a.batch([
    sql("UPDATE generation_quota SET count=26 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=10001 WHERE day=?", "!neurons:" + time.day),
  ]);
  const overCapRead = await readFreeQuota(b, {
    sessionDigest: recovery,
    accountId: "acct-recovery",
  });
  assert.equal(overCapRead.status, "known");
  assert.equal(overCapRead.sharedAttemptsRemaining, 0);
  assert.equal(overCapRead.sharedComputeExhausted, true);
  assert.equal(overCapRead.generateRemaining, 0);
  await a.batch(
    beforeOverCap.map((row) =>
      sql("UPDATE generation_quota SET count=? WHERE day=?", row.count, row.day),
    ),
  );
  console.log(
    "PASS canonical quota: consistent over-cap shows exhausted; inconsistent evidence stays unknown",
  );
  const clockOwner = await session("acct-clock-boundary");
  const clockReq = req(clockOwner, "acct-clock-boundary", "clock-boundary", "generation");
  const beforeClock = await snapshot();
  const UnchangedDate = globalThis.Date;
  try {
    // Simulate the Worker observing the previous UTC window while the real
    // Workerd database has already moved on. No caller-controlled date.
    globalThis.Date = class EarlierUtcDate extends UnchangedDate {
      constructor(...args) {
        if (args.length) super(...args);
        else super(UnchangedDate.now() - 86400000);
      }
    };
    assert.deepEqual(await reserve(b, clockReq), { status: "not_admitted" });
  } finally {
    globalThis.Date = UnchangedDate;
  }
  assert.deepEqual(await snapshot(), beforeClock);
  const afterClock = await reserve(b, clockReq);
  assert.equal(afterClock.status, "reserved");
  assert.equal(afterClock.row.day, time.day);
  await finish(clockReq);

  const receivedOwner = await session("acct-lost-reservation");
  const uncertain = req(receivedOwner, "acct-lost-reservation", "received-before-loss", "refine");
  const lostBatch = {
    prepare: a.prepare.bind(a),
    async batch(statements) {
      const persisted = await a.batch(statements);
      assert.equal(persisted[1].results.length, 1);
      throw Error("synthetic lost batch acknowledgement");
    },
  };
  const beforeLostBatch = (await snapshot())[1];
  assert.deepEqual(await reserve(lostBatch, uncertain), { status: "unknown" });
  const originalAfterLoss = await reserve(b, uncertain);
  assert.equal(originalAfterLoss.status, "original");
  assert.equal(originalAfterLoss.row.state, "reserved");
  const afterLostBatch = (await snapshot())[1];
  assert.deepEqual(
    afterLostBatch
      .map((row, i) => [row.day, row.count - beforeLostBatch[i].count])
      .filter(([, d]) => d),
    [
      ["!neurons:" + time.day, 25],
      [time.day, 1],
    ],
  );
  console.log(
    "PASS Worker day mismatch: no refusal reason or debit; lost reservation acknowledgement replays receipt with one debit only",
  );
  const l1 = await session("acct-last-one");
  const l2 = await session("acct-last-two");
  await a.batch([
    sql("UPDATE generation_quota SET count=24 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=9975 WHERE day=?", "!neurons:" + time.day),
  ]);
  const slots = await Promise.all([
    reserve(a, req(l1, "acct-last-one", "last-one", "generation")),
    reserve(b, req(l2, "acct-last-two", "last-two", "refine")),
  ]);
  assertRace(slots);
  const durableLast = (await snapshot())[0].filter((row) =>
    ["operation-key-last-one", "operation-key-last-two"].includes(row.op_key),
  );
  assert.equal(durableLast.length, 1);
  const counters = (await snapshot())[1].filter(
    (x) => x.day === time.day || x.day === "!neurons:" + time.day,
  );
  assert.deepEqual(counters, [
    { day: "!neurons:" + time.day, count: 10000 },
    { day: time.day, count: 25 },
  ]);
  // Photo checks (#176) spend the same Neurons without being attempts.
  const photoUser = await session("acct-photo");
  const photoContext = { sessionDigest: photoUser, accountId: "acct-photo" };
  await a.batch([
    sql("UPDATE generation_quota SET count=24 WHERE day=?", time.day),
    sql("UPDATE generation_quota SET count=9900 WHERE day=?", "!neurons:" + time.day),
    sql("INSERT INTO generation_quota VALUES (?,100)", "!photo:" + time.day),
  ]);
  assert.equal((await readFreeQuota(b, photoContext)).sharedComputeExhausted, true);
  const setPhoto = (count) =>
    sql("UPDATE generation_quota SET count=? WHERE day=?", count, "!photo:" + time.day).run();
  await setPhoto(76);
  const withPhotos = req(photoUser, "acct-photo", "after-photos", "generation");
  assert.equal((await reserve(b, withPhotos)).reason, "shared_compute");
  await setPhoto(75);
  assert.equal((await readFreeQuota(b, photoContext)).sharedComputeExhausted, false);
  assert.equal((await reserve(b, withPhotos)).status, "reserved");
  // Both at once with room for only one: 9,965 used, a photo needs 35 and a generation 25.
  assert.equal(PHOTO_NEURONS, 35);
  const wins = { photo: 0, generation: 0 };
  for (let round = 0; round < 8; round++) {
    const name = "acct-photo-race-" + round;
    const racer = await session(name);
    await a.batch([
      sql("UPDATE generation_quota SET count=20 WHERE day=?", time.day),
      sql("UPDATE generation_quota SET count=9965 WHERE day=?", "!neurons:" + time.day),
      sql("DELETE FROM generation_quota WHERE day>='!photo:' AND day<'!photo;'"),
    ]);
    const photo = () =>
      reservePhotoCheck(round % 2 ? a : b, name).catch((error) => {
        // Losing the shared SQLite file lock is the only failure expected here.
        assert.match(String(error?.message), /locked|busy/i);
        return false;
      });
    const generation = () =>
      reserve(round % 2 ? b : a, req(racer, name, "photo-race-" + round, "generation"));
    const [first, second] = await Promise.all(
      round % 4 < 2 ? [photo(), generation()] : [generation(), photo()],
    );
    const [photoWon, made] = round % 4 < 2 ? [first, second] : [second, first];
    assert.equal(Number(photoWon) + Number(made.status === "reserved"), 1);
    wins[photoWon ? "photo" : "generation"]++;
    const held = await sql(
      "SELECT SUM(count) AS n FROM generation_quota WHERE day IN (?,?)",
      "!neurons:" + time.day,
      "!photo:" + time.day,
    ).first("n");
    assert.equal(held, photoWon ? 10000 : 9990);
  }
  console.log("PASS photo check against generation at the ceiling, two runtimes:", wins);
  console.log(
    "PASS: canonical Free ledger fences, retries, quotas, dispatch/settlement, rollover and cleanup (real local Workerd D1)",
  );
} finally {
  await Promise.allSettled([m1.dispose(), m2?.dispose()]);
  rmSync(persist, { recursive: true, force: true });
}

await import("./d1-founder-allowance.mjs");
