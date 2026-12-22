// Actual Worker fetch dispatch, local canonical D1 fixture and mock provider.
// This cannot mount production, apply migrations or exercise the real Studio.
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { Miniflare } from "miniflare";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createAccountGenerationClient } from "../public/account-generation-client.mjs";
import { createAccountQuotaClient } from "../public/account-quota-client.mjs";
import { loadWorkspaceMountFlag } from "../public/studio-config-client.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

const origin = "https://studio.example.invalid";
const html =
  "<html><head><title>Private draft</title></head><body><h1>Private draft</h1></body></html>";
const moduleGraph = {};
async function addModule(path) {
  if (moduleGraph[path]) return;
  const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
  moduleGraph[path] = { type: "esm", contents: source };
  for (const match of source.matchAll(/(?:from\s*|import\s*)["'](\.[^"']+)["']/g))
    await addModule(posix.normalize(posix.join(posix.dirname(path), match[1])));
}
await addModule("src/worker.mjs");
await addModule("src/free-route-ledger.mjs");
await addModule("src/free-quota-projection.mjs");
const schemaSql = await readFile(
  new URL("../tests/fixtures/canonical-free-account-usage.sql", import.meta.url),
  "utf8",
);
const canonicalSchema = [];
let pending = "",
  trigger = false;
for (const line of schemaSql.split("\n")) {
  const sql = line.replace(/--.*$/, "");
  if (!sql.trim()) continue;
  pending += sql + "\n";
  if (/^\s*CREATE TRIGGER/i.test(sql)) trigger = true;
  if (trigger ? /^\s*END;\s*$/i.test(sql) : /;\s*$/.test(sql)) {
    canonicalSchema.push(pending.trim());
    pending = "";
    trigger = false;
  }
}
assert.equal(pending, "");
const root = await mkdtemp(join(tmpdir(), "lw-account-worker-"));
const mf = new Miniflare({
  resourcePersistencePath: join(root, "data"),
  unsafeDevRegistryPath: join(root, "registry"),
  workers: [
    {
      config: {
        name: "lw-account-worker",
        compatibilityDate: "2026-03-24",
        env: {
          DB: { type: "d1", id: "lw-account-worker" },
          WORKSPACE_MOUNT_ENABLED: { type: "json", value: "true" },
          PILOT_TOKEN: { type: "json", value: "fixture-pilot-bearer-not-a-real-secret" },
        },
        manifest: {
          mainModule: "entry.mjs",
          modules: {
            ...moduleGraph,
            "entry.mjs": {
              type: "esm",
              contents: `
import worker,{createAccountWorkspaceCandidateWorker} from "./src/worker.mjs";
import {makeFreeLedgerForRequest} from "./src/free-route-ledger.mjs";
import {readFreeQuota} from "./src/free-quota-projection.mjs";
const candidate=createAccountWorkspaceCandidateWorker({
  mode:"test",studioOrigin:${JSON.stringify(origin)},key:new Uint8Array(32).fill(9),
  ledgerForRequest:makeFreeLedgerForRequest,
  readQuota:readFreeQuota,
  provider:{async run(){return {choices:[{finish_reason:"stop",message:{content:${JSON.stringify(html)}}}],usage:{prompt_tokens:100,completion_tokens:100}}}}
});
export default {fetch(req,env,ctx){
  // Only this local fixture can choose the untouched default export.
  return req.headers.get("X-Fixture-Default")==="1"?worker.fetch(req,env,ctx):candidate.fetch(req,env,ctx);
}};
`,
            },
          },
        },
      },
    },
  ],
  cf: false,
});
try {
  // Same actual Worker and exact env: explicit local candidate may advertise
  // the presentation flag, default export remains false and cannot opt in.
  const config = await mf.dispatchFetch(origin + "/api/studio/config");
  assert.equal(config.status, 200);
  assert.equal(config.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(await config.json(), { workspaceMountEnabled: true });
  const inert = await mf.dispatchFetch(origin + "/api/studio/config", {
    headers: { "X-Fixture-Default": "1" },
  });
  assert.equal(inert.status, 200);
  assert.deepEqual(await inert.json(), { workspaceMountEnabled: false });
  const spoof = await mf.dispatchFetch(origin + "/api/studio/config?workspaceMountEnabled=true");
  assert.equal(spoof.status, 403);
  assert.deepEqual(await spoof.json(), { workspaceMountEnabled: false });
  console.log(
    "PASS actual Worker config: local opt-in, default inert even with env true, query override refused",
  );
  const fetchFlag = (useDefault) =>
    loadWorkspaceMountFlag({
      fetchFn: (path, init) => {
        assert.equal(path, "/api/studio/config");
        assert.equal(init.credentials, "omit");
        const headers = new Headers(init.headers);
        assert.equal(headers.has("Authorization"), false);
        assert.equal(headers.has("Cookie"), false);
        if (useDefault) headers.set("X-Fixture-Default", "1");
        return mf.dispatchFetch(origin + path, { method: init.method, headers });
      },
    });
  assert.equal(await fetchFlag(false), true);
  assert.equal(await fetchFlag(true), false);
  console.log(
    "PASS standalone Studio config client uses real default/candidate Worker response, no credential or override",
  );
  const db = await mf.getD1Database("DB");
  await db.batch(
    [
      ...googleAccountSchema,
      ...publicOAuthSchema,
      ...publicCallbackSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
      "CREATE TABLE generation_quota(day TEXT PRIMARY KEY, count INTEGER NOT NULL)",
      ...canonicalSchema,
    ].map((sql) => db.prepare(sql)),
  );
  async function seed(n) {
    const token = Buffer.alloc(32, n).toString("base64url"),
      accountId = crypto.randomUUID(),
      digest = await digestToken(token),
      now = Date.now(),
      state = "fixture-state-" + n;
    await db.batch([
      db
        .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
        .bind(accountId, "https://accounts.google.com", "fixture-" + n),
      db
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
        .bind(digest, accountId, now + 600000),
      db
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
        .bind(state, "intent-" + n, "proof-" + n, "browser-" + n, "", "", now, now + 60000),
      db.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").bind(state, digest),
    ]);
    return { token, accountId, state, digest };
  }
  const A = await seed(1),
    B = await seed(2);
  const request = (identity, path, { method = "GET", ref, body, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (identity) h.set("Cookie", "__Host-liveward_session=" + identity.token);
    if (ref) h.set("X-Liveward-Account-Ref", ref);
    if (method !== "GET") {
      h.set("Origin", origin);
      h.set("Sec-Fetch-Site", "same-origin");
      h.set("Content-Type", "application/json");
      h.set("X-Liveward-Mutation", "1");
    }
    return mf.dispatchFetch(origin + path, {
      method,
      headers: h,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  const bind = async (identity) => {
    const response = await request(identity, "/api/workspace/account-binding");
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.status, "authenticated");
    assert.doesNotMatch(JSON.stringify(value), new RegExp(identity.accountId));
    return value.accountRef;
  };
  const aRef = await bind(A),
    bRef = await bind(B);
  assert.notEqual(aRef, bRef);
  const quota = (identity, ref, headers = {}) =>
    request(identity, "/api/workspace/quota", { ref, headers });
  assert.equal((await quota(null, aRef)).status, 401);
  assert.equal((await quota(B, aRef)).status, 409);
  assert.equal(
    (await quota(A, aRef, { Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret" }))
      .status,
    403,
  );
  const initialQuota = await quota(A, aRef);
  assert.equal(initialQuota.status, 200);
  const initial = await initialQuota.json();
  assert.deepEqual(
    [
      initial.generateRemaining,
      initial.refineRemaining,
      initial.sharedAttemptsRemaining,
      initial.inFlight,
    ],
    [2, 3, 25, false],
  );
  const draft = async (identity, ref, stream = false, extra = {}) => {
    const response = await request(identity, "/api/generate", {
      method: "POST",
      ref,
      body: { prompt: "Build private draft", ...(stream ? { html } : {}) },
      headers: {
        "X-Liveward-Operation": crypto.randomUUID(),
        Accept: stream ? "application/x-ndjson" : "application/json",
        ...extra,
      },
    });
    return response.headers.get("Content-Type")?.startsWith("application/x-ndjson")
      ? JSON.parse((await response.text()).trim())
      : { status: response.status, data: await response.json() };
  };
  assert.equal((await draft(null, aRef)).status, 401);
  assert.equal((await draft(B, aRef, true)).status, 401);
  assert.equal(
    (
      await draft(A, aRef, false, {
        Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret",
      })
    ).status,
    403,
  );
  assert.equal((await draft(A, aRef, false, { "X-Fixture-Default": "1" })).status, 401);
  assert.equal(
    (
      await request(A, "/api/publish", {
        method: "POST",
        ref: aRef,
        body: {},
        headers: { Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret" },
      })
    ).status,
    404,
  );
  assert.equal((await request(A, "/api/projects/not-a-project", { ref: aRef })).status, 404);
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS count FROM account_operations").first()).count,
    0,
  );
  const generated = await draft(A, aRef);
  assert.equal(generated.status, 200);
  assert.match(generated.data.html, /Private draft/);
  const streamed = await draft(A, aRef, true);
  assert.equal(streamed.status, 200);
  assert.equal(streamed.data.html, generated.data.html);
  const counts = (
    await db
      .prepare("SELECT account_id AS owner,kind,state,units FROM account_operations ORDER BY kind")
      .all()
  ).results;
  assert.deepEqual(
    counts.map(({ owner, kind, state }) => ({ owner, kind, state })),
    [
      { owner: A.accountId, kind: "generation", state: "finished" },
      { owner: A.accountId, kind: "refine", state: "finished" },
    ],
  );
  const shared = (await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all())
    .results;
  assert.deepEqual(
    shared.map((x) => x.count),
    [counts.reduce((sum, row) => sum + row.units, 0), 2],
  );
  const balanceA = await (await quota(A, aRef)).json();
  const balanceB = await (await quota(B, bRef)).json();
  assert.deepEqual(
    [balanceA.generateRemaining, balanceA.refineRemaining, balanceA.sharedAttemptsRemaining],
    [1, 2, 23],
  );
  assert.deepEqual(
    [balanceB.generateRemaining, balanceB.refineRemaining, balanceB.sharedAttemptsRemaining],
    [2, 3, 23],
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS count FROM account_operations").first()).count,
    2,
  );
  assert(!Object.hasOwn(balanceA, "sessionDigest") && !Object.hasOwn(balanceA, "accountId"));
  // A's two rows survive an incomplete restore; the plausible-looking
  // shared totals are lower. B has no personal history to reveal the gap.
  const replaceShared = (row, value) =>
    db.prepare("UPDATE generation_quota SET count=? WHERE day=?").bind(value, row.day);
  await db.batch(shared.map((row) => replaceShared(row, 1)));
  const frozenUsage = (
    await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
  ).results;
  const frozenShared = (
    await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all()
  ).results;
  const unknownQuota = await quota(B, bRef);
  assert.equal(unknownQuota.status, 503);
  assert.deepEqual(await unknownQuota.json(), { status: "unknown", known: false });
  assert.deepEqual(await draft(B, bRef), { status: 503, data: { status: "unknown" } });
  assert.deepEqual(
    (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()).results,
    frozenUsage,
  );
  assert.deepEqual(
    (await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all()).results,
    frozenShared,
  );
  await db.batch(shared.map((row) => replaceShared(row, row.count)));
  assert.equal((await quota(B, bRef)).status, 200);
  console.log(
    "PASS cross-account incomplete restore: display unknown, no admission or shared debit",
  );
  const blocked = async (who, ref, stream, status, data) => {
    const beforeOps = (
      await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
    ).results;
    const beforeShared = (
      await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all()
    ).results;
    const got = await draft(who, ref, stream);
    assert.equal(got.status, status);
    assert.deepEqual(got.data, data);
    assert.deepEqual(
      (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all())
        .results,
      beforeOps,
    );
    assert.deepEqual(
      (await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all()).results,
      beforeShared,
    );
  };
  assert.equal((await draft(A, aRef)).status, 200);
  await blocked(A, aRef, false, 429, { status: "limit", reason: "personal_generate" });
  // A's Generate limit must not close the separate whole-site Refine bucket.
  assert.equal((await draft(A, aRef, true)).status, 200);
  assert.equal((await draft(A, aRef, true)).status, 200);
  await blocked(A, aRef, true, 429, { status: "limit", reason: "personal_refine" });

  const healthy = (await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all())
    .results;
  const day = healthy.find((row) => !row.day.startsWith("!neurons:"));
  const compute = healthy.find((row) => row.day.startsWith("!neurons:"));
  // Corrupt restored values are not a confirmed limit or authorization.
  // Use SQL literals to preserve SQLite's stored type in the fixture.
  for (const row of [day, compute]) {
    for (const literal of ["5.5", "'invalid-counter'", "9007199254740992"]) {
      await db
        .prepare("UPDATE generation_quota SET count=" + literal + " WHERE day=?")
        .bind(row.day)
        .run();
      const unreadable = await quota(B, bRef);
      assert.equal(unreadable.status, 503);
      assert.deepEqual(await unreadable.json(), { status: "unknown", known: false });
      await blocked(B, bRef, false, 503, { status: "unknown" });
      await replaceShared(row, row.count).run();
    }
  }
  console.log("PASS six malformed restored-counter cases: no quota reason, no dispatch, no debit");
  await db.batch([replaceShared(day, 25), replaceShared(compute, Math.max(25, compute.count))]);
  await blocked(B, bRef, false, 429, { status: "limit", reason: "shared_attempts" });
  await db.batch([replaceShared(day, day.count), replaceShared(compute, 9999)]);
  await blocked(B, bRef, false, 429, { status: "limit", reason: "shared_compute" });
  await db.batch(healthy.map((row) => replaceShared(row, row.count)));

  // An earlier unresolved mock attempt stays active across windows and takes
  // priority over personal exhaustion. It exposes no receipt, reset or counts.
  const priorDay = await db.prepare("SELECT date('now','-1 day') AS d").first("d");
  const oldTime = Date.now() - 86400000;
  await db
    .prepare(
      `INSERT INTO account_operations(account_id,op_key,receipt,kind,day,fingerprint,units,plan,state,created_at,updated_at,dispatch_key)
    VALUES (?,?,?,'generation',?, ?,25,'free','unknown',?,?,?)`,
    )
    .bind(
      A.accountId,
      crypto.randomUUID(),
      crypto.randomUUID(),
      priorDay,
      "f".repeat(64),
      oldTime,
      oldTime,
      crypto.randomUUID(),
    )
    .run();
  await blocked(A, aRef, true, 409, { status: "active" });
  await db.batch([replaceShared(day, 1), replaceShared(compute, 1)]);
  await blocked(A, aRef, true, 503, { status: "unknown" });
  await db.batch(healthy.map((row) => replaceShared(row, row.count)));
  console.log(
    "PASS typed Free refusal: personal Generate, personal Refine, shared attempts, shared compute, active, and unknown; no refusal debit",
  );
  const create = await request(A, "/api/projects", {
    method: "POST",
    ref: aRef,
    body: { operationId: crypto.randomUUID(), title: "Private draft", brief: "Fixture" },
  });
  assert.equal(create.status, 201);
  const { project } = await create.json();
  const path = "/api/projects/" + project.id;
  const receiptId = crypto.randomUUID();
  const save = async (baseRevisionId, draftVersion, content, operationId = crypto.randomUUID()) =>
    request(A, path + "/draft", {
      method: "POST",
      ref: aRef,
      body: {
        operationId,
        baseRevisionId,
        draftVersion,
        document: { documentContractVersion: 1, html: content },
      },
    });
  const first = await save(null, 0, generated.data.html, receiptId);
  assert.equal(first.status, 200);
  const rev = await first.json();
  const receipt = await request(A, path + "/draft/operations/" + receiptId, { ref: aRef });
  assert.equal(receipt.status, 200);
  assert.deepEqual(await receipt.json(), { status: "recorded", ...rev });
  const read = await request(A, path, { ref: aRef });
  assert.equal(read.status, 200);
  const reopened = (await read.json()).project;
  assert.equal(reopened.revisionId, rev.revisionId);
  assert.equal(reopened.revision.html, generated.data.html);
  const next = await save(
    rev.revisionId,
    rev.draftVersion,
    "<html><body>Edited after reopen</body></html>",
  );
  assert.equal(next.status, 200);
  const second = await next.json();
  assert.equal(second.draftVersion, 2);
  const history = await request(A, path + "/history", { ref: aRef });
  assert.equal(history.status, 200);
  assert.deepEqual(
    new Set((await history.json()).revisions.map((r) => r.revisionId)),
    new Set([rev.revisionId, second.revisionId]),
  );
  assert.equal((await request(B, path, { ref: aRef })).status, 409);
  assert.equal((await request(B, path, { ref: bRef })).status, 404);
  // Run the actual standalone Studio transport against the real mounted
  // Worker and canonical D1, not a synthetic response adapter. This still
  // does not mount the real Studio editor.
  const publicBinding = await (await request(B, "/api/workspace/account-binding")).json();
  let clientIdentity = {
    status: "active",
    epoch: 1,
    accountRef: bRef,
    expiresAt: Date.parse(publicBinding.expiresAt),
  };
  let editorEpoch = 1,
    calls = 0,
    hold = false,
    signal,
    release;
  const reached = new Promise((resolve) => {
    signal = resolve;
  });
  const waitForRelease = new Promise((resolve) => {
    release = resolve;
  });
  const generationClient = createAccountGenerationClient({
    getIdentity: () => clientIdentity,
    captureEditor: () => editorEpoch,
    isEditorCurrent: (epoch) => epoch === editorEpoch,
    fetchFn: async (endpoint, init) => {
      calls++;
      assert.equal(endpoint, "/api/generate");
      const headers = new Headers(init.headers);
      assert.equal(headers.has("Authorization"), false);
      headers.set("Cookie", "__Host-liveward_session=" + B.token);
      headers.set("Origin", origin);
      headers.set("Sec-Fetch-Site", "same-origin");
      const response = await mf.dispatchFetch(origin + endpoint, {
        method: init.method,
        headers,
        body: init.body,
      });
      if (hold) {
        signal();
        await waitForRelease;
      }
      return response;
    },
  });
  const clientGenerated = await generationClient.submit(
    { kind: "generate", prompt: "Build private draft" },
    { stream: false },
  );
  assert.equal(clientGenerated.status, "completed");
  assert.equal(clientGenerated.canApply(), true);
  const clientRefined = await generationClient.submit({
    kind: "refine",
    prompt: "Refine private draft",
    html: clientGenerated.html,
  });
  assert.equal(clientRefined.status, "completed");
  assert.equal(clientRefined.canApply(), true);
  assert.equal(clientGenerated.canApply(), false);
  hold = true;
  const late = generationClient.submit(
    { kind: "generate", prompt: "Build private draft" },
    { stream: false },
  );
  await reached;
  editorEpoch++;
  // The actual Worker already settled; stopping the wait cannot undo that charge.
  assert.equal(generationClient.stopWaiting(), true);
  assert.deepEqual(await late, { status: "unknown" });
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(generationClient.stopWaiting(), false);
  assert.equal(calls, 3);
  assert.equal(clientRefined.canApply(), false);
  const bQuota = await (await quota(B, bRef)).json();
  assert.equal(bQuota.generateRemaining, 0);
  assert.equal(bQuota.refineRemaining, 2);
  const quotaBeforeOps = (
    await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
  ).results;
  const quotaBeforeShared = (await db.prepare("SELECT * FROM generation_quota ORDER BY day").all())
    .results;
  let quotaIdentity = clientIdentity,
    quotaHeld = false,
    quotaCalls = 0,
    quotaSignal,
    quotaRelease;
  const quotaReached = new Promise((resolve) => {
    quotaSignal = resolve;
  });
  const quotaProceed = new Promise((resolve) => {
    quotaRelease = resolve;
  });
  const quotaClient = createAccountQuotaClient({
    // Exercise stable slow device clock against the actual correlated D1 read.
    clock: () => Date.now() - 500,
    getIdentity: () => quotaIdentity,
    fetchFn: async (endpoint, init) => {
      quotaCalls++;
      assert.equal(endpoint, "/api/workspace/quota");
      assert.equal(init.method, "GET");
      const headers = new Headers(init.headers);
      assert.equal(headers.has("Authorization"), false);
      assert.equal(headers.has("X-Liveward-Mutation"), false);
      assert.match(headers.get("X-Liveward-Quota-Request"), /^[0-9a-f-]{36}$/);
      headers.set("Cookie", "__Host-liveward_session=" + B.token);
      headers.set("Sec-Fetch-Site", "same-origin");
      const response = await mf.dispatchFetch(origin + endpoint, { method: init.method, headers });
      if (quotaHeld) {
        quotaSignal();
        await quotaProceed;
      }
      return response;
    },
  });
  assert.deepEqual(await quotaClient.refresh(), { status: "updated" });
  const view = quotaClient.readView();
  assert.deepEqual(
    [
      view.generateCap,
      view.generateRemaining,
      view.refineCap,
      view.refineRemaining,
      view.sharedAttemptsRemaining,
      view.guestGenerationEnabled,
    ],
    [2, 0, 3, 2, bQuota.sharedAttemptsRemaining, false],
  );
  assert.equal(Object.hasOwn(view, "canGenerate"), false);
  quotaHeld = true;
  const lateQuota = quotaClient.refresh();
  await quotaReached;
  quotaIdentity = { ...quotaIdentity, accountRef: aRef, epoch: 2 };
  quotaRelease();
  assert.deepEqual(await lateQuota, { status: "session_changed" });
  assert.deepEqual(quotaClient.readView(), { status: "unknown", known: false });
  quotaHeld = false;
  assert.deepEqual(await quotaClient.refresh(), { status: "session_changed" });
  assert.deepEqual(quotaClient.readView(), { status: "unknown", known: false });
  assert.equal(quotaCalls, 3);
  assert.deepEqual(
    (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()).results,
    quotaBeforeOps,
  );
  assert.deepEqual(
    (await db.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results,
    quotaBeforeShared,
  );
  console.log(
    "PASS standalone quota client: stable slow device clock, exact independent counters, stale read discarded, cookie/ref mismatch refused, no writes or debit",
  );

  hold = false;
  assert.deepEqual(
    await generationClient.submit({ kind: "generate", prompt: "Build private draft" }),
    { status: "limit", reason: "personal_generate" },
  );
  assert.equal(calls, 4);
  clientIdentity = {
    status: "active",
    epoch: 2,
    accountRef: aRef,
    expiresAt: clientIdentity.expiresAt,
  };
  assert.deepEqual(
    await generationClient.submit({ kind: "generate", prompt: "Build private draft" }),
    { status: "session_changed" },
  );
  assert.equal(calls, 5);
  assert.equal(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM account_operations WHERE account_id=?")
        .bind(B.accountId)
        .first()
    ).n,
    3,
  );
  console.log(
    "PASS standalone account generation transport: actual JSON/NDJSON, stop waiting after settlement and editor change, typed limit, mismatched cookie/ref refusal, exactly three charges",
  );
  await db
    .prepare("UPDATE public_oauth_flows SET phase=3 WHERE state_digest=?")
    .bind(A.state)
    .run();
  assert.equal((await request(A, path, { ref: aRef })).status, 401);
  assert.equal((await draft(A, aRef)).status, 401);
  const invalidQuota = await quota(A, aRef);
  assert.equal(invalidQuota.status, 401);
  assert.equal((await invalidQuota.json()).known, false);
  // Model an identity becoming invalid after the HTTP preflight returned the
  // previously verified owner. Every bound SQL actor must still fail closed.
  const staleContext = { sessionDigest: A.digest, now: Date.now(), projectId: project.id };
  const staleStore = createD1WorkspaceStore(db, { expectedAccountId: A.accountId });
  const staleRevisions = createRevisionStore(db, { expectedAccountId: A.accountId });
  assert.deepEqual(await staleStore.readCurrent(staleContext), { status: "session_ended" });
  assert.deepEqual(await staleRevisions.history(staleContext), { status: "session_ended" });
  await db
    .prepare("UPDATE auth_accounts SET issuer=? WHERE id=?")
    .bind("https://example.invalid", B.accountId)
    .run();
  const wrongIssuer = createD1WorkspaceStore(db, { expectedAccountId: B.accountId });
  assert.deepEqual(await wrongIssuer.list({ sessionDigest: B.digest, now: Date.now() }), {
    status: "session_ended",
  });
  console.log(
    "PASS mounted actual Worker candidate: auth, no bearer/guest/publishing bypass, JSON/NDJSON, D1 Save/reopen/edit/History, account isolation and quota projection transport; canonical D1 fixture with mock provider only",
  );
} finally {
  await mf.dispose();
  await rm(root, { recursive: true, force: true });
}
