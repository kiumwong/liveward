// Real local D1 (workerd via Miniflare) for the #90 fallback ledger: two
// independent runtimes on the same persisted database race reservations,
// and the per-minute window is checked across the UTC midnight rollover.
// No credentials, network or provider calls.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  FALLBACK_PROVIDERS,
  claimDispatch,
  holdProvider,
  reserveFallback,
} from "../src/providers.mjs";
import { DAILY_TOTAL_ATTEMPT_LIMIT } from "../src/generation.mjs";

const cerebras = FALLBACK_PROVIDERS.cerebras;
const persist = mkdtempSync(join(tmpdir(), "liveward-fallback-d1-"));
const start = () =>
  new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "d1-fallback",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "fallback-local" } },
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
const a = start();
let b;
let busy = 0;
// A local SQLITE_BUSY between runtimes commits nothing; treat it as refused.
const attempt = async (db, now, tokens) => {
  try {
    return await reserveFallback(db, cerebras, now, tokens);
  } catch (e) {
    if (/SQLITE_BUSY/.test(e.message)) {
      busy++;
      return null;
    }
    throw e;
  }
};
try {
  const dbA = await a.getD1Database("DB");
  const schema = readFileSync(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8");
  await dbA.batch(
    schema
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => dbA.prepare(s)),
  );
  // Start the second runtime only after the first created the schema:
  // concurrent workerd startups on one persisted file can hit SQLITE_BUSY.
  b = start();
  const dbB = await b.getD1Database("DB");
  const count = async (key) =>
    (await dbA
      .prepare("SELECT count FROM generation_quota WHERE day=?")
      .bind(key)
      .first("count")) ?? 0;

  // 1. Twelve reservations race from two runtimes within one minute.
  const t0 = Date.parse("2026-12-09T10:00:05Z");
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => attempt(i % 2 ? dbB : dbA, t0 + i * 100, 1000)),
  );
  const won = results.filter(Boolean).length;
  const minute = Math.floor(t0 / 60000);
  assert.ok(won >= 1 && won <= cerebras.requestsPerMinute, "won " + won);
  assert.equal(await count("!fallback:cerebras:rpm:" + minute), won, "rpm row equals winners");
  assert.equal(await count("!fallback:cerebras:tpm:" + minute), won * 1000);
  assert.equal(await count("!fallback:cerebras:requests:2026-12-09"), won);
  assert.equal(await count("!fallback:cerebras:tokens:2026-12-09"), won * 1000);

  // 2. Across UTC midnight: the rolling minute window still binds, the day resets.
  const late = Date.parse("2026-12-09T23:59:40Z");
  for (let i = 0; i < cerebras.requestsPerMinute; i++)
    assert.ok(await attempt(dbA, late + i * 1000, 1000), "pre-midnight " + i);
  assert.equal(await attempt(dbB, Date.parse("2026-12-10T00:00:10Z"), 1000), null);
  assert.equal(await count("!fallback:cerebras:requests:2026-12-10"), 0);
  assert.ok(await attempt(dbB, Date.parse("2026-12-10T00:01:10Z"), 1000));
  assert.equal(await count("!fallback:cerebras:requests:2026-12-10"), 1);
  // 3. One reservation's dispatch intent is claimed exactly once across
  //    runtimes, and a hold written by one runtime stops new intents and
  //    reservations in the other.
  const t3 = Date.parse("2026-12-10T09:00:00Z");
  const r3 = await attempt(dbA, t3, 1000);
  assert.ok(r3);
  const claims = await Promise.all([
    claimDispatch(dbA, cerebras, r3, t3, t3 + 1000),
    claimDispatch(dbB, cerebras, r3, t3, t3 + 1000),
  ]);
  // A local SQLITE_BUSY between runtimes reads as "not claimed" (fail closed),
  // so a sequential retry may still win once; never more than one in total.
  claims.push(await claimDispatch(dbA, cerebras, r3, t3, t3 + 1500));
  assert.equal(claims.filter(Boolean).length, 1, "one intent per reservation: " + claims);
  const r4 = await attempt(dbB, t3 + 2000, 1000);
  assert.ok(r4);
  await holdProvider(dbA, cerebras);
  assert.equal(await count("!fallback:cerebras:hold"), 1);
  assert.equal(await attempt(dbB, t3 + 3000, 1000), null);
  assert.equal(await claimDispatch(dbB, cerebras, r4, t3 + 2000, t3 + 4000), false);
  // 4. The shared app attempt cap binds fallbacks from both runtimes.
  const day5 = "2026-12-11";
  await dbA.batch([
    dbA
      .prepare("INSERT INTO generation_quota VALUES (?1, ?2)")
      .bind(day5, DAILY_TOTAL_ATTEMPT_LIMIT - 2),
    dbA.prepare("INSERT INTO generation_quota VALUES (?1, ?2)").bind("!neurons:" + day5, 9999),
  ]);
  await dbA
    .prepare("DELETE FROM generation_quota WHERE day=?1")
    .bind("!fallback:cerebras:hold")
    .run();
  const t5 = Date.parse(day5 + "T08:00:00Z");
  const capped = await Promise.all(
    Array.from({ length: 6 }, (_, i) => attempt(i % 2 ? dbB : dbA, t5 + i * 100, 1000)),
  );
  let admitted = capped.filter(Boolean).length;
  // Top up sequentially (BUSY losers commit nothing) until the cap refuses.
  for (let i = 1; i <= 3; i++) if (await attempt(dbA, t5 + i * 120000, 1000)) admitted++;
  assert.equal(await count(day5), DAILY_TOTAL_ATTEMPT_LIMIT, "app cap reached exactly");
  assert.equal(admitted, 2);
  assert.equal(await count("!fallback:cerebras:requests:" + day5), 2);
  console.log(
    "PASS: local D1 fallback ledger — two-runtime race (" +
      won +
      " of 12 admitted, " +
      busy +
      " SQLITE_BUSY refusals), exact ledger totals, rolling minute across UTC midnight, single-use dispatch intent and hold across runtimes, shared app attempt cap",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
