// Two independent workerd runtimes on one persisted local D1 race to claim
// the same section-rewrite actionId (Muse #123 P2-4). Exactly one claim may
// win; the loser must see "already used" or fail closed (SQLITE_BUSY throws,
// nothing commits). A released claim (cap refused) can be claimed again.
// No credentials, network or provider calls.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { actionKey, claimAction, releaseAction } from "../src/section-refine.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-action-d1-"));
const start = (label) =>
  new Miniflare({
    resourcePersistencePath: join(persist, "data"),
    unsafeDevRegistryPath: join(persist, "registry-" + label),
    workers: [
      {
        config: {
          name: "action-d1",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "action-local" } },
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
// true = claimed, false = already used, "busy" = threw (fails closed upstream).
const attempt = async (db, id) => {
  try {
    return await claimAction(db, id);
  } catch {
    return "busy";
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
  b = start("b");
  const B = await b.getD1Database("DB");
  const rows = async (id) =>
    (await A.prepare("SELECT count FROM generation_quota WHERE day=?").bind(actionKey(id)).all())
      .results;

  let decided = 0;
  for (let round = 0; round < 25; round++) {
    const id = crypto.randomUUID();
    const results = await Promise.all([
      attempt(A, id),
      attempt(B, id),
      attempt(A, id),
      attempt(B, id),
    ]);
    const wins = results.filter((r) => r === true).length;
    assert.ok(wins <= 1, "at most one claim wins: " + JSON.stringify(results));
    const stored = await rows(id);
    assert.equal(stored.length, wins, "one row exactly when one claim won");
    if (stored.length) assert.equal(stored[0].count, 1);
    // A later claim of the same id always loses once one has won.
    if (wins === 1) {
      decided++;
      assert.equal(await attempt(A, id), false);
      assert.equal(await attempt(B, id), false);
    }
  }
  assert.ok(decided >= 20, "most races produced a winner, not only busy errors: " + decided);
  // Release (cap refused) frees the id for a later honest retry, once.
  const id = crypto.randomUUID();
  assert.equal(await attempt(A, id), true);
  await releaseAction(B, id);
  assert.deepEqual(await rows(id), []);
  const again = await Promise.all([attempt(A, id), attempt(B, id)]);
  let reclaimed = again.filter((r) => r === true).length;
  assert.ok(reclaimed <= 1, JSON.stringify(again));
  // If both racers were only busy, a bounded sequential retry must win.
  for (let i = 0; reclaimed === 0 && i < 5; i++) {
    const r = await attempt(i % 2 ? B : A, id);
    assert.notEqual(r, false, "nobody holds the released id, so no claim may be refused");
    if (r === true) reclaimed = 1;
  }
  assert.equal(reclaimed, 1, "the released id is claimed again exactly once");
  const after = await rows(id);
  assert.equal(after.length, 1);
  assert.equal(after[0].count, 1);
  assert.equal(await attempt(A, id), false, "replay after the re-claim is refused");
  assert.equal(await attempt(B, id), false, "replay after the re-claim is refused");
  console.log(
    "PASS: section action claims on one local D1 from two workerd runtimes — at most one winner per id, losers refused or fail closed, release allows one retry",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
