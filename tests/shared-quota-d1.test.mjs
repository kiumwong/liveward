// Offline #76 baseline: real local D1, deployed reservation code, synthetic callers only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT, reserveGeneration } from "../src/worker.mjs";

test("the pilot reservation ledger accepts only one last reservation across modeled callers", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "liveward-quota-d1-"));
  const mf = new Miniflare({
    unsafeDevRegistryPath: join(scratch, "registry"),
    resourcePersistencePath: join(scratch, "storage"),
    workers: [
      {
        config: {
          name: "shared-quota-d1",
          compatibilityDate: "2025-05-05",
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
  // Labels emulate independent callers of one reservation primitive, not authenticated roles.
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
      assert.equal(outcomes.filter(({ result }) => result !== null).length, 1);
      assert.equal(await read(day), DAILY_ATTEMPT_LIMIT);
      assert.equal(await read(key), 145);
    },
  );

  await t.test("the unit ceiling can bind while attempts remain", async () => {
    const day = "2026-12-02";
    const key = "!neurons:" + day;
    await db.batch([put(day, 2), put(key, DAILY_NEURON_LIMIT - 70)]);
    const outcomes = await race(day, 60);
    assert.equal(outcomes.filter(({ result }) => result !== null).length, 1);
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
});
