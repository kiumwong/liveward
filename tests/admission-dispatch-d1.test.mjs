import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";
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
});
