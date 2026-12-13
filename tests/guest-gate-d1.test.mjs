// Guest generation gate on a real local D1 (Miniflare): 1 generation per
// guest, a guest pool of 5 a day, inside the shared daily cap. Offline:
// mocked AI, no Cloudflare calls.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import worker, {
  DAILY_ATTEMPT_LIMIT,
  GUEST_POOL_LIMIT,
  reserveGeneration,
  reserveGuestGeneration,
} from "../src/worker.mjs";

const html = "<!doctype html><html><body><h1>Hello</h1></body></html>";
const secret = "s".repeat(40);
const ORIGIN = "https://liveward.example";

async function localDb(t) {
  const scratch = await mkdtemp(join(tmpdir(), "liveward-guest-d1-"));
  const mf = new Miniflare({
    unsafeDevRegistryPath: join(scratch, "registry"),
    resourcePersistencePath: join(scratch, "storage"),
    workers: [
      {
        config: {
          name: "guest-gate-d1",
          compatibilityDate: "2025-05-05",
          env: { QUOTA: { type: "d1", id: "liveward-guest-gate" } },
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
  await db.batch(
    schema
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean)
      .map((sql) => db.prepare(sql)),
  );
  return db;
}
const read = (db, key) =>
  db.prepare("SELECT count FROM generation_quota WHERE day=?").bind(key).first("count");
const guestId = (n) => "guest" + String(n).padStart(17, "0");

test("guest ledger: one each, a pool of 5, inside the shared cap, atomic under races", async (t) => {
  const db = await localDb(t);
  const day = "2026-12-13";
  assert.ok((await reserveGuestGeneration(db, day, guestId(1), 200)).attempt);
  assert.deepEqual(await reserveGuestGeneration(db, day, guestId(1), 200), {
    refused: "guest_used",
  });
  // The same new guest racing itself is admitted exactly once.
  const self = await Promise.all(
    [1, 2, 3].map(() => reserveGuestGeneration(db, day, guestId(2), 200)),
  );
  assert.equal(self.filter((r) => r.attempt).length, 1);
  // Eight new guests race for the 3 slots left in the pool.
  const many = await Promise.all(
    [3, 4, 5, 6, 7, 8, 9, 10].map((n) => reserveGuestGeneration(db, day, guestId(n), 200)),
  );
  assert.equal(many.filter((r) => r.attempt).length, GUEST_POOL_LIMIT - 2);
  assert.ok(many.filter((r) => r.refused).every((r) => r.refused === "guest_pool"));
  assert.equal(await read(db, "!guest:" + day), GUEST_POOL_LIMIT);
  // Guests count toward the shared attempts and neurons, charged once each.
  assert.equal(await read(db, day), GUEST_POOL_LIMIT);
  assert.equal(await read(db, "!neurons:" + day), GUEST_POOL_LIMIT * 200);
  // A refused guest charges nothing.
  assert.equal(await read(db, "!guest:" + day + ":" + guestId(10)), null);
  // A full shared cap refuses a guest with room in the pool, and charges nothing.
  const other = "2026-12-14";
  for (let i = 0; i < DAILY_ATTEMPT_LIMIT; i++)
    assert.ok(await reserveGeneration(db, other, 10), "member attempt " + i);
  assert.deepEqual(await reserveGuestGeneration(db, other, guestId(1), 10), {
    refused: "pilot_limit",
  });
  assert.equal(await read(db, "!guest:" + other), null);
  assert.equal(await read(db, other), DAILY_ATTEMPT_LIMIT);
  // Malformed input fails before any write.
  await assert.rejects(() => reserveGuestGeneration(db, "13-12-2026", guestId(1), 10));
  await assert.rejects(() => reserveGuestGeneration(db, day, "x", 10));
});

test("the generate route admits a guest only when on, from the Studio, for one new site", async (t) => {
  const db = await localDb(t);
  let runs = 0;
  const env = (over = {}) => ({
    PILOT_TOKEN: secret,
    STUDIO_ORIGIN: ORIGIN,
    GUEST_GENERATION: "on",
    DB: db,
    AI: {
      run: async () => {
        runs++;
        return { response: html };
      },
    },
    ...over,
  });
  const guest = (body, { ip = "203.0.113.7", headers = {} } = {}, e = env()) =>
    worker.fetch(
      new Request(ORIGIN + "/api/generate", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...(ip ? { "CF-Connecting-IP": ip } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      e,
    );
  const health = await worker.fetch(new Request(ORIGIN + "/api/health"), env());
  assert.equal((await health.json()).guestGeneration, true);
  // Off by default: a guest is refused before anything is charged.
  assert.equal(
    (await guest({ prompt: "Bakery" }, {}, env({ GUEST_GENERATION: undefined }))).status,
    401,
  );
  // Only from the Studio: a missing mutation header or another origin is refused.
  assert.equal(
    (await guest({ prompt: "Bakery" }, { headers: { "X-Liveward-Mutation": "" } })).status,
    401,
  );
  assert.equal(
    (await guest({ prompt: "Bakery" }, { headers: { Origin: "https://evil.example" } })).status,
    401,
  );
  // Scope: refinement, model choice, inspiration and fallback need sign-in.
  for (const body of [
    { prompt: "Bakery", html },
    { prompt: "Bakery", model: "qwen" },
    { prompt: "Bakery", allowExternalFallback: true },
  ]) {
    const r = await guest(body);
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.equal((await r.json()).code, "guest_scope");
  }
  // Other routes stay token-only.
  const publish = await worker.fetch(
    new Request(ORIGIN + "/api/publish", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
      body: JSON.stringify({ html }),
    }),
    env(),
  );
  assert.equal(publish.status, 401);
  // No client IP: fail closed.
  assert.equal((await guest({ prompt: "Bakery" }, { ip: null })).status, 403);
  assert.equal(runs, 0, "nothing reached the model yet");
  // One generation, then a typed refusal for the same guest.
  let r = await guest({ prompt: "Bakery" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).html, html);
  r = await guest({ prompt: "Bakery again" });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).code, "guest_used");
  assert.equal(runs, 1);
  // The raw IP is never stored.
  const keys = (await db.prepare("SELECT day FROM generation_quota").all()).results.map(
    (x) => x.day,
  );
  assert.ok(keys.every((k) => !k.includes("203.0.113.7")));
  // The pilot token still works as before, without the guest limits.
  r = await worker.fetch(
    new Request(ORIGIN + "/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify({ prompt: "Bakery", model: "qwen" }),
    }),
    env(),
  );
  assert.equal(r.status, 200);
});
