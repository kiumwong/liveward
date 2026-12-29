// Two independent workerd runtimes on one persisted local D1 (#76/#97).
// Synthetic admissions and the unmodified pilot reservation race for the
// last shared slots; an "unknown" result is reconciled with the same
// operation key via a read-only observation. No unknown path resubmits.
// No credentials, network or provider calls.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";
import { reserveGeneration } from "../src/worker.mjs";
import { reserveAdmission, schema } from "../tests/fixtures/admission-quota-d1.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-admission-d1-"));
const start = (label) =>
  new Miniflare({
    resourcePersistencePath: join(persist, "data"),
    unsafeDevRegistryPath: join(persist, "registry-" + label),
    workers: [
      {
        config: {
          name: "admission-d1",
          compatibilityDate: "2026-03-24",
          env: { DB: { type: "d1", id: "admission-local" } },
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
const limits = { attempts: DAILY_ATTEMPT_LIMIT, neurons: DAILY_NEURON_LIMIT };
// The pilot path throws on a local SQLITE_BUSY; nothing commits, so it lost.
const pilot = async (db, day) => {
  try {
    return (await reserveGeneration(db, day, 25)) ? "pilot" : null;
  } catch (e) {
    if (/SQLITE_BUSY/.test(e.message)) return "busy";
    throw e;
  }
};
const a = start("a");
let b;
try {
  const A = await a.getD1Database("DB");
  const migration = readFileSync(
    new URL("../migrations/0001_initial.sql", import.meta.url),
    "utf8",
  );
  await A.batch(
    migration
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => A.prepare(s)),
  );
  await A.batch(schema.map((s) => A.prepare(s)));
  // Serialized startup: concurrent workerd boots on one file can hit SQLITE_BUSY.
  b = start("b");
  const B = await b.getD1Database("DB");
  const read = async (k) =>
    (await A.prepare("SELECT count FROM generation_quota WHERE day=?").bind(k).first("count")) ??
    null;
  const lookup = (db, request) =>
    db
      .prepare(
        `SELECT r.fingerprint, r.units FROM fixture_invite_reservation r
      JOIN fixture_admission a ON a.id=r.admission
      WHERE r.admission=? AND a.principal=? AND r.op_key=?`,
      )
      .bind(request.admission, request.principal, request.key)
      .first();
  const counters = async (day) => [await read(day), await read("!neurons:" + day)];
  for (const afterCommit of [false, true]) {
    const day = afterCommit ? "2026-12-09" : "2026-12-08";
    const now = Date.parse(day + "T12:00:00Z");
    const input = {
      admission: "fault-" + day,
      principal: "owner",
      key: "fault-injection",
      fingerprint: "fixture-only",
      now,
      units: 25,
    };
    await A.prepare("INSERT INTO fixture_admission VALUES (?,?,?,0,1)")
      .bind(input.admission, input.principal, now + 60000)
      .run();
    const fault = {
      prepare: (...args) => A.prepare(...args),
      async batch(statements) {
        if (afterCommit) await A.batch(statements);
        throw Error("synthetic unknown response");
      },
    };
    assert.equal(await reserveAdmission(fault, input, limits), "unknown");
    const beforeRead = await counters(day);
    const seen = await lookup(B, input);
    if (afterCommit) {
      assert.equal(seen?.fingerprint, input.fingerprint);
      assert.equal(seen?.units, 25);
      assert.deepEqual(beforeRead, [1, 25]);
    } else {
      assert.equal(seen, null, "no local record is not authorization to retry or dispatch");
      assert.deepEqual(beforeRead, [null, null]);
    }
    assert.deepEqual(await counters(day), beforeRead, "reconciliation never creates a charge");
  }

  let unknowns = 0;
  for (let round = 0; round < 10; round++) {
    const day = `2026-12-${String(10 + round).padStart(2, "0")}`;
    const now = Date.parse(day + "T12:00:00Z");
    await A.batch([
      A.prepare("INSERT INTO generation_quota VALUES (?,?)").bind(day, DAILY_ATTEMPT_LIMIT - 2),
      A.prepare("INSERT INTO generation_quota VALUES (?,?)").bind("!neurons:" + day, 100),
    ]);
    const ids = [0, 1, 2, 3].map((i) => `r${round}-${i}`);
    for (const id of ids)
      await A.prepare("INSERT INTO fixture_admission VALUES (?,?,?,0,1)")
        .bind(id, "owner", now + 60000)
        .run();
    const req = (id) => ({
      admission: id,
      principal: "owner",
      key: "k-" + id,
      fingerprint: "f",
      now,
      units: 25,
    });
    // 4 admissions split across runtimes, a same-key duplicate from the other
    // runtime, and one pilot caller per runtime: 7 contenders for 2 slots.
    const results = await Promise.all([
      ...ids.map((id, i) => reserveAdmission(i % 2 ? B : A, req(id), limits)),
      reserveAdmission(B, req(ids[0]), limits),
      pilot(A, day),
      pilot(B, day),
    ]);
    const beforeReads = await counters(day);
    for (const [i, outcome] of results.slice(0, 5).entries()) {
      assert.ok(["reserved", "recorded", "refused", "unknown"].includes(outcome));
      if (outcome !== "unknown") continue;
      unknowns++;
      const input = req(ids[i % 4]);
      const observed = await lookup(A, input);
      if (observed) {
        assert.equal(observed.fingerprint, input.fingerprint);
        assert.equal(observed.units, input.units);
      }
    }
    assert.deepEqual(await counters(day), beforeReads);
    const charged = (await read(day)) - (DAILY_ATTEMPT_LIMIT - 2);
    const rows = await A.prepare("SELECT COUNT(*) AS n FROM fixture_invite_reservation WHERE day=?")
      .bind(day)
      .first("n");
    const used = await A.prepare(
      "SELECT SUM(1 - remaining) AS n FROM fixture_admission WHERE id LIKE ?",
    )
      .bind(`r${round}-%`)
      .first("n");
    const pilots = results.slice(5).filter((r) => r === "pilot").length;
    assert.ok(
      charged >= 0 && charged <= 2,
      "never over the shared cap: " + JSON.stringify(results),
    );
    assert.equal(charged, rows + pilots, "every charge is one invite row or one pilot win");
    assert.equal(used, rows, "allowance decrements match invite rows");
    assert.equal(await read("!neurons:" + day), 100 + 25 * charged);
  }
  console.log(
    "PASS: local D1 admission across two runtimes — 10 rounds, no over-admission or double charge, " +
      unknowns +
      " contention unknown(s) inspected by key; before/after-commit unknowns verified read-only",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
