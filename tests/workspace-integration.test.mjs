// #60 integration candidate (LW60-NEXT-15): #109's HTTP boundary over #114's
// account-scoped D1 store and #118's section revisions, on local
// Workerd/D1 (Miniflare). Synthetic accounts and sessions only. Nothing is
// mounted in the Worker and no numbered migration is applied: the schema is
// the three candidate fixtures.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { digestToken } from "../src/auth/session.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import worker from "../src/worker.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";

const origin = "https://studio.example.invalid";
const now = 1_800_000_000_000;
const uid = () => crypto.randomUUID();
const TOKENS = {
  a: "A".repeat(43),
  b: "B".repeat(42) + "A",
  ended: "E".repeat(43),
  off: "D".repeat(42) + "A",
};
const revision = (title = "Cafe") => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    { id: "hero", kind: "hero", fields: { title, ctaLabel: "Visit", ctaTarget: "contact" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});

async function localD1(t) {
  const root = await mkdtemp(join(tmpdir(), "liveward-workspace-int-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "workspace-integration",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "workspace-integration" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  await db.batch(
    [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema].map((sql) =>
      db.prepare(sql),
    ),
  );
  for (const [id, active] of [
    ["account-A", 1],
    ["account-B", 1],
    ["disabled", 0],
  ])
    await db
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,?)")
      .bind(id, id, active)
      .run();
  const sessions = [
    ["a", "account-A", now + 60000, 0],
    ["b", "account-B", now + 60000, 0],
    ["ended", "account-A", now + 60000, 1],
    ["off", "disabled", now + 60000, 0],
  ];
  for (const [key, owner, expires, revoked] of sessions)
    await db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
      .bind(await digestToken(TOKENS[key]), owner, expires, revoked)
      .run();
  return db;
}

function client(run, token) {
  return (path, method = "GET", body) =>
    run(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + token,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
}

test("workspace HTTP over account-scoped D1 with section revisions (#109 + #114 + #118)", async (t) => {
  const db = await localD1(t);
  const store = createD1WorkspaceStore(db);
  const revisions = createRevisionStore(db);
  const run = createWorkspaceHttp({ mode: "test", studioOrigin: origin, store, clock: () => now });
  const a = client(run, TOKENS.a);
  const b = client(run, TOKENS.b);
  const ctxA = { sessionDigest: await digestToken(TOKENS.a), now };

  // Create, with a lost acknowledgement replayed: one project, same answer.
  const createOp = uid();
  const created = await a("/api/projects", "POST", {
    operationId: createOp,
    title: "Ember cafe",
    brief: "Hours and menu",
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  assert.deepEqual(
    [project.title, project.inputVersion, project.revisionId],
    ["Ember cafe", 1, null],
  );
  const replay = await a("/api/projects", "POST", {
    operationId: createOp,
    title: "Ember cafe",
    brief: "Hours and menu",
  });
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).project.id, project.id);
  const mismatch = await a("/api/projects", "POST", {
    operationId: createOp,
    title: "Other",
    brief: "Different",
  });
  assert.equal(mismatch.status, 409, "same operation id, different input");
  const listed = await (await a("/api/projects")).json();
  assert.deepEqual(
    listed.projects.map((p) => p.id),
    [project.id],
  );

  // Empty canonical draft through readCurrent.
  const empty = await (await a("/api/projects/" + project.id)).json();
  assert.deepEqual(
    [empty.project.revisionId, empty.project.draftVersion, empty.project.revision],
    [null, 0, null],
  );

  // Brief save: stale version conflicts and keeps the stored brief.
  const save = (op, expectedInputVersion, brief) =>
    a("/api/projects/" + project.id, "PATCH", { operationId: op, expectedInputVersion, brief });
  assert.equal((await save(uid(), 1, "New hours")).status, 200);
  assert.equal((await save(uid(), 1, "Stale tab")).status, 409);
  assert.equal((await (await a("/api/projects/" + project.id)).json()).project.brief, "New hours");

  // Section Apply through #118, then the HTTP read shows the same pointer.
  // Unknown top-level and section keys are discarded before the fingerprint
  // and never stored (Dot's normalization check).
  const applyOp = uid();
  const noisy = revision("Ember");
  noisy.extra = "top";
  noisy.sections[0].note = "section";
  const applied = await revisions.apply({
    ...ctxA,
    projectId: project.id,
    operationId: applyOp,
    baseRevisionId: null,
    draftVersion: 0,
    revision: noisy,
  });
  assert.equal(applied.status, "ok");
  assert.equal(applied.draftVersion, 1);
  const clean = await revisions.apply({
    ...ctxA,
    projectId: project.id,
    operationId: applyOp,
    baseRevisionId: null,
    draftVersion: 0,
    revision: revision("Ember"),
  });
  assert.deepEqual(clean, applied, "a replay without the unknown keys is the same operation");
  const stored = await db
    .prepare("SELECT content FROM workspace_revisions WHERE id = ?")
    .bind(applied.revisionId)
    .first();
  assert.doesNotMatch(stored.content, /extra|note/);
  const read = await (await a("/api/projects/" + project.id)).json();
  assert.equal(read.project.revisionId, applied.revisionId);
  assert.equal(read.project.draftVersion, 1);
  assert.equal(read.project.revision.id, "rev-" + applied.revisionId);
  assert.equal(read.project.revision.sections[0].fields.title, "Ember");
  assert.equal(read.project.inputVersion, 2, "brief version unaffected by Apply");

  // A second Apply then Undo: the old tab's stale view conflicts; a fresh
  // read after Undo reopens exactly the first revision.
  const second = await revisions.apply({
    ...ctxA,
    projectId: project.id,
    operationId: uid(),
    baseRevisionId: applied.revisionId,
    draftVersion: 1,
    revision: revision("Ember cafe & bakery"),
  });
  assert.equal(second.status, "ok");
  const undone = await revisions.undo({
    ...ctxA,
    projectId: project.id,
    operationId: uid(),
    revisionId: second.revisionId,
    draftVersion: second.draftVersion,
  });
  assert.equal(undone.status, "ok");
  const stale = await revisions.apply({
    ...ctxA,
    projectId: project.id,
    operationId: uid(),
    baseRevisionId: applied.revisionId,
    draftVersion: 1,
    revision: revision("Old tab"),
  });
  assert.equal(stale.status, "conflict", "old tab after Apply then Undo");
  const reopened = await (await a("/api/projects/" + project.id)).json();
  assert.equal(reopened.project.revisionId, applied.revisionId);
  assert.equal(reopened.project.draftVersion, undone.draftVersion);
  assert.equal(reopened.project.revision.sections[0].fields.title, "Ember");

  // Owner fence on every read and write: another account sees not_found.
  assert.equal((await b("/api/projects/" + project.id)).status, 404);
  assert.equal(
    (
      await b("/api/projects/" + project.id, "PATCH", {
        operationId: uid(),
        expectedInputVersion: 2,
        brief: "Hijack",
      })
    ).status,
    404,
  );
  assert.deepEqual((await (await b("/api/projects")).json()).projects, []);
  const crossApply = await revisions.apply({
    sessionDigest: await digestToken(TOKENS.b),
    now,
    projectId: project.id,
    operationId: uid(),
    baseRevisionId: reopened.project.revisionId,
    draftVersion: reopened.project.draftVersion,
    revision: revision("Hijack"),
  });
  assert.equal(crossApply.status, "not_found");

  // Ended sessions: revoked, disabled account, expired, unknown.
  for (const token of [TOKENS.ended, TOKENS.off, "Z".repeat(42) + "A"]) {
    const c = client(run, token);
    assert.equal((await c("/api/projects")).status, 401);
    assert.equal((await c("/api/projects/" + project.id)).status, 401);
  }
  const late = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    store,
    clock: () => now + 120000,
  });
  assert.equal((await client(late, TOKENS.a)("/api/projects")).status, 401, "expired");

  // Unavailable reads answer 503 and never fall back.
  const broken = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    store: createD1WorkspaceStore({
      prepare: () => ({ bind: () => ({ all: async () => ({ success: false }) }) }),
      batch: async () => {
        throw Error("down");
      },
    }),
    clock: () => now,
  });
  assert.equal((await client(broken, TOKENS.a)("/api/projects/" + project.id)).status, 503);

  // Off by default, and not mounted: the production Worker has no route.
  const off = createWorkspaceHttp({ mode: "off", studioOrigin: origin, store, clock: () => now });
  assert.equal((await client(off, TOKENS.a)("/api/projects")).status, 404);
  const mounted = await worker.fetch(new Request(origin + "/api/projects"), {}, {});
  assert.notEqual(mounted.status, 200, "no production route serves projects");
  assert.doesNotMatch(await mounted.text(), /"projects"/);
});

// Dot, LW138-RECOVERY-01: a real lost acknowledgement after commit, across
// a session rotation, never regresses the authoritative GET.
test("lost brief acknowledgement survives real local session rotation and cannot regress GET", async (t) => {
  const db = await localD1(t);
  const store = createD1WorkspaceStore(db);
  const revisions = createRevisionStore(db);
  let lose = true;
  const run = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    clock: () => now,
    store: {
      ...store,
      async saveBrief(input) {
        const result = await store.saveBrief(input);
        if (result.status === "ok" && lose) {
          lose = false;
          throw Error("synthetic lost acknowledgement after commit");
        }
        return result;
      },
    },
  });
  const earlier = client(run, TOKENS.a);
  const created = await earlier("/api/projects", "POST", {
    operationId: uid(),
    title: "Ember cafe",
    brief: "Original brief",
  });
  assert.equal(created.status, 201);
  const projectId = (await created.json()).project.id;
  const route = "/api/projects/" + projectId;
  const firstSave = {
    operationId: uid(),
    expectedInputVersion: 1,
    brief: "Spring menu 🍵",
  };
  assert.equal((await earlier(route, "PATCH", firstSave)).status, 503);
  assert.equal((await (await earlier(route)).json()).project.brief, firstSave.brief);

  const newToken = "C".repeat(42) + "A";
  const newDigest = await digestToken(newToken);
  await db.batch([
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(newDigest, "account-A", now + 60000),
    db
      .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
      .bind(await digestToken(TOKENS.a)),
  ]);
  const later = client(run, newToken);
  assert.equal((await earlier(route)).status, 401);
  assert.equal((await (await later(route)).json()).project.brief, firstSave.brief);
  const latest = {
    operationId: uid(),
    expectedInputVersion: 2,
    brief: "Summer menu 🍵",
  };
  assert.equal((await later(route, "PATCH", latest)).status, 200);
  const oldReceipt = await later(route, "PATCH", firstSave);
  assert.equal(oldReceipt.status, 200);
  assert.equal((await oldReceipt.json()).project.inputVersion, 2);
  const applied = await revisions.apply({
    sessionDigest: newDigest,
    now,
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: revision("Summer website"),
  });
  assert.equal(applied.status, "ok");
  const current = (await (await later(route)).json()).project;
  assert.equal(current.inputVersion, 3);
  assert.equal(current.brief, latest.brief);
  assert.equal(current.revisionId, applied.revisionId);
  assert.equal(current.revision.sections[0].fields.title, "Summer website");
});

test("full private HTML saves exact bytes through owner-scoped HTTP and reopens after rotation", async (t) => {
  const db = await localD1(t);
  const store = createD1WorkspaceStore(db);
  const revisionStore = createRevisionStore(db);
  let lose = true;
  const run = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    store,
    revisions: {
      operationStatus: (input) => revisionStore.operationStatus(input),
      async apply(input) {
        const result = await revisionStore.apply(input);
        if (result.status === "ok" && lose) {
          lose = false;
          throw Error("lost document acknowledgement after commit");
        }
        return result;
      },
    },
    clock: () => now,
  });
  const earlier = client(run, TOKENS.a);
  const other = client(run, TOKENS.b);
  const created = await earlier("/api/projects", "POST", {
    operationId: uid(),
    title: "Private cafe",
    brief: "Keep my imported website",
  });
  assert.equal(created.status, 201);
  const route = "/api/projects/" + (await created.json()).project.id;
  const prefix = '<!doctype html><html><body><img src="data:image/png;base64,AA=="><p>';
  const suffix = "</p></body></html>";
  const html = prefix + "界".repeat(160000 - prefix.length - suffix.length) + suffix;
  const first = {
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    document: { documentContractVersion: 1, html },
  };
  const operation = route + "/draft/operations/" + first.operationId;
  assert.deepEqual(await (await earlier(operation)).json(), { status: "not_recorded" });
  assert.equal((await other(operation)).status, 404);
  assert.equal((await earlier(operation, "POST", {})).status, 405);
  assert.equal((await other(route + "/draft", "POST", first)).status, 404);
  assert.equal((await earlier(route + "/draft", "POST", first)).status, 503);
  const initial = (await (await earlier(route)).json()).project;
  assert.equal(initial.revision.html, html);
  assert.equal(initial.draftVersion, 1);
  const originalReceipt = {
    status: "recorded",
    revisionId: initial.revisionId,
    draftVersion: 1,
  };
  assert.deepEqual(await (await earlier(operation)).json(), originalReceipt);
  assert.equal((await other(operation)).status, 404);
  assert.equal((await other(route)).status, 404);

  const newToken = "C".repeat(42) + "A";
  await db.batch([
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(await digestToken(newToken), "account-A", now + 60000),
    db
      .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
      .bind(await digestToken(TOKENS.a)),
  ]);
  const later = client(run, newToken);
  assert.equal((await earlier(route)).status, 401);
  assert.equal((await earlier(route + "/draft", "POST", first)).status, 401);
  assert.equal((await earlier(operation)).status, 401);
  assert.deepEqual(await (await later(operation)).json(), originalReceipt);
  assert.equal((await (await later(route)).json()).project.revision.html, html);

  const second = {
    operationId: uid(),
    baseRevisionId: initial.revisionId,
    draftVersion: 1,
    document: {
      documentContractVersion: 1,
      html: "<html><body>Next draft 🍵</body></html>",
    },
  };
  const result = await later(route + "/draft", "POST", second);
  assert.equal(result.status, 200);
  const receipt = await result.json();
  assert.equal(receipt.draftVersion, 2);
  const replay = await later(route + "/draft", "POST", first);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), {
    revisionId: initial.revisionId,
    draftVersion: 1,
  });
  const stale = { ...first, operationId: uid() };
  assert.equal((await later(route + "/draft", "POST", stale)).status, 409);
  assert.equal(
    (await later(route + "/draft", "POST", { ...second, owner: "account-B" })).status,
    400,
  );
  const oversized = {
    ...second,
    operationId: uid(),
    document: { documentContractVersion: 1, html: html + " " },
  };
  assert.equal((await later(route + "/draft", "POST", oversized)).status, 400);
  const latest = (await (await later(route)).json()).project;
  assert.equal(latest.revisionId, receipt.revisionId);
  assert.equal(latest.revision.html, second.document.html);
  assert.equal(latest.draftVersion, 2);
  assert.deepEqual(await (await later(operation)).json(), originalReceipt);
  assert.equal((await (await later(route)).json()).project.revisionId, receipt.revisionId);

  const off = createWorkspaceHttp({ mode: "off", studioOrigin: origin, store });
  assert.equal((await client(off, newToken)(route + "/draft", "POST", second)).status, 404);
  const mounted = await worker.fetch(new Request(origin + route + "/draft"), {}, {});
  assert.notEqual(mounted.status, 200);
});

test("Studio save controller reconciles lost receipt and reopens exact document in a new session", async (t) => {
  const db = await localD1(t);
  const store = createD1WorkspaceStore(db);
  const revisions = createRevisionStore(db);
  let drop = true;
  const run = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    store,
    revisions,
    clock: () => now,
  });
  const owner = client(run, TOKENS.a);
  const created = await owner("/api/projects", "POST", {
    operationId: uid(),
    title: "Studio fixture",
    brief: "A local test",
  });
  assert.equal(created.status, 201);
  const projectId = (await created.json()).project.id;
  const records = new Map();
  const journal = {
    read: async (key) => records.get(key) ?? null,
    reserve: async (record) => {
      if (records.has(record.projectId)) return false;
      records.set(record.projectId, structuredClone(record));
      return true;
    },
    clear: async (key, operationId) => {
      if (records.get(key)?.operationId !== operationId) return false;
      return records.delete(key);
    },
  };
  const calls = [];
  const makeClient = (token, allow = true) =>
    createStudioSaveClient({
      mode: "test",
      journal,
      allowTransfer: () => allow,
      transport: async (path, init) => {
        calls.push([path, init.method]);
        const response = await run(
          new Request(origin + path, {
            ...init,
            headers: {
              ...init.headers,
              Cookie: "__Host-liveward_session=" + token,
              Origin: origin,
            },
          }),
        );
        if (drop && init.method === "POST") {
          drop = false;
          throw Error("lost acknowledgement");
        }
        return response;
      },
    });
  const html = "<html><body>Studio exact bytes 🍵</body></html>";
  const input = { projectId, baseRevisionId: null, draftVersion: 0, html };
  assert.equal((await makeClient(TOKENS.a, false).save(input)).status, "local_only");
  assert.equal(calls.length, 0);
  const first = makeClient(TOKENS.a);
  const beforeForeign = calls.length;
  assert.equal((await makeClient(TOKENS.b).save(input)).status, "not_found");
  assert.ok(calls.slice(beforeForeign).every(([, method]) => method === "GET"));
  assert.equal((await first.save(input)).status, "outcome_unconfirmed");
  const original = records.get(projectId);
  assert.ok(original.operationId);
  assert.equal(JSON.stringify(original).includes(html), false);
  assert.equal((await first.save(input)).status, "pending_operation");
  assert.equal((await first.replay(projectId, html + " ")).status, "original_draft_required");
  assert.equal((await makeClient(TOKENS.b).check(projectId)).status, "not_found");
  const beforeReplay = calls.length;
  assert.equal((await makeClient(TOKENS.b).replay(projectId, html)).status, "not_found");
  assert.ok(calls.slice(beforeReplay).every(([, method]) => method === "GET"));
  assert.deepEqual(records.get(projectId), original);

  const newToken = "C".repeat(42) + "A";
  await db.batch([
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(await digestToken(newToken), "account-A", now + 60000),
    db
      .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
      .bind(await digestToken(TOKENS.a)),
  ]);
  assert.equal((await first.check(projectId)).status, "session_ended");
  const fresh = makeClient(newToken);
  const count = calls.length;
  const confirmed = await fresh.check(projectId);
  assert.equal(confirmed.status, "confirmed");
  assert.ok(calls.slice(count).every(([, method]) => method === "GET"));
  assert.equal(records.size, 0);
  assert.equal((await fresh.reopen(projectId)).project.revision.html, html);

  // An earlier successful receipt cannot replace a later saved revision.
  drop = true;
  const next = {
    projectId,
    baseRevisionId: confirmed.revisionId,
    draftVersion: confirmed.draftVersion,
    html: "<html><body>Earlier edit</body></html>",
  };
  assert.equal((await fresh.save(next)).status, "outcome_unconfirmed");
  const remote = (await fresh.reopen(projectId)).project;
  const latestHtml = "<html><body>Newer device</body></html>";
  const latest = await client(run, newToken)("/api/projects/" + projectId + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: remote.revisionId,
    draftVersion: remote.draftVersion,
    document: { documentContractVersion: 1, html: latestHtml },
  });
  assert.equal(latest.status, 200);
  assert.equal((await fresh.check(projectId)).status, "newer_revision");
  assert.equal((await fresh.reopen(projectId)).project.revision.html, latestHtml);
  assert.equal(records.size, 0);

  // A newer structured revision also settles the older document operation.
  // It must not be overwritten by a document save without a conversion.
  const docBase = (await fresh.reopen(projectId)).project;
  drop = true;
  assert.equal(
    (
      await fresh.save({
        projectId,
        baseRevisionId: docBase.revisionId,
        draftVersion: docBase.draftVersion,
        html: "<html><body>Pending document</body></html>",
      })
    ).status,
    "outcome_unconfirmed",
  );
  const docHead = (await fresh.reopen(projectId)).project;
  const structured = await revisions.apply({
    sessionDigest: await digestToken(newToken),
    now,
    projectId,
    operationId: uid(),
    baseRevisionId: docHead.revisionId,
    draftVersion: docHead.draftVersion,
    revision: revision("Structured head"),
  });
  assert.equal(structured.status, "ok");
  const check = await fresh.check(projectId);
  assert.deepEqual(check, {
    status: "newer_revision",
    revisionId: structured.revisionId,
    draftVersion: structured.draftVersion,
  });
  assert.equal(records.size, 0);
  assert.equal((await fresh.reopen(projectId)).status, "unsupported_revision");
  // A whole-page Save over a section head is stored as a whole page (#69).
  assert.equal(
    (
      await fresh.save({
        projectId,
        baseRevisionId: structured.revisionId,
        draftVersion: structured.draftVersion,
        html: latestHtml,
      })
    ).status,
    "confirmed",
  );
  assert.equal(records.size, 0);
  const reopened = await fresh.reopen(projectId);
  assert.equal(reopened.status, "ok");
  assert.equal(reopened.project.revision.html, latestHtml);
});

// Dashboard details are negotiated only by the current client: old tabs keep
// their exact summary shape; no public data or other owner's project crosses
// the bound list. These are synthetic D1 rows, not production.
test("dashboard status reads settled publication and saved revisions without document fetch", async (t) => {
  const db = await localD1(t);
  const { workspacePublicationSchema } = await import("../src/workspace/publication.mjs");
  await db.batch(workspacePublicationSchema.map((sql) => db.prepare(sql)));
  const store = createD1WorkspaceStore(db, { dashboardPublication: true });
  const a = { sessionDigest: await digestToken(TOKENS.a), now };
  const b = { sessionDigest: await digestToken(TOKENS.b), now };
  const ids = {};
  for (const [name, context] of [
    ["Private", a],
    ["Published", a],
    ["Unpublished", a],
    ["Pending", a],
    ["Other account", b],
  ]) {
    const result = await store.create({
      ...context,
      operationId: uid(),
      title: name,
      brief: "synthetic",
    });
    assert.equal(result.status, "ok");
    ids[name] = result.project.id;
  }
  for (const [name, epoch, servedEpoch, same] of [
    ["Published", 1, 1, true],
    ["Unpublished", 1, 1, false],
    ["Pending", 2, 1, true],
    ["Other account", 1, 1, true],
  ]) {
    const saved = uid();
    await db
      .prepare("UPDATE workspace_projects SET revision_id=?,draft_version=1 WHERE id=?")
      .bind(saved, ids[name])
      .run();
    await db
      .prepare(
        `INSERT INTO publications
      (project_id,site_id,epoch,desired_revision,confirmed_epoch,confirmed_revision,confirmed_state,served_epoch,served_revision,served_state,served_at)
      VALUES(?,?,?,?,?,?,'live',?,?,'live',?)`,
      )
      .bind(
        ids[name],
        name.toLowerCase().replaceAll(" ", "-"),
        epoch,
        saved,
        servedEpoch,
        same ? saved : uid(),
        servedEpoch,
        same ? saved : uid(),
        now,
      )
      .run();
  }
  const run = createWorkspaceHttp({ mode: "test", studioOrigin: origin, store, clock: () => now });
  const list = async (token, dashboard) =>
    (
      await run(
        new Request(origin + "/api/projects", {
          headers: {
            Cookie: "__Host-liveward_session=" + token,
            Origin: origin,
            ...(dashboard ? { Accept: "application/vnd.liveward.dashboard+json" } : {}),
          },
        }),
      )
    ).json();
  const legacy = await list(TOKENS.a, false);
  assert.equal(legacy.projects.length, 4);
  assert.ok(legacy.projects.every((p) => !("publicationState" in p)));
  const detailed = await list(TOKENS.a, true);
  assert.deepEqual(
    Object.fromEntries(detailed.projects.map((p) => [p.title, p.publicationState])),
    {
      Private: "private",
      Published: "published",
      Unpublished: "unpublished_changes",
      Pending: "unconfirmed",
    },
  );
  assert.deepEqual(
    (await list(TOKENS.b, true)).projects.map((p) => p.title),
    ["Other account"],
  );
  assert.ok(detailed.projects.every((p) => !("brief" in p) && !("html" in p)));
  const client = createStudioSaveClient({
    mode: "test",
    transport: (path, init) =>
      run(
        new Request(origin + path, {
          ...init,
          headers: {
            ...init.headers,
            Cookie: "__Host-liveward_session=" + TOKENS.a,
            Origin: origin,
          },
        }),
      ),
  });
  assert.equal((await client.list({ dashboard: true })).status, "ok");
  assert.equal((await client.list()).status, "ok");
});
