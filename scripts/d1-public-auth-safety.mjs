// CI harness for #61/#142. Local D1 only; never applies remote migrations.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { createPublicOAuthAllocator } from "../src/auth/public-oauth-allocation.mjs";
import { createPublicOAuthCallbackStore } from "../src/auth/public-oauth-callback-store.mjs";
import { createPublicSessionRoute } from "../src/auth/public-session-route.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { allowSessionMutation } from "../src/auth/request-security.mjs";
const origin = "https://studio.example.invalid";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const policy = { windowMs: 600000, perBrowser: 4, globalStarts: 100, activeGlobal: 100 };
const persist = mkdtempSync(join(tmpdir(), "lw-public-auth-d1-"));
const start = (label) =>
  new Miniflare({
    resourcePersistencePath: join(persist, "data"),
    unsafeDevRegistryPath: join(persist, "registry-" + label),
    workers: [
      {
        config: {
          name: "public-auth-local",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "public-auth-local" } },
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
const ddl = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/^--.*$/gm, "")
    .trim()
    .split(/;\s*(?=CREATE (?:TABLE|INDEX|TRIGGER)\b)/i)
    .map((s) => s.trim().replace(/;$/, ""))
    .filter(Boolean);
const a = start("a");
let b;
try {
  const A = await a.getD1Database("DB");
  await A.batch(ddl("../migrations/0007_google_auth_test.sql").map((s) => A.prepare(s)));
  await A.batch([
    A.prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)").bind(
      "controlled",
      "https://accounts.google.com",
      "controlled-fixture",
    ),
    A.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").bind(
      token(250),
      "controlled",
      Date.now() + 3600000,
    ),
  ]);
  await A.batch(ddl("../migrations/0012_public_google_oauth.sql").map((s) => A.prepare(s)));
  b = start("b");
  const B = await b.getD1Database("DB");
  const read = (db, q, ...v) =>
    v.length
      ? db
          .prepare(q)
          .bind(...v)
          .first()
      : db.prepare(q).first();
  assert.equal(
    (await read(B, "SELECT COUNT(*) n FROM auth_accounts WHERE id=?", "controlled")).n,
    1,
  );
  assert.equal(
    (await read(B, "SELECT revoked FROM auth_account_sessions WHERE digest=?", token(250))).revoked,
    0,
  );
  const dbClock = async () =>
    (await read(A, "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) t")).t;
  const seed = async (n, now, expiry, browser = token(n)) => {
    const p = {
      mode: "public",
      browserDigest: browser,
      challengeIntent: token(n + 40),
      tokenDigest: token(n + 80),
      now,
      expiresAt: expiry,
    };
    await A.prepare(
      "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES(?,?,?,?)",
    )
      .bind(p.challengeIntent, browser, now - 1, expiry)
      .run();
    return p;
  };
  const alloc = (db, p, stateDigest) =>
    createPublicOAuthAllocator({
      db,
      clock: () => p.now,
      policy,
      createFlow: async () => ({
        stateDigest,
        verifier: token(245),
        nonce: token(246),
        expiresAt: p.now + 300000,
      }),
    })(p);
  const t = await dbClock();
  assert.ok(Number.isSafeInteger(t));
  const stale = await seed(1, t - 120000, t - 60000);
  assert.equal(await alloc(A, stale, token(121)), false);
  assert.equal(
    (
      await read(
        B,
        "SELECT COUNT(*) n FROM public_oauth_flows WHERE challenge_intent=?",
        stale.challengeIntent,
      )
    ).n,
    0,
  );
  const valid = await seed(2, t, t + 120000);
  assert.equal(await alloc(A, valid, token(122)), true);
  for (let i = 3; i < 8; i++) {
    const now = await dbClock();
    const p = await seed(i, now, now + 120000);
    const results = await Promise.all([alloc(A, p, token(120 + i)), alloc(B, p, token(160 + i))]);
    assert.equal(results.filter(Boolean).length, 1, "exactly one confirmed allocation");
    assert.equal(
      (
        await read(
          A,
          "SELECT COUNT(*) n FROM public_oauth_flows WHERE challenge_intent=?",
          p.challengeIntent,
        )
      ).n,
      1,
    );
  }
  const cancel = (db, raw) =>
    createPublicSessionRoute({ mode: "public", origin, db, digestToken, allowSessionMutation })(
      new Request(origin + "/api/auth/google/public/cancel", {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          Cookie: "__Host-liveward_public_oauth=" + raw,
        },
        body: "{}",
      }),
    );
  const raw = token(9),
    browser = await digestToken(raw),
    now = await dbClock();
  const unused = await seed(9, now, now + 120000, browser);
  assert.equal((await cancel(B, raw)).status, 200);
  assert.equal(
    (
      await read(
        A,
        "SELECT cancelled FROM public_oauth_challenges WHERE intent=?",
        unused.challengeIntent,
      )
    ).cancelled,
    1,
  );
  assert.equal(await alloc(A, unused, token(129)), false);
  for (let i = 10; i < 18; i++) {
    const raw = token(i),
      browser = await digestToken(raw),
      now = await dbClock();
    const p = await seed(i, now, now + 120000, browser),
      stateDigest = token(120 + i),
      sessionDigest = token(200 + i);
    assert.equal(await alloc(A, p, stateDigest), true);
    const store = createPublicOAuthCallbackStore(A),
      ctx = { mode: "public", stateDigest, browserDigest: browser, now };
    assert.ok(await store.consume(ctx));
    const commit = () =>
      store.commit({
        ...ctx,
        identity: { issuer: "https://accounts.google.com", subject: "public-fixture" },
        previousDigest: null,
        sessionDigest,
        expiresAt: now + 3600000,
      });
    let committed, response;
    if (i === 10) {
      response = await cancel(B, raw);
      committed = await commit();
      assert.equal(committed, false);
    } else if (i === 11) {
      committed = await commit();
      assert.equal(committed, true);
      response = await cancel(B, raw);
    } else [committed, response] = await Promise.all([commit(), cancel(B, raw)]);
    assert.equal(response.status, 200, "cancellation must be confirmed");
    const flow = await read(
      B,
      "SELECT phase,verifier,nonce FROM public_oauth_flows WHERE state_digest=?",
      stateDigest,
    );
    assert.deepEqual(flow, { phase: 3, verifier: "", nonce: "" });
    assert.equal(
      await createPublicOAuthCallbackStore(B).lookupPublicSession(sessionDigest, Date.now()),
      null,
    );
    const row = await read(
      A,
      "SELECT revoked FROM auth_account_sessions WHERE digest=?",
      sessionDigest,
    );
    assert.ok(!row || row.revoked === 1, "no active successor after confirmed cancel");
    if (committed) assert.equal(row?.revoked, 1);
  }
  assert.equal(
    (await read(A, "SELECT COUNT(*) n FROM auth_accounts WHERE subject=?", "public-fixture")).n,
    1,
  );
  assert.equal(
    (await read(B, "SELECT revoked FROM auth_account_sessions WHERE digest=?", token(250))).revoked,
    0,
  );
  console.log(
    "PASS: local D1 DB-time expiry, replay contention, cancellation before allocation, callback/cancel ordering, canonical account preservation",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
