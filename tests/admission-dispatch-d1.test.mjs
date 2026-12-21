import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/worker.mjs";
import { reserveAdmission, schema } from "./fixtures/admission-quota-d1.mjs";
import {
  claimFixtureDispatch,
  dispatchSchema,
  reserveFixturePublicOperation,
} from "./fixtures/admission-dispatch-d1.mjs";

test("a local D1 dispatch permit is current, single-use and never inferred", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "liveward-dispatch-"));
  const runtime = (name) =>
    new Miniflare({
      resourcePersistencePath: join(scratch, "data"),
      unsafeDevRegistryPath: join(scratch, "registry-" + name),
      workers: [
        {
          config: {
            name,
            compatibilityDate: "2026-03-24",
            env: { DB: { type: "d1", id: "admission-dispatch-fixture" } },
            manifest: {
              mainModule: "index.mjs",
              modules: {
                "index.mjs": {
                  type: "esm",
                  contents: "export default {fetch(){return new Response()}}",
                },
              },
            },
          },
        },
      ],
      cf: false,
    });
  const a = runtime("dispatch-a");
  let b;
  t.after(async () => {
    try {
      await Promise.allSettled([a.dispose(), b?.dispose()]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const A = await a.getD1Database("DB");
  const migration = await readFile(
    new URL("../migrations/0001_initial.sql", import.meta.url),
    "utf8",
  );
  await A.batch(
    [
      ...migration
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean),
      ...schema,
      ...dispatchSchema,
    ].map((sql) => A.prepare(sql)),
  );
  b = runtime("dispatch-b");
  const B = await b.getD1Database("DB");
  const now = Date.parse("2030-03-01T12:00:00Z");
  const day = "2030-03-01";
  const limits = { attempts: DAILY_ATTEMPT_LIMIT, neurons: DAILY_NEURON_LIMIT };
  const write = (sql, ...values) =>
    A.prepare(sql)
      .bind(...values)
      .run();
  async function setup(id, kind = "verified-account") {
    const context = {
      admission: id,
      session: "session-" + id,
      key: "request",
      fingerprint: "v1:fixture",
    };
    const principal = "principal-" + id;
    await write("INSERT INTO fixture_admission VALUES (?,?,?,0,1)", id, principal, now + 60_000);
    assert.equal(
      await reserveAdmission(A, { ...context, principal, now, units: 25 }, limits),
      "reserved",
    );
    await write(
      "INSERT INTO fixture_dispatch_session VALUES (?,?,?,?,0,?)",
      context.session,
      principal,
      id,
      now + 60_000,
      kind,
    );
    await write("INSERT INTO fixture_dispatch_project VALUES (?,?,1)", id, principal);
    await write("INSERT INTO fixture_dispatch_binding VALUES (?,?,?,1,?)", id, context.key, id, id);
    await write(
      "INSERT INTO fixture_dispatch_capacity VALUES (?,1,?,?,25)",
      id,
      now - 1,
      now + 45_000,
    );
    return context;
  }
  const count = (id) =>
    A.prepare("SELECT COUNT(*) AS n FROM fixture_dispatch_permit WHERE admission=?")
      .bind(id)
      .first("n");
  const quota = () =>
    A.prepare("SELECT count FROM generation_quota WHERE day=?").bind(day).first("count");
  await t.test("independent runtimes race for the same one-use permit", async () => {
    const ctx = await setup("race");
    const before = await quota();
    const results = await Promise.all([
      claimFixtureDispatch(A, ctx, now),
      claimFixtureDispatch(B, ctx, now),
    ]);
    assert.equal(results.filter((s) => s === "permitted").length, 1);
    assert.equal(await count(ctx.admission), 1);
    assert.equal(await claimFixtureDispatch(B, ctx, now), "refused");
    assert.equal(await quota(), before, "dispatch must not debit again");
  });

  await t.test("the sign-in-first policy refuses a current guest session", async () => {
    const ctx = await setup("guest", "guest");
    const before = await quota();
    assert.equal(await claimFixtureDispatch(B, ctx, now), "refused");
    assert.equal(await count(ctx.admission), 0);
    assert.equal(await quota(), before);
  });

  await t.test("two verified sessions share one account allowance before dispatch", async () => {
    const principal = "same-public-account";
    const project = "same-public-project";
    const request = {
      project,
      version: 1,
      fingerprint: "public:request",
      units: 25,
    };
    await write("INSERT INTO fixture_dispatch_project VALUES (?,?,1)", project, principal);
    for (const [id, kind] of [
      ["public-one", "verified-account"],
      ["public-two", "verified-account"],
      ["public-guest", "guest"],
      ["public-renewed", "verified-account"],
    ]) {
      await write("INSERT INTO fixture_admission VALUES (?,?,?,0,1)", id, principal, now + 60_000);
      await write(
        "INSERT INTO fixture_dispatch_session VALUES (?,?,?,?,0,?)",
        "session-" + id,
        principal,
        id,
        now + 60_000,
        kind,
      );
    }
    const units = () =>
      A.prepare("SELECT count FROM generation_quota WHERE day=?")
        .bind("!neurons:" + day)
        .first("count");
    const before = await quota();
    const unitsBefore = await units();
    assert.equal(
      await reserveFixturePublicOperation(
        B,
        { ...request, session: "session-public-guest", key: "guest" },
        now,
      ),
      "refused",
    );
    assert.equal(await quota(), before);
    assert.equal(await units(), unitsBefore);
    const results = await Promise.all([
      reserveFixturePublicOperation(
        A,
        { ...request, session: "session-public-one", key: "one" },
        now,
      ),
      reserveFixturePublicOperation(
        B,
        { ...request, session: "session-public-two", key: "two" },
        now,
      ),
    ]);
    assert.deepEqual(results.sort(), ["refused", "reserved"]);
    await write(
      "UPDATE fixture_dispatch_session SET revoked=1 WHERE id IN (?,?)",
      "session-public-one",
      "session-public-two",
    );
    assert.equal(
      await reserveFixturePublicOperation(
        B,
        { ...request, session: "session-public-renewed", key: "new-login" },
        now,
      ),
      "refused",
    );
    assert.equal(await quota(), before + 1);
    assert.equal(await units(), unitsBefore + 25);
  });

  for (const [name, change, time] of [
    [
      "revoked admission",
      (x) => write("UPDATE fixture_admission SET revoked=1 WHERE id=?", x.admission),
      now,
    ],
    [
      "revoked session",
      (x) => write("UPDATE fixture_dispatch_session SET revoked=1 WHERE id=?", x.session),
      now,
    ],
    [
      "changed draft",
      (x) => write("UPDATE fixture_dispatch_project SET version=2 WHERE id=?", x.admission),
      now,
    ],
    [
      "changed project owner",
      (x) =>
        write("UPDATE fixture_dispatch_project SET principal='new-owner' WHERE id=?", x.admission),
      now,
    ],
    ["expired capacity evidence", null, now + 45_000],
    [
      "unverified capacity evidence",
      (x) => write("UPDATE fixture_dispatch_capacity SET verified=0 WHERE provider=?", x.admission),
      now,
    ],
    [
      "different UTC day",
      async (x) => {
        const validUntil = Date.parse("2030-03-02T00:01:00Z");
        await write("UPDATE fixture_admission SET expires=? WHERE id=?", validUntil, x.admission);
        await write(
          "UPDATE fixture_dispatch_session SET expires=? WHERE id=?",
          validUntil,
          x.session,
        );
        await write(
          "UPDATE fixture_dispatch_capacity SET expires=? WHERE provider=?",
          validUntil,
          x.admission,
        );
      },
      Date.parse("2030-03-02T00:00:00Z"),
    ],
  ]) {
    await t.test(name + " refuses dispatch without another charge", async () => {
      const ctx = await setup(name);
      if (change) await change(ctx);
      const before = await quota();
      assert.equal(await claimFixtureDispatch(B, ctx, time), "refused");
      assert.equal(await count(ctx.admission), 0);
      assert.equal(await quota(), before);
    });
  }

  await t.test(
    "a lost permit acknowledgment is unknown, never recoverable as a permit",
    async () => {
      const ctx = await setup("lost-ack");
      const before = await quota();
      const loseAck = {
        prepare(sql) {
          return {
            bind(...params) {
              return {
                async all() {
                  await A.prepare(sql)
                    .bind(...params)
                    .all();
                  throw Error("synthetic lost acknowledgment");
                },
              };
            },
          };
        },
      };
      assert.equal(await claimFixtureDispatch(loseAck, ctx, now), "unknown");
      assert.equal(await count(ctx.admission), 1);
      assert.equal(await claimFixtureDispatch(B, ctx, now), "refused");
      assert.equal(await quota(), before);
    },
  );

  await t.test("lost public reservation acknowledgment never causes a second debit", async (t) => {
    const nextDay = now + 86_400_000;
    const finalDay = now + 2 * 86_400_000;
    const neuronDay = finalDay + 86_400_000;
    const computeRaceDay = neuronDay + 86_400_000;
    async function publicRequest(id, expires = neuronDay + 1) {
      const principal = "principal-" + id;
      const project = "project-" + id;
      const session = "session-" + id;
      await write("INSERT INTO fixture_admission VALUES (?,?,?,0,1)", id, principal, expires);
      await write("INSERT INTO fixture_dispatch_project VALUES (?,?,1)", project, principal);
      await write(
        "INSERT INTO fixture_dispatch_session VALUES (?,?,?,?,0,'verified-account')",
        session,
        principal,
        id,
        expires,
      );
      return { session, project, version: 1, key: "original", fingerprint: "v1:test", units: 25 };
    }
    const balance = async (at) => {
      const date = new Date(at).toISOString().slice(0, 10);
      return Promise.all(
        [date, "!neurons:" + date].map(
          async (key) =>
            (await A.prepare("SELECT count FROM generation_quota WHERE day=?")
              .bind(key)
              .first("count")) ?? 0,
        ),
      );
    };
    const request = await publicRequest("public-lost-reservation");
    const before = await balance(now);
    let confirmedKey;
    const lostAck = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async all() {
                const committed = await A.prepare(sql)
                  .bind(...params)
                  .all();
                confirmedKey = committed.results[0]?.op_key;
                throw Error("synthetic lost reservation acknowledgment");
              },
            };
          },
        };
      },
    };
    assert.equal(await reserveFixturePublicOperation(lostAck, request, now), "unknown");
    assert.equal(confirmedKey, request.key);
    const charged = [before[0] + 1, before[1] + request.units];
    assert.deepEqual(await balance(now), charged);
    assert.equal(await reserveFixturePublicOperation(B, request, now), "refused");
    assert.equal(
      await reserveFixturePublicOperation(B, { ...request, key: "fresh" }, now),
      "refused",
    );
    assert.deepEqual(await balance(now), charged);

    const peer = await publicRequest("public-personal-headroom");
    assert.equal(await reserveFixturePublicOperation(B, peer, now), "reserved");
    assert.deepEqual(await balance(now), [charged[0] + 1, charged[1] + peer.units]);

    // The original key stays single-use even after the daily fixture guard resets.
    assert.equal(await reserveFixturePublicOperation(B, request, nextDay), "refused");
    assert.deepEqual(await balance(nextDay), [0, 0]);
    assert.equal(
      await reserveFixturePublicOperation(B, { ...request, key: "next-day" }, nextDay),
      "reserved",
    );
    assert.deepEqual(await balance(nextDay), [1, request.units]);

    // A fresh account has personal headroom but cannot bypass the shared cap.
    const fresh = await publicRequest("public-shared-exhaustion");
    const date = new Date(finalDay).toISOString().slice(0, 10);
    await write(
      "INSERT INTO generation_quota VALUES (?,?),(?,?)",
      date,
      limits.attempts,
      "!neurons:" + date,
      0,
    );
    assert.equal(await reserveFixturePublicOperation(B, fresh, finalDay), "refused");
    assert.deepEqual(await balance(finalDay), [limits.attempts, 0]);
    const rows = await A.prepare("SELECT COUNT(*) AS n FROM fixture_public_operation WHERE day=?")
      .bind(date)
      .first("n");
    assert.equal(rows, 0);

    await t.test(
      "shared compute ceiling refuses over-budget work with attempt headroom",
      async () => {
        const eligible = await publicRequest("public-shared-neuron-headroom");
        const date = new Date(neuronDay).toISOString().slice(0, 10);
        const used = limits.neurons - eligible.units + 1;
        await write(
          "INSERT INTO generation_quota VALUES (?,?),(?,?)",
          date,
          0,
          "!neurons:" + date,
          used,
        );
        const reservations = () =>
          A.prepare("SELECT COUNT(*) AS n FROM fixture_public_operation WHERE day=?")
            .bind(date)
            .first("n");
        assert.deepEqual(await balance(neuronDay), [0, used]);
        assert.equal(await reserveFixturePublicOperation(B, eligible, neuronDay), "refused");
        assert.deepEqual(await balance(neuronDay), [0, used]);
        assert.equal(await reservations(), 0);

        // Same verified account and day: a request exactly within the remaining compute is allowed.
        const exactFit = { ...eligible, key: "exact-fit", units: eligible.units - 1 };
        assert.equal(await reserveFixturePublicOperation(B, exactFit, neuronDay), "reserved");
        assert.deepEqual(await balance(neuronDay), [1, limits.neurons]);
        assert.equal(await reservations(), 1);
      },
    );

    await t.test(
      "two eligible accounts contend for the last shared compute allowance",
      async () => {
        const contenders = [];
        for (const name of ["compute-race-a", "compute-race-b"]) {
          const request = await publicRequest(name, computeRaceDay + 1);
          contenders.push({ ...request, key: name });
        }
        const [left, right] = contenders;
        assert.equal(left.units, right.units);
        const date = new Date(computeRaceDay).toISOString().slice(0, 10);
        const used = limits.neurons - left.units;
        await write(
          "INSERT INTO generation_quota VALUES (?,?),(?,?)",
          date,
          0,
          "!neurons:" + date,
          used,
        );
        const reservations = async () =>
          (
            await B.prepare(
              "SELECT op_key, project, units FROM fixture_public_operation WHERE day=?",
            )
              .bind(date)
              .all()
          ).results;
        assert.deepEqual(await balance(computeRaceDay), [0, used]);
        assert.deepEqual(await reservations(), []);
        assert.ok(limits.attempts > 1, "compute must be the contested budget");

        // Same shared D1 state, distinct verified accounts and simultaneous ordinary requests.
        const outcomes = await Promise.all([
          reserveFixturePublicOperation(A, left, computeRaceDay),
          reserveFixturePublicOperation(B, right, computeRaceDay),
        ]);
        assert.deepEqual([...outcomes].sort(), ["refused", "reserved"]);
        assert.deepEqual(await balance(computeRaceDay), [1, limits.neurons]);
        const winner = contenders[outcomes.indexOf("reserved")];
        const retained = await reservations();
        assert.deepEqual(
          retained.map(({ op_key, project, units }) => [op_key, project, units]),
          [[winner.key, winner.project, winner.units]],
        );
      },
    );
  });
});
