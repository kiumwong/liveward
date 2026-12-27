// #245: a page reload during Create must end in a truthful outcome and must
// never strand the account or send a second generation.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  createAccountGenerationStatusHttp,
  GENERATION_STATUS_PATH,
} from "../src/account-generation-status.mjs";
import {
  claimFreeDispatch,
  DISPATCHED_STALE_MS,
  RESERVED_STALE_MS,
  reserveFreeOperation,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createAttemptRecovery, settledAttemptReason } from "../public/create-attempt-recovery.mjs";
import { createAccountGenerationClient } from "../public/account-generation-client.mjs";
import { createProgress, deriveView, dispatch } from "../public/lw-create-progress.mjs";

const origin = "https://studio.example.invalid";
const accountId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const op = "33333333-3333-4333-8333-333333333333";
const nextOp = "44444444-4444-4444-8444-444444444444";
const token = Buffer.alloc(32, 7).toString("base64url");
const digest = await digestToken(token);
const ref = "w1_" + "A".repeat(43);
const otherRef = "w1_" + "B".repeat(43);
const day = new Date().toISOString().slice(0, 10);

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE auth_accounts (id TEXT PRIMARY KEY, issuer TEXT, subject TEXT, active INTEGER);
    CREATE TABLE auth_account_sessions (digest TEXT PRIMARY KEY, account_id TEXT, expires_at INTEGER, revoked INTEGER);
    CREATE TABLE public_oauth_session_links (state_digest TEXT, digest TEXT);
    CREATE TABLE public_oauth_flows (state_digest TEXT, phase INTEGER);
    CREATE TABLE generation_quota (day TEXT PRIMARY KEY, count INTEGER);
  `);
  sqlite.exec(
    readFileSync(new URL("./fixtures/canonical-free-account-usage.sql", import.meta.url), "utf8"),
  );
  for (const id of [accountId, otherId])
    sqlite
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .run(id, id);
  sqlite
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .run(digest, accountId, Date.now() + 3_600_000);
  sqlite.prepare("INSERT INTO public_oauth_session_links VALUES ('s',?)").run(digest);
  sqlite.exec("INSERT INTO public_oauth_flows VALUES ('s',2)");
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({
      success: true,
      results: sqlite
        .prepare(sql)
        .all(...args)
        .map((row) => ({ ...row })),
    }),
  });
  const db = {
    prepare: (sql) => statement(sql),
    batch: async (all) => {
      const results = [];
      for (const one of all) results.push(await one.all());
      return results;
    },
    withSession: () => db,
  };
  const add = (state, ageMs, { id = accountId, key = op } = {}) => {
    const at = Date.now() - ageMs;
    sqlite
      .prepare("INSERT INTO account_operations VALUES (?,?,?,'generation',?,?,25,'free',?,?,?,?)")
      .run(
        id,
        key,
        "receipt-" + key,
        day,
        "a".repeat(64),
        state,
        at,
        at,
        state === "reserved" ? null : "claim-key-" + key,
      );
  };
  const state = (key = op) =>
    sqlite.prepare("SELECT state FROM account_operations WHERE op_key=?").get(key)?.state;
  const shared = () =>
    sqlite
      .prepare("SELECT day,count FROM generation_quota ORDER BY day")
      .all()
      .map((row) => ({ ...row }));
  return { sqlite, db, add, state, shared };
}
const reservation = {
  sessionDigest: digest,
  accountId,
  opKey: nextOp,
  receipt: "receipt-" + nextOp,
  kind: "generation",
  fingerprint: "b".repeat(64),
  units: 25,
};
function statusRoute(db, { binding = "authenticated", mode = "test" } = {}) {
  const handle = createAccountGenerationStatusHttp({
    mode,
    studioOrigin: origin,
    db,
    accountBinding: {
      authorize: async () => ({ status: binding, accountId, accountRef: ref }),
    },
  });
  return (headers = {}, { method = "GET", path = GENERATION_STATUS_PATH } = {}) =>
    handle(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + token,
          "X-Liveward-Account-Ref": ref,
          "X-Liveward-Operation": op,
          ...headers,
        },
      }),
    );
}

test("a stranded generation stops blocking the account, stays counted and cannot settle late", async () => {
  const f = database();
  f.add("dispatched", DISPATCHED_STALE_MS + 5_000);
  const before = f.shared();
  assert.equal((await reserveFreeOperation(f.db, reservation)).status, "reserved");
  assert.equal(f.state(), "failed_counted");
  // Exactly the new operation was charged; the old charge was not refunded.
  assert.deepEqual(
    f.shared().map((row, i) => row.count - before[i].count),
    [25, 1],
  );
  const late = await settleFreeDispatch(
    f.db,
    { accountId, opKey: op, receipt: "receipt-" + op, claimKey: "claim-key-" + op },
    "finished",
  );
  assert.equal(late.status, "no_transition");
  assert.equal(f.state(), "failed_counted");
});

test("an uncertain provider outcome is never closed by time alone", async () => {
  const f = database();
  f.add("unknown", DISPATCHED_STALE_MS + 5_000);
  assert.equal((await reserveFreeOperation(f.db, reservation)).reason, "active");
  assert.equal(f.state(), "unknown");
});

test("a generation that may still be running keeps blocking, whichever account asks", async () => {
  const running = database();
  running.add("dispatched", DISPATCHED_STALE_MS - 60_000);
  assert.deepEqual(await reserveFreeOperation(running.db, reservation), {
    status: "not_admitted",
    reason: "active",
  });
  assert.equal(running.state(), "dispatched");
  const other = database();
  other.add("dispatched", DISPATCHED_STALE_MS + 5_000, { id: otherId });
  assert.equal((await reserveFreeOperation(other.db, reservation)).status, "reserved");
  assert.equal(other.state(), "dispatched", "only the caller's own operation is closed");
});

test("replaying the stranded operation itself does not close or restart it", async () => {
  const f = database();
  f.add("dispatched", DISPATCHED_STALE_MS + 5_000);
  const replay = await reserveFreeOperation(f.db, {
    ...reservation,
    opKey: op,
    fingerprint: "a".repeat(64),
  });
  assert.equal(replay.status, "original");
  assert.equal(f.state(), "dispatched");
});

test("status reports each state of the caller's exact operation and writes nothing", async () => {
  const cases = [
    ["finished", 1_000, "finished"],
    ["failed_counted", 1_000, "failed_counted"],
    ["released", 1_000, "released"],
    ["reserved", 1_000, "in_progress"],
    ["reserved", RESERVED_STALE_MS + 5_000, "released"],
    ["dispatched", 1_000, "in_progress"],
    ["unknown", 1_000, "unconfirmed"],
    ["dispatched", DISPATCHED_STALE_MS + 5_000, "interrupted"],
    ["unknown", DISPATCHED_STALE_MS + 5_000, "unconfirmed"],
  ];
  for (const [stored, age, reported] of cases) {
    const f = database();
    f.add(stored, age);
    const response = await statusRoute(f.db)();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ["status", "state", "releaseInSeconds"]);
    assert.equal(body.state, reported, stored + " aged " + age);
    assert.equal(body.releaseInSeconds > 0, reported === "in_progress");
    assert.equal(f.state(), stored);
  }
});

test("status never reveals another account's operation and refuses unsafe requests", async () => {
  const f = database();
  f.add("finished", 1_000, { id: otherId });
  assert.equal((await (await statusRoute(f.db)()).json()).state, "not_found");
  const get = statusRoute(f.db);
  assert.equal((await get({ "X-Liveward-Operation": "nope" })).status, 400);
  assert.equal((await get({ Cookie: "" })).status, 401);
  assert.equal((await get({ "X-Liveward-Account-Ref": "nope" })).status, 409);
  assert.equal((await get({ Origin: "https://evil.example" })).status, 403);
  assert.equal((await get({ Authorization: "Bearer x" })).status, 403);
  assert.equal((await get({}, { path: GENERATION_STATUS_PATH + "?op=" + op })).status, 403);
  assert.equal((await get({}, { method: "POST" })).status, 405);
  assert.equal((await statusRoute(f.db, { binding: "session_changed" })()).status, 409);
  assert.equal((await statusRoute(f.db, { mode: "public" })()).status, 404);
  f.sqlite.exec("UPDATE auth_account_sessions SET revoked=1");
  assert.equal((await get()).status, 409, "a revoked session is never told not_found");
});

test("a dispatched generation is given the disconnect grace period", async () => {
  const kept = [];
  const handle = createAccountGenerationHttp({
    mode: "test",
    studioOrigin: origin,
    configuredModel: "@cf/google/gemma-4-26b-a4b-it",
    ledger: {},
    accountBinding: { authorize: async () => ({ status: "anonymous" }) },
    provider: { run: async () => assert.fail("no dispatch") },
    deliveryDb: { withSession: () => ({}) },
    waitUntil: (work) => kept.push(work),
  });
  const response = await handle(
    new Request(origin + "/api/generate", {
      method: "POST",
      headers: {
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Operation": op,
        "X-Liveward-Account-Ref": ref,
        Cookie: "__Host-liveward_session=" + token,
      },
      body: JSON.stringify({ prompt: "Bakery" }),
    }),
  );
  assert.equal(kept.length, 1);
  assert.deepEqual(await kept[0], await response.json());
});

function tab() {
  const map = new Map();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}
const identity = (accountRef = ref, epoch = 1) => ({
  status: "active",
  epoch,
  accountRef,
  expiresAt: Date.now() + 3_600_000,
});
const known = (state, releaseInSeconds = 0) =>
  Response.json({ status: "known", state, releaseInSeconds });

test("the operation is remembered before sending, without the idea, and forgotten once answered", async () => {
  const storage = tab();
  let atSend = null;
  const recovery = createAttemptRecovery({
    fetchFn: async () => known("finished"),
    getIdentity: () => identity(),
    storage,
  });
  const client = createAccountGenerationClient({
    fetchFn: async () => {
      atSend = [...storage.map.values()].join();
      throw Error("connection lost");
    },
    getIdentity: () => fixed,
    captureEditor: () => "editor",
    isEditorCurrent: () => true,
    mintOperationId: () => op,
    onDispatch: recovery.sent,
  });
  const fixed = identity();
  const result = await client.submit({ kind: "generate", prompt: "Secret bakery idea" });
  assert.equal(result.status, "unknown");
  assert.match(atSend, new RegExp(op));
  assert.doesNotMatch(atSend, /Secret|bakery/);
  recovery.settled(result.status);
  assert.equal(recovery.pending().operationId, op, "an unknown outcome is still open");
  recovery.settled("completed");
  assert.equal(recovery.pending(), null);
  recovery.sent({ operationId: op, accountRef: ref, kind: "refine" });
  assert.equal(recovery.pending(), null, "only Create is recovered");
});

test("a remembered attempt is kept while signed out and dropped for another account", () => {
  const storage = tab();
  let current = identity();
  const recovery = createAttemptRecovery({
    fetchFn: async () => known("finished"),
    getIdentity: () => current,
    storage,
  });
  recovery.sent({ operationId: op, accountRef: ref, kind: "generate" });
  current = null;
  assert.equal(recovery.pending(), null);
  current = identity(ref, 2);
  assert.equal(recovery.pending().operationId, op);
  current = identity(otherRef, 3);
  assert.equal(recovery.pending(), null);
  current = identity(ref, 4);
  assert.equal(recovery.pending(), null, "the other account's visit removed it");
});

test("blocked storage, bad replies and account changes never produce an outcome", async () => {
  const blocked = {
    getItem() {
      throw Error("blocked");
    },
    setItem() {
      throw Error("blocked");
    },
    removeItem() {
      throw Error("blocked");
    },
  };
  const none = createAttemptRecovery({
    fetchFn: async () => assert.fail("nothing to ask about"),
    getIdentity: () => identity(),
    storage: blocked,
  });
  none.sent({ operationId: op, accountRef: ref, kind: "generate" });
  assert.equal((await none.check()).status, "none");
  let current = identity();
  let reply = async () => known("finished");
  const recovery = createAttemptRecovery({
    fetchFn: (...args) => reply(...args),
    getIdentity: () => current,
    storage: tab(),
  });
  recovery.sent({ operationId: op, accountRef: ref, kind: "generate" });
  for (const bad of [
    async () => known("completed"),
    async () => known("finished", -1),
    async () => new Response("<html>", { status: 200 }),
    async () => Response.json({ status: "unknown" }, { status: 503 }),
    async () => {
      throw Error("offline");
    },
  ]) {
    reply = bad;
    assert.equal((await recovery.check()).status, "unavailable");
  }
  reply = async () => {
    current = identity(ref, 2);
    return known("finished");
  };
  assert.equal((await recovery.check()).status, "session_changed");
});

test("an operation the server has not seen is only final after it had time to arrive", () => {
  const check = { status: "known", state: "not_found", releaseInSeconds: 0, sentAt: 1_000 };
  assert.equal(settledAttemptReason(check, 30_000), null);
  assert.equal(settledAttemptReason(check, 61_000), "not-sent");
  assert.equal(settledAttemptReason({ ...check, state: "in_progress" }, 1e9), null);
  assert.equal(settledAttemptReason({ ...check, state: "unconfirmed" }, 1e9), null);
  assert.equal(settledAttemptReason({ status: "unavailable" }), null);
});

const resume = () => {
  const r = dispatch(createProgress(), {
    type: "RESUME",
    attemptId: "resumed-1",
    at: 0,
    briefRecap: "Bakery site",
  });
  assert.equal(r.accepted, true);
  return r;
};

test("after a reload the screen asks, never submits, and settles to what the server says", () => {
  const { state, effects } = resume();
  assert.ok(!effects.some((e) => e.type === "submit-generation"));
  const view = deriveView(state);
  assert.equal(view.heading, "Checking on your website");
  assert.equal(view.submitEnabled, false);
  assert.deepEqual(
    view.actions.map((a) => a.id),
    ["back"],
  );
  for (const [reason, heading, body, counted] of [
    ["reload-generated", "Your draft generated but wasn't saved", /wasn’t saved/, true],
    ["interrupted", "That didn't generate", /interrupted before it finished/, true],
    ["counted", "That didn't generate", /counted against/, true],
    ["not-sent", "That didn't generate", /didn’t count/, false],
  ]) {
    const settled = dispatch(state, { type: "ATTEMPT_SETTLED", reason });
    const after = deriveView(settled.state);
    assert.equal(after.heading, heading);
    assert.match(after.body, body);
    assert.equal(settled.state.counted, counted);
    assert.equal(after.retryBlockedUnreconciled, false);
    assert.deepEqual(
      after.actions.map((a) => a.id),
      ["retry", "back"],
    );
  }
  assert.equal(dispatch(state, { type: "ATTEMPT_SETTLED", reason: "guess" }).accepted, false);
});

test("going back while unresolved keeps Create blocked until the server answers", () => {
  const back = dispatch(resume().state, { type: "BACK" }).state;
  assert.equal(back.status, "idle");
  assert.equal(
    dispatch(back, { type: "SUBMIT", attemptId: "a2", at: 1 }).reason,
    "unconfirmed-do-not-retry",
  );
  const settled = dispatch(back, { type: "ATTEMPT_SETTLED", reason: "reload-generated" });
  assert.equal(settled.state.status, "idle", "the person's place is not taken over");
  assert.equal(dispatch(settled.state, { type: "SUBMIT", attemptId: "a2", at: 1 }).accepted, true);
  // An ordinary pending attempt on this page still offers no way back.
  const live = dispatch(createProgress(), { type: "SUBMIT", attemptId: "a1", at: 0 }).state;
  assert.equal(dispatch(live, { type: "BACK" }).accepted, false);
});

test("a claimed dispatch settles normally inside the window", async () => {
  const f = database();
  assert.equal((await reserveFreeOperation(f.db, reservation)).status, "reserved");
  const claimKey = "claim-key-" + nextOp;
  assert.equal((await claimFreeDispatch(f.db, { ...reservation, claimKey })).status, "claimed");
  assert.equal(
    (await settleFreeDispatch(f.db, { ...reservation, claimKey }, "finished")).status,
    "settled",
  );
});
