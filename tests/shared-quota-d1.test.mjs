// Offline #76 baseline: real local D1, deployed reservation code, synthetic callers only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";
import { reserveGeneration } from "../src/worker.mjs";
import { reserveAdmission, schema as admissionSchema } from "./fixtures/admission-quota-d1.mjs";

test("the pilot reservation ledger accepts only one last reservation across modeled callers", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "liveward-quota-d1-"));
  const mf = new Miniflare({
    unsafeDevRegistryPath: join(scratch, "registry"),
    resourcePersistencePath: join(scratch, "storage"),
    workers: [
      {
        config: {
          name: "shared-quota-d1",
          compatibilityDate: "2026-03-24",
          env: { QUOTA: { type: "d1", id: "liveward-offline-quota" } },
          manifest: {
            mainModule: "fixture.mjs",
            modules: {
              "fixture.mjs": {
                type: "esm",
                contents:
                  "export default { fetch() { return new Response(null, { status: 404 }); } }",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    try {
      await mf.dispose();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const db = await mf.getD1Database("QUOTA");
  const schema = await readFile(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8");
  // D1 exec expects one statement per physical line; apply the checked-in schema as statements.
  await db.batch(
    schema
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean)
      .map((sql) => db.prepare(sql)),
  );
  const put = (key, count) =>
    db.prepare("INSERT INTO generation_quota(day,count) VALUES (?,?)").bind(key, count);
  const read = async (day) =>
    (await db.prepare("SELECT count FROM generation_quota WHERE day=?").bind(day).first("count")) ??
    null;
  // Labels emulate interleaved callers in one runtime rather than distinct D1 primaries. They use one reservation primitive and are not authenticated roles.
  async function race(day, units) {
    return Promise.all(
      ["founder", "member", "guest"].map(async (label) => ({
        label,
        result: await reserveGeneration(db, day, units),
      })),
    );
  }

  await t.test(
    "preserves existing attempts and charges the last attempt exactly once",
    async () => {
      const day = "2026-12-01";
      const key = "!neurons:" + day;
      await db.batch([put(day, DAILY_ATTEMPT_LIMIT - 1), put(key, 120)]);
      const outcomes = await race(day, 25);
      assert.equal(outcomes.filter(({ result }) => result === null).length, 2);
      assert.equal(
        outcomes.find(({ result }) => result !== null)?.result.count,
        DAILY_ATTEMPT_LIMIT,
      );
      assert.equal(await read(day), DAILY_ATTEMPT_LIMIT);
      assert.equal(await read(key), 145);
    },
  );

  await t.test("the unit ceiling can bind while attempts remain", async () => {
    const day = "2026-12-02";
    const key = "!neurons:" + day;
    await db.batch([put(day, 2), put(key, DAILY_NEURON_LIMIT - 70)]);
    const outcomes = await race(day, 60);
    assert.equal(outcomes.filter(({ result }) => result === null).length, 2);
    assert.equal(outcomes.find(({ result }) => result !== null)?.result.count, 3);
    assert.equal(await read(day), 3);
    assert.equal(await read(key), DAILY_NEURON_LIMIT - 10);
  });

  await t.test("old-format usage fails closed and a new day does not reset old rows", async () => {
    const oldDay = "2026-12-03";
    const newDay = "2026-12-04";
    await put(oldDay, 4).run();
    assert.equal(await reserveGeneration(db, oldDay, 25), null);
    assert.equal(await read(oldDay), 4);
    assert.equal(await read("!neurons:" + oldDay), null);
    assert.notEqual(await reserveGeneration(db, newDay, 25), null);
    assert.equal(await read(newDay), 1);
    assert.equal(await read("!neurons:" + newDay), 25);
    assert.equal(await read(oldDay), 4);
  });
  await t.test("a request above the entire daily unit allowance creates no rows", async () => {
    const day = "2026-11-30";
    assert.equal(await reserveGeneration(db, day, DAILY_NEURON_LIMIT + 1), null);
    assert.equal(await read(day), null);
    assert.equal(await read("!neurons:" + day), null);
  });

  await db.batch(admissionSchema.map((sql) => db.prepare(sql)));
  const limits = { attempts: DAILY_ATTEMPT_LIMIT, neurons: DAILY_NEURON_LIMIT };
  const addAdmission = (id, now, remaining, revoked = 0) =>
    db
      .prepare("INSERT INTO fixture_admission VALUES (?, ?, ?, ?, ?)")
      .bind(id, "synthetic-owner", now + 60_000, revoked, remaining)
      .run();
  const allowance = (id) =>
    db.prepare("SELECT remaining FROM fixture_admission WHERE id=?").bind(id).first("remaining");
  const request = (admission, day, extra = {}) => ({
    admission,
    principal: "synthetic-owner",
    key: "request-01",
    fingerprint: "generate:fixture-a",
    now: Date.parse(day + "T12:00:00Z"),
    units: 25,
    ...extra,
  });

  await t.test("a valid admission and the existing pilot compete for the same charge", async () => {
    const day = "2026-12-05";
    const input = request("shared", day);
    await addAdmission(input.admission, input.now, 2);
    await db.batch([put(day, DAILY_ATTEMPT_LIMIT - 1), put("!neurons:" + day, 120)]);
    const [guest, pilot] = await Promise.all([
      reserveAdmission(db, input, limits),
      reserveGeneration(db, day, 25),
    ]);
    assert.ok(guest === "reserved" || guest === "refused");
    assert.equal(Number(guest === "reserved") + Number(pilot !== null), 1);
    assert.equal(await allowance(input.admission), guest === "reserved" ? 1 : 2);
    assert.equal(await read(day), DAILY_ATTEMPT_LIMIT);
    assert.equal(await read("!neurons:" + day), 145);
  });

  await t.test("duplicate requests converge; changed inputs do not charge again", async () => {
    const day = "2026-12-06";
    const input = request("duplicate", day);
    await addAdmission(input.admission, input.now, 1);
    const result = await Promise.all([
      reserveAdmission(db, input, limits),
      reserveAdmission(db, input, limits),
    ]);
    assert.deepEqual(result.sort(), ["recorded", "reserved"]);
    assert.equal(await reserveAdmission(db, { ...input, units: 26 }, limits), "conflict");
    assert.equal(await allowance(input.admission), 0);
    assert.equal(await read(day), 1);
    assert.equal(await read("!neurons:" + day), 25);
  });

  await t.test(
    "expired, revoked and mismatched admissions leave both counters unchanged",
    async () => {
      const day = "2026-12-07";
      const expired = request("expired", day);
      const revoked = request("revoked", day);
      await addAdmission(expired.admission, expired.now - 60_000, 1);
      await addAdmission(revoked.admission, revoked.now, 1, 1);
      await addAdmission("other", expired.now, 1);
      assert.equal(await reserveAdmission(db, expired, limits), "refused");
      assert.equal(await reserveAdmission(db, revoked, limits), "refused");
      assert.equal(
        await reserveAdmission(db, request("other", day, { principal: "not-owner" }), limits),
        "refused",
      );
      assert.equal(await allowance(expired.admission), 1);
      assert.equal(await allowance(revoked.admission), 1);
      assert.equal(await read(day), null);
      assert.equal(await read("!neurons:" + day), null);
    },
  );

  await t.test(
    "a lost response stays unknown until the same recorded key is reconciled",
    async () => {
      const day = "2026-12-08";
      const input = request("unknown", day);
      await addAdmission(input.admission, input.now, 2);
      const responseLost = {
        prepare: (...args) => db.prepare(...args),
        async batch(batch) {
          await db.batch(batch);
          throw Error("synthetic lost acknowledgment");
        },
      };
      assert.equal(await reserveAdmission(responseLost, input, limits), "unknown");
      assert.equal(await reserveAdmission(db, input, limits), "recorded");
      assert.equal(await allowance(input.admission), 1);
      assert.equal(await read(day), 1);
      assert.equal(await read("!neurons:" + day), 25);
    },
  );
});
