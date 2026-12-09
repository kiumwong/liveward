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
  dispatchAllowed,
  holdProvider,
  reserveFallback,
} from "../src/providers.mjs";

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
  // 3. A hold written by one runtime stops reservation and dispatch in the other.
  const t3 = Date.parse("2026-12-10T09:00:00Z");
  assert.equal(await dispatchAllowed(dbB, cerebras, t3, t3 + 1000), true);
  await holdProvider(dbA, cerebras);
  assert.equal(await count("!fallback:cerebras:hold"), 1);
  assert.equal(await attempt(dbB, t3, 1000), null);
  assert.equal(await dispatchAllowed(dbB, cerebras, t3, t3 + 1000), false);
  console.log(
    "PASS: local D1 fallback ledger — two-runtime race (" +
      won +
      " of 12 admitted, " +
      busy +
      " SQLITE_BUSY refusals), exact ledger totals, rolling minute across UTC midnight, cross-runtime hold",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
