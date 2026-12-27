// Guest generation gate on real local D1 databases (Miniflare) built from the
// exact production schema fixture: 1 generation per guest a day, a pool of 5,
// inside the shared daily caps. Offline: mocked AI, no Cloudflare calls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import worker, { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/worker.mjs";
import {
  GUEST_POOL_LIMIT,
  guestGenerationEnabled,
  reserveGuestGeneration,
} from "../src/guest-generation.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { reserveFreeOperation } from "../src/free-usage-reservation.mjs";
import { productionWorkspaceRoute } from "../src/workspace-production-router.mjs";
import { WORKSPACE_MANIFEST_PATH, WORKSPACE_MODULES } from "../src/workspace-production-policy.mjs";

const ORIGIN = "https://studio.example.invalid";
const html = "<!doctype html><html><body><h1>Hello</h1></body></html>";
const sourceFence = {
  sourceId: "a1234567-1234-4234-8234-a123456789ab",
  incarnation: "b1234567-1234-4234-8234-a123456789ab",
};
const owner = "c1234567-1234-4234-8234-a123456789ab";
const member = "d1234567-1234-4234-8234-a123456789ab";
const manifest = JSON.stringify({
  version: 1,
  mode: "production",
  files: Object.fromEntries(
    WORKSPACE_MODULES.map((name) => [name, { sha256: "a".repeat(64), bytes: 100 }]),
  ),
});
const schema = JSON.parse(
  await readFile(new URL("./fixtures/workspace-production-schema.json", import.meta.url)),
);
const release = {
  schemaSha256: schema.schemaSha256,
  receiptSchemaSha256: schema.receiptSchemaSha256,
  ...sourceFence,
  assetPath: WORKSPACE_MANIFEST_PATH,
  manifestSha256: createHash("sha256").update(manifest).digest("hex"),
};
const today = () => new Date().toISOString().slice(0, 10);
const guest = (n) => "guest" + String(n).padStart(17, "0");
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const cookie = (n) => "__Host-liveward_session=" + token(n);

async function databases(t) {
  const scratch = await mkdtemp(join(tmpdir(), "liveward-guest-d1-"));
  const mf = new Miniflare({
    unsafeDevRegistryPath: join(scratch, "registry"),
    resourcePersistencePath: join(scratch, "storage"),
    workers: [
      {
        config: {
          name: "guest-gate-d1",
          compatibilityDate: "2025-05-05",
          env: {
            SOURCE: { type: "d1", id: "liveward-guest-source" },
            RECEIPTS: { type: "d1", id: "liveward-guest-receipts" },
          },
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
  const db = await mf.getD1Database("SOURCE");
  const receipts = await mf.getD1Database("RECEIPTS");
  const kinds = ["table", "index", "trigger"];
  const build = (target, definitions, extra) =>
    target.batch(
      [
        ...kinds
          .flatMap((kind) => definitions.filter((row) => row.type === kind))
          .map((r) => r.sql),
        ...extra,
      ].map((sql) => target.prepare(sql)),
    );
  const authority = `INSERT INTO workspace_erasure_authority VALUES (1,'${sourceFence.sourceId}','${sourceFence.incarnation}','${owner}')`;
  await build(db, schema.rows, [
    `INSERT INTO deployment_identity VALUES (1,'${sourceFence.sourceId}',1)`,
    authority,
    `INSERT INTO auth_accounts VALUES ('${member}','https://accounts.google.com','subject-1',1)`,
  ]);
  await build(receipts, schema.receiptRows, [
    `INSERT INTO workspace_lifecycle_control VALUES (1,'${sourceFence.sourceId}',0,'workspace_receipt_ledger')`,
    authority,
  ]);
  return { db, receipts };
}

// A completed public Google session for the one synthetic member.
async function signIn(db, n, { revoked = 0 } = {}) {
  const digest = await digestToken(token(n));
  const now = Date.now();
  await db.batch([
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?1,?2,?3,?4)")
      .bind(digest, member, now + 3600000, revoked),
    db
      .prepare("INSERT INTO public_oauth_flows VALUES (?1,?2,?3,?4,'','',?5,?6,2)")
      .bind("state" + n, "intent" + n, "token" + n, "browser" + n, now, now + 600000),
    db.prepare("INSERT INTO public_oauth_session_links VALUES (?1,?2)").bind("state" + n, digest),
  ]);
  return digest;
}
const read = (db, key) =>
  db.prepare("SELECT count FROM generation_quota WHERE day=?").bind(key).first("count");
const reserve = (db, n, units = 200, day = today()) =>
  reserveGuestGeneration(db, { day, guest: guest(n), units, sourceFence });

test("guest ledger: one each, a pool of 5, atomic under races, shared with accounts", async (t) => {
  const { db } = await databases(t);
  const day = today();
  // An account generation and guest generations draw on the same counters.
  const sessionDigest = await signIn(db, 1);
  const account = (n) =>
    reserveFreeOperation(db, {
      sessionDigest,
      accountId: member,
      opKey: "operation-" + String(n).padStart(16, "0"),
      receipt: "receipt-" + String(n).padStart(16, "0"),
      kind: "generation",
      fingerprint: "a".repeat(64),
      units: 300,
      sourceFence,
    });
  assert.equal((await account(1)).status, "reserved");
  assert.deepEqual(await reserve(db, 1), { status: "reserved" });
  assert.deepEqual(await reserve(db, 1), { status: "limit", reason: "guest_used" });
  // The same new guest racing itself is admitted exactly once.
  const self = await Promise.all([1, 2, 3].map(() => reserve(db, 2)));
  assert.equal(self.filter((r) => r.status === "reserved").length, 1);
  // Eight new guests race for the 3 places left in the pool.
  const many = await Promise.all([3, 4, 5, 6, 7, 8, 9, 10].map((n) => reserve(db, n)));
  assert.equal(many.filter((r) => r.status === "reserved").length, GUEST_POOL_LIMIT - 2);
  assert.ok(many.every((r) => r.status === "reserved" || r.reason === "guest_pool"));
  assert.equal(await read(db, "!guest:" + day), GUEST_POOL_LIMIT);
  assert.equal(await read(db, day), GUEST_POOL_LIMIT + 1);
  assert.equal(await read(db, "!neurons:" + day), GUEST_POOL_LIMIT * 200 + 300);
  // The account ledger still accepts the shared counters after guest charges.
  await db.prepare("UPDATE account_operations SET state='released'").run();
  assert.equal((await account(2)).status, "reserved");
});

test("guest ledger: full or inconsistent shared counters admit nobody and charge nothing", async (t) => {
  const { db } = await databases(t);
  const day = today();
  const set = async (attempts, neurons) => {
    await db.prepare("DELETE FROM generation_quota").run();
    await db
      .prepare("INSERT INTO generation_quota VALUES (?1,?2),(?3,?4)")
      .bind(day, attempts, "!neurons:" + day, neurons)
      .run();
  };
  for (const [attempts, neurons, expected] of [
    [DAILY_ATTEMPT_LIMIT, 5000, { status: "limit", reason: "shared_attempts" }],
    [3, DAILY_NEURON_LIMIT - 199, { status: "limit", reason: "shared_compute" }],
    [3, 2, { status: "unavailable" }],
    ["broken", 500, null],
  ]) {
    await set(attempts, neurons);
    const result = await reserve(db, 1);
    if (expected) assert.deepEqual(result, expected);
    else assert.notEqual(result.status, "reserved");
    assert.equal(await read(db, day), attempts);
    assert.equal(await read(db, "!guest:" + day), null);
  }
  await db.prepare("DELETE FROM generation_quota").run();
  // Another day, another release or malformed input never writes.
  assert.deepEqual(await reserve(db, 1, 200, "2026-01-01"), { status: "unavailable" });
  const foreign = { ...sourceFence, incarnation: owner };
  assert.deepEqual(
    await reserveGuestGeneration(db, { day, guest: guest(1), units: 200, sourceFence: foreign }),
    { status: "unavailable" },
  );
  await assert.rejects(() => reserve(db, 1, 0));
  await assert.rejects(() =>
    reserveGuestGeneration(db, { day, guest: "x", units: 1, sourceFence }),
  );
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM generation_quota").first("n"), 0);
});

test("the generate route admits only a signed-out Studio visitor, for one new site", async (t) => {
  const { db, receipts } = await databases(t);
  let runs = 0;
  let provider = async () => ({ response: html });
  const env = (over = {}) => ({
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_RELEASE_READY: "true",
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    STUDIO_ORIGIN: ORIGIN,
    WORKSPACE_ACCOUNT_REF_KEY: "0123456789abcdef".repeat(4),
    GUEST_GENERATION: "on",
    GUEST_KEY: "g".repeat(40),
    DB: db,
    WORKSPACE_CLOSURE_LEDGER: receipts,
    ASSETS: { fetch: async () => Response.json(JSON.parse(manifest)) },
    AI: {
      run: async () => {
        runs++;
        return provider();
      },
    },
    ...over,
  });
  const send = async (body, { ip = "203.0.113.7", headers = {}, path = "generate" } = {}, over) => {
    const response = await productionWorkspaceRoute(
      new Request(ORIGIN + "/api/" + path, {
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
      env(over),
      { release },
    );
    return { code: response.status, ...(await response.json()) };
  };
  const brief = { prompt: "Bakery" };
  const signInRequired = { code: 401, status: "sign_in_required" };
  const unavailable = { code: 503, status: "unavailable" };
  // Off, or without its own key: signed-out visitors are asked to sign in.
  for (const over of [
    { GUEST_GENERATION: undefined },
    { GUEST_KEY: undefined, PILOT_TOKEN: "p".repeat(40) },
    { GUEST_KEY: "short" },
  ]) {
    assert.equal(guestGenerationEnabled(env(over)), false);
    assert.deepEqual(await send(brief, {}, over), signInRequired);
  }
  const health = async (over) =>
    (await (await worker.fetch(new Request(ORIGIN + "/api/health"), env(over))).json())
      .guestGeneration;
  assert.equal(await health(), true);
  assert.equal(await health({ GUEST_GENERATION: undefined }), false);
  // Only from the Studio itself, and only this route.
  assert.equal((await send(brief, { headers: { "X-Liveward-Mutation": "" } })).code, 403);
  assert.equal((await send(brief, { headers: { Origin: "https://evil.example" } })).code, 403);
  assert.deepEqual(await send({ html }, { path: "publish" }), signInRequired);
  // Refinement, a chosen model, inspiration and the fallback need an account.
  for (const extra of [
    { html },
    { model: "qwen" },
    { references: [{}] },
    { libraryFeatures: ["hours"] },
    { allowExternalFallback: true },
  ])
    assert.deepEqual(await send({ ...brief, ...extra }), { code: 403, status: "guest_scope" });
  assert.equal((await send({ prompt: " " })).status, "invalid_input");
  assert.deepEqual(await send(brief, { ip: null }), unavailable);
  // A session cookie that is malformed or duplicated is not a guest.
  await signIn(db, 1);
  await signIn(db, 2, { revoked: 1 });
  for (const value of ["__Host-liveward_session=nope", cookie(2) + "; " + cookie(3)])
    assert.deepEqual(await send(brief, { headers: { Cookie: value } }), unavailable);
  // A live account never becomes a guest, nor does an account request whose
  // session has ended.
  assert.equal((await send(brief, { headers: { Cookie: cookie(1) } })).status, "invalid_operation");
  const ref = { "X-Liveward-Account-Ref": "w1_" + "a".repeat(43) };
  assert.deepEqual(await send(brief, { headers: { ...ref, Cookie: cookie(2) } }), signInRequired);
  // An unreadable session or a frozen release fails closed.
  const broken = {
    withSession: () => ({
      prepare() {
        throw Error("D1 down");
      },
    }),
  };
  assert.deepEqual(
    await send(brief, { headers: { Cookie: cookie(1) } }, { DB: broken }),
    unavailable,
  );
  await receipts.prepare("UPDATE workspace_lifecycle_control SET frozen=1").run();
  assert.deepEqual(await send(brief), unavailable);
  await receipts.prepare("UPDATE workspace_lifecycle_control SET frozen=0").run();
  // Nothing so far reached the model or was charged.
  assert.equal(runs, 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM generation_quota").first("n"), 0);

  // One generation, then a typed refusal. A signed-out browser may still hold a
  // revoked session cookie.
  assert.deepEqual(await send(brief, { headers: { Cookie: cookie(2) } }), {
    code: 200,
    status: "completed",
    html,
  });
  assert.deepEqual(await send(brief), { code: 429, status: "limit", reason: "guest_used" });
  assert.equal(runs, 1);
  // A failed generation counts, with no second provider call.
  provider = async () => ({ response: "not a website" });
  assert.equal((await send(brief, { ip: "203.0.113.8" })).status, "failed_counted");
  assert.equal((await send(brief, { ip: "203.0.113.8" })).reason, "guest_used");
  assert.equal(runs, 2);
  assert.equal(await read(db, today()), 2);
  assert.equal(await read(db, "!guest:" + today()), 2);
  // The refusal is decided before the release check, and no raw IP is stored.
  await receipts.prepare("UPDATE workspace_lifecycle_control SET frozen=1").run();
  assert.equal((await send(brief)).reason, "guest_used");
  const keys = (await db.prepare("SELECT day FROM generation_quota").all()).results;
  assert.ok(keys.every((row) => !row.day.includes("203.0.113")));
});
