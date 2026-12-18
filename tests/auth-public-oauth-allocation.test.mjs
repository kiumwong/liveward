import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPublicOAuthAllocator,
  publicOAuthSchema,
} from "../src/auth/public-oauth-allocation.mjs";

const token = (n) => Buffer.alloc(32, n).toString("base64url");
const fixture = (
  policy = { windowMs: 600000, perBrowser: 2, globalStarts: 3, activeGlobal: 2 },
) => {
  const dir = mkdtempSync(join(tmpdir(), "oauth-allocation-"));
  const path = join(dir, "test.db");
  const a = new DatabaseSync(path),
    b = new DatabaseSync(path);
  for (const sql of publicOAuthSchema) a.exec(sql);
  let now = Date.now(),
    seq = 100;
  const adapt = (db, loseAck = false) => ({
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              // SQLite's numbered positional parameters are named in node:sqlite.
              const named = Object.fromEntries(args.map((v, i) => [String(i + 1), v]));
              const results = db.prepare(sql).all(named);
              if (loseAck) throw Error("ack lost");
              return { success: true, results };
            },
          };
        },
      };
    },
  });
  const alloc = (db = a, loseAck = false) =>
    createPublicOAuthAllocator({
      db: adapt(db, loseAck),
      clock: () => now,
      policy,
      createFlow: async () => ({
        stateDigest: token(seq++),
        verifier: token(90),
        nonce: token(91),
        expiresAt: now + 600000,
      }),
    });
  const proof = (n, browser = n, challenge = n) => ({
    mode: "public",
    browserDigest: token(browser),
    challengeIntent: "challenge_" + String(challenge).padStart(8, "0"),
    tokenDigest: token(n),
    now,
    expiresAt: now + 60000,
  });
  const seed = (p) =>
    a
      .prepare(
        "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
      )
      .run(p.challengeIntent, p.browserDigest, now - 1, now + 120000);
  const count = () => a.prepare("SELECT COUNT(*) AS n FROM public_oauth_flows").get().n;
  return {
    a,
    b,
    alloc,
    proof,
    seed,
    count,
    advance: (n) => (now += n),
    close() {
      a.close();
      b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
const run = (name, fn, policy) =>
  test(name, async () => {
    const f = fixture(policy);
    try {
      await fn(f);
    } finally {
      f.close();
    }
  });
run("allocates one actual flow for a matching challenge", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  assert.equal(await f.alloc()(p), true);
  assert.equal(f.count(), 1);
});
run("rejects missing and foreign browser challenges", async (f) => {
  const p = f.proof(1);
  assert.equal(await f.alloc()(p), false);
  f.seed(p);
  assert.equal(await f.alloc()({ ...p, browserDigest: token(2) }), false);
  assert.equal(f.count(), 0);
});
run("rejects expired proof and wrong mode", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  assert.equal(await f.alloc()({ ...p, mode: "test" }), false);
  f.advance(60000);
  assert.equal(await f.alloc()(p), false);
  assert.equal(f.count(), 0);
});
run("same challenge cannot allocate twice even across two database connections", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  const r = await Promise.all([f.alloc(f.a)(p), f.alloc(f.b)(p)]);
  assert.equal(r.filter(Boolean).length, 1);
  assert.equal(f.count(), 1);
});
run("used token cannot be reused with a fresh challenge after cancellation", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  assert.equal(await f.alloc()(p), true);
  f.a.exec("UPDATE public_oauth_flows SET phase=3");
  const q = f.proof(1, 2, 2);
  f.seed(q);
  assert.equal(await f.alloc()(q), false);
  assert.equal(f.count(), 1);
});
run("one active public flow per browser", async (f) => {
  const p = f.proof(1);
  const q = f.proof(2, 1);
  f.seed(p);
  f.seed(q);
  assert.equal(await f.alloc()(p), true);
  assert.equal(await f.alloc()(q), false);
});
run("global active capacity enforced across two connections", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  assert.equal(await f.alloc()(p), true);
  const q = f.proof(2),
    r = f.proof(3);
  f.seed(q);
  f.seed(r);
  const out = await Promise.all([f.alloc(f.a)(q), f.alloc(f.b)(r)]);
  assert.equal(out.filter(Boolean).length, 1);
  assert.equal(f.count(), 2);
});
run("cancellation does not refund rolling per-browser or global limit", async (f) => {
  for (let n = 1; n <= 3; n++) {
    const p = f.proof(n, n <= 2 ? 1 : 2);
    f.seed(p);
    assert.equal(await f.alloc()(p), true);
    f.a.exec("UPDATE public_oauth_flows SET phase=3");
  }
  const q = f.proof(4, 1),
    r = f.proof(5, 3);
  f.seed(q);
  f.seed(r);
  assert.equal(await f.alloc()(q), false);
  assert.equal(await f.alloc()(r), false);
  assert.equal(f.count(), 3);
});
run("unknown committed acknowledgment fails closed and replay cannot allocate again", async (f) => {
  const p = f.proof(1);
  f.seed(p);
  assert.equal(await f.alloc(f.a, true)(p), false);
  assert.equal(f.count(), 1);
  assert.equal(await f.alloc(f.b)(p), false);
  assert.equal(f.count(), 1);
});

run("stale Worker clock denied when proof expired at DB time; future proof succeeds", async (f) => {
  const stale = f.proof(41);
  f.a
    .prepare(
      "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
    )
    .run(stale.challengeIntent, stale.browserDigest, stale.now - 120000, stale.now - 60000);
  // Worker clock (fixture now) is before proof expiry, DB clock is real now:
  // shift proof window into the past relative to DB by using expired challenge above.
  assert.equal(await f.alloc()({ ...stale, expiresAt: stale.now + 60000 }), false);
  const fresh = f.proof(42);
  f.seed(fresh);
  assert.equal(await f.alloc()(fresh), true);
});
run("cancelled challenge with valid proof denies allocation", async (f) => {
  const p = f.proof(43);
  f.seed(p);
  f.a.exec("UPDATE public_oauth_challenges SET cancelled=1");
  assert.equal(await f.alloc()(p), false);
  assert.equal(f.count(), 0);
});

run("future Worker timestamp cannot extend a public flow beyond the DB fence", async (f) => {
  f.advance(120000);
  const p = f.proof(44);
  f.seed(p);
  assert.equal(await f.alloc()(p), false);
  assert.equal(f.count(), 0);
});

run("allocated flow expires no later than ten minutes from DB time", async (f) => {
  const p = f.proof(45);
  f.seed(p);
  assert.equal(await f.alloc()(p), true);
  const row = f.a
    .prepare(
      "SELECT expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)+600000 AS bounded FROM public_oauth_flows",
    )
    .get();
  assert.equal(row.bounded, 1);
});
