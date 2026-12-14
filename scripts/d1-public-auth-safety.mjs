// CI harness for #61/#142. Local D1 only; never applies remote migrations.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { createPublicOAuthAllocator } from "../src/auth/public-oauth-allocation.mjs";
import { createPublicOAuthCallbackStore } from "../src/auth/public-oauth-callback-store.mjs";
import { createPublicSessionRoute } from "../src/auth/public-session-route.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { eraseClosedPublicAccounts } from "../src/auth/public-account-closure.mjs";
import worker from "../src/worker.mjs";
import { createClosureRestoreLedger } from "../src/auth/closure-restore-ledger.mjs";
import { allowSessionMutation } from "../src/auth/request-security.mjs";
import { createPublicReconfirmationRoute } from "../src/auth/public-account-reconfirmation-route.mjs";
import { createPublicReconfirmationStore } from "../src/auth/public-account-reconfirmation.mjs";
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
          env: {
            DB: { type: "d1", id: "public-auth-local" },
            LEDGER: { type: "d1", id: "closure-ledger-local" },
          },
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
  const sourceId = "92345678-1234-4234-8234-123456789abc";
  const ledgerDb = await a.getD1Database("LEDGER");
  await ledgerDb.batch(
    ddl("../ledger-migrations/0001_closure_ledger.sql").map((s) => ledgerDb.prepare(s)),
  );
  await A.prepare("INSERT INTO deployment_identity(singleton,id) VALUES (1,?)")
    .bind(sourceId)
    .run();
  await ledgerDb
    .prepare("INSERT INTO closure_lifecycle_control(singleton,source_id) VALUES (1,?)")
    .bind(sourceId)
    .run();
  const receiptLedger = createClosureRestoreLedger({
    source: A,
    ledger: ledgerDb,
    expectedSourceId: sourceId,
  });
  assert.equal(await receiptLedger.isEnabled(), false);
  await A.prepare("UPDATE deployment_identity SET restore_ready=1").run();
  await ledgerDb.prepare("UPDATE closure_lifecycle_control SET frozen=0").run();

  const closureNow = await dbClock();
  const closureChallenge = await seed(20, closureNow, closureNow + 120000);
  const closureState = token(140);
  const closureRaw = token(220);
  const closureSession = await digestToken(closureRaw);
  assert.equal(await alloc(A, closureChallenge, closureState), true);
  const closureStore = createPublicOAuthCallbackStore(A);
  const closureContext = {
    mode: "public",
    stateDigest: closureState,
    browserDigest: closureChallenge.browserDigest,
    now: closureNow,
  };
  assert.ok(await closureStore.consume(closureContext));
  assert.equal(
    await closureStore.commit({
      ...closureContext,
      identity: { issuer: "https://accounts.google.com", subject: "erase-fixture" },
      previousDigest: null,
      sessionDigest: closureSession,
      expiresAt: closureNow + 3600000,
    }),
    true,
  );
  const account = await read(A, "SELECT id FROM auth_accounts WHERE subject=?", "erase-fixture");
  // Exercise the real reconfirmation route, store and signed-token verifier
  // before closure, rather than manufacturing an already verified proof.
  const clientId = "123456-fixture.apps.googleusercontent.com";
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig" };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const callbackPath = "/api/auth/google/reconfirm/callback";
  const cookie = "__Host-liveward_session=" + closureRaw;
  let intent, reconfirmNow;
  let exchanges = 0;
  const reconfirm = createPublicReconfirmationRoute({
    enabled: true,
    origin,
    clientId,
    clientSecret: "synthetic-secret",
    store: createPublicReconfirmationStore(A),
    clock: () => reconfirmNow,
    fetchImpl: async (url, init) => {
      assert.equal(init.redirect, "manual");
      if (url === "https://www.googleapis.com/oauth2/v3/certs")
        return Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "max-age=300" } });
      assert.equal(url, "https://oauth2.googleapis.com/token");
      assert.equal(init.body.get("redirect_uri"), origin + callbackPath);
      assert.equal(init.body.get("code"), "reconfirmation-fixture");
      const challenge = createHash("sha256")
        .update(init.body.get("code_verifier"))
        .digest("base64url");
      assert.equal(challenge, intent.searchParams.get("code_challenge"));
      exchanges++;
      const now = Math.floor(reconfirmNow / 1000);
      const claims = {
        iss: "https://accounts.google.com",
        aud: clientId,
        sub: "erase-fixture",
        nonce: intent.searchParams.get("nonce"),
        auth_time: now,
        iat: now,
        exp: now + 300,
      };
      const payload = encode({ alg: "RS256", kid: jwk.kid }) + "." + encode(claims);
      const signature = sign("RSA-SHA256", Buffer.from(payload), pair.privateKey);
      return Response.json({ id_token: payload + "." + signature.toString("base64url") });
    },
  });
  reconfirmNow = await dbClock();
  const begun = await reconfirm(
    new Request(origin + "/api/auth/google/reconfirm/start", {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
      },
      body: "{}",
    }),
  );
  assert.equal(begun.status, 200);
  intent = new URL((await begun.json()).authorizationUrl);
  assert.equal(intent.searchParams.get("redirect_uri"), origin + callbackPath);
  reconfirmNow = await dbClock();
  const finish = (session) =>
    reconfirm(
      new Request(
        origin +
          callbackPath +
          "?code=reconfirmation-fixture&state=" +
          intent.searchParams.get("state"),
        { headers: { Cookie: session } },
      ),
    );
  assert.equal((await finish("__Host-liveward_session=" + token(250))).status, 403);
  assert.equal(exchanges, 0);
  const verified = await finish(cookie);
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), { status: "identity_verified" });
  assert.equal(verified.headers.get("Set-Cookie"), null);
  assert.equal((await finish(cookie)).status, 403);
  assert.equal(exchanges, 1);
  assert.equal(
    (await createPublicReconfirmationStore(B).status({ sessionDigest: closureSession })).phase,
    2,
  );
  assert.equal(
    (await read(B, "SELECT active FROM auth_accounts WHERE id=?", account.id)).active,
    1,
  );
  assert.equal(
    (await read(B, "SELECT revoked FROM auth_account_sessions WHERE digest=?", closureSession))
      .revoked,
    0,
  );
  console.log("PASS: signed reconfirmation, wrong-session denial and single-use proof in local D1");
  const config = {
    DB: A,
    CLOSURE_LEDGER: ledgerDb,
    CLOSURE_SOURCE_ID: sourceId,
    GOOGLE_TEST_SUBJECT: "controlled-fixture",
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    PUBLIC_ACCOUNT_CLOSURE_ENABLED: "true",
    PUBLIC_AUTH_CLEANUP_ENABLED: "true",
    ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
    PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "24",
    PUBLIC_AUTH_SESSION_RETENTION_HOURS: "168",
    STUDIO_ORIGIN: origin,
  };
  const closeRequest = () =>
    new Request(origin + "/api/auth/account/closure/confirm", {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
      },
      body: JSON.stringify({ confirmation: "DELETE" }),
    });
  assert.equal(
    (await worker.fetch(closeRequest(), { ...config, PUBLIC_ACCOUNT_CLOSURE_ENABLED: undefined }))
      .status,
    404,
  );
  await ledgerDb.prepare("UPDATE closure_lifecycle_control SET frozen=1").run();
  assert.equal((await worker.fetch(closeRequest(), config)).status, 503);
  await ledgerDb.prepare("UPDATE closure_lifecycle_control SET frozen=0").run();
  const closed = await worker.fetch(closeRequest(), config);
  assert.equal(closed.status, 200);
  assert.deepEqual(await closed.json(), { status: "closed" });
  assert.equal((await worker.fetch(closeRequest(), config)).status, 403);
  console.log(
    "PASS: actual Worker closure dispatch default-off, frozen ledger, confirmed and replay denial",
  );
  assert.equal(
    (await read(B, "SELECT active FROM auth_accounts WHERE id=?", account.id)).active,
    0,
  );
  assert.equal(
    (await read(B, "SELECT revoked FROM auth_account_sessions WHERE digest=?", closureSession))
      .revoked,
    1,
  );
  await A.prepare("UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1").run();
  await ledgerDb.prepare("UPDATE closure_lifecycle_control SET frozen=1").run();
  assert.equal(await eraseClosedPublicAccounts(A, receiptLedger), false);
  assert.ok(await read(B, "SELECT id FROM auth_accounts WHERE id=?", account.id));
  await ledgerDb.prepare("UPDATE closure_lifecycle_control SET frozen=0").run();
  assert.equal(await eraseClosedPublicAccounts(A, receiptLedger), true);
  assert.equal(await read(B, "SELECT id FROM auth_accounts WHERE id=?", account.id), null);
  const receipts = await receiptLedger.readPage();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].account_id, account.id);
  assert.ok(receipts[0].erased_at >= receipts[0].closed_at);
  assert.equal(
    (await read(B, "SELECT revoked FROM auth_account_sessions WHERE digest=?", token(250))).revoked,
    0,
  );
  console.log("PASS: actual source and ledger migrations, independent freeze, closure and erasure");
  console.log(
    "PASS: local D1 DB-time expiry, replay contention, cancellation before allocation, callback/cancel ordering, canonical account preservation",
  );
} finally {
  await a.dispose();
  await b?.dispose();
  rmSync(persist, { recursive: true, force: true });
}
