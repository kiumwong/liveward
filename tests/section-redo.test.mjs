// #69 Redo (no migration): server fold + bound HTTP + adapter/view.
// Synthetic accounts/sessions only; no inference, no network.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { sectionControlsView, renderSectionPanel } from "../public/section-view.mjs";
import { createSectionTransport } from "../public/studio-host-bridge.mjs";

const origin = "https://studio.example.invalid";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const uid = () => crypto.randomUUID();
const base = (title = "Corner Cafe") => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title, body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});

async function fixture(t, sectionEditing = true) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [
    ...googleAccountSchema,
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...workspaceSchema,
    ...sectionRevisionSchema,
  ])
    sql.exec(statement);
  const db = {
    withSession() {
      return {
        prepare(statement) {
          return {
            bind(...args) {
              const bound = db.prepare(statement).bind(...args);
              return { all: async () => bound.run() };
            },
          };
        },
      };
    },
    prepare(statement) {
      return {
        bind(...args) {
          const run = () => {
            const params = Object.fromEntries(args.map((v, i) => [String(i + 1), v]));
            const stmt = sql.prepare(statement);
            const results = stmt.columns().length ? stmt.all(params) : (stmt.run(params), []);
            return { success: true, results };
          };
          return { run, first: async () => run().results[0] ?? null, all: async () => run() };
        },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map((s) => s.run());
        sql.exec("COMMIT");
        return results;
      } catch (cause) {
        sql.exec("ROLLBACK");
        throw cause;
      }
    },
  };
  const a = uid();
  const now = Date.now();
  sql
    .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
    .run(a, "https://accounts.google.com", a);
  const digest = await digestToken(token(1));
  sql.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(digest, a, now + 60000);
  sql
    .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
    .run("state-1", "challenge-1", "proof-1", "browser-1", "", "", now - 1000, now + 1000);
  sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run("state-1", digest);
  const handle = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db,
    key: new Uint8Array(32).fill(7),
    clock: () => now,
    sectionEditing,
  });
  const request = (ref, path, method = "GET", body) =>
    handle(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: `__Host-liveward_session=${token(1)}`,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...(ref === undefined ? {} : { "X-Liveward-Account-Ref": ref }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const ref = (await (await request(undefined, "/api/workspace/account-binding")).json())
    .accountRef;
  const created = await request(ref, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  assert.equal(created.status, 201);
  const projectId = (await created.json()).project.id;
  const store = createRevisionStore(db, { expectedAccountId: a });
  const ctx = { sessionDigest: digest, now };
  const first = await store.apply({
    ...ctx,
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: base(),
  });
  assert.equal(first.status, "ok");
  const path = "/api/projects/" + projectId;
  const call = async (route, method, body) => {
    const res = await request(ref, path + route, method, body);
    return { status: res.status, body: await res.json() };
  };
  const pointer = () => ({
    ...sql
      .prepare("SELECT revision_id, draft_version FROM workspace_projects WHERE id=?")
      .get(projectId),
  });
  const count = () =>
    sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(projectId)
      .n;
  return {
    sql,
    db,
    now,
    a,
    digest,
    ctx,
    store,
    projectId,
    path,
    first: first.revisionId,
    call,
    pointer,
    count,
    request,
    ref,
  };
}

test("bound HTTP redo: new head copies undone, replay, Check, nothing vs conflict", async (t) => {
  const f = await fixture(t);
  const A = f.first;
  const applied = await f.call("/draft/section", "POST", {
    operationId: uid(),
    baseRevisionId: A,
    draftVersion: 1,
    sectionId: "hero",
    changes: { title: "New heading" },
  });
  const B = applied.body.revisionId;
  // No undo yet: nothing_to_redo, distinct from conflict, no write.
  const early = await f.call("/draft/redo", "POST", {
    operationId: uid(),
    revisionId: B,
    draftVersion: 2,
    targetRevisionId: A,
  });
  assert.deepEqual([early.status, early.body], [409, { error: "nothing_to_redo" }]);
  assert.deepEqual(f.pointer(), { revision_id: B, draft_version: 2 });

  const undone = await f.call("/draft/undo", "POST", {
    operationId: uid(),
    revisionId: B,
    draftVersion: 2,
  });
  assert.deepEqual([undone.status, undone.body], [200, { revisionId: A, draftVersion: 3 }]);
  // Stale CAS is conflict even though the target is redoable.
  const stale = await f.call("/draft/redo", "POST", {
    operationId: uid(),
    revisionId: A,
    draftVersion: 2,
    targetRevisionId: B,
  });
  assert.deepEqual([stale.status, stale.body], [409, { error: "conflict" }]);
  // Invented target at the current CAS is nothing_to_redo.
  const invented = await f.call("/draft/redo", "POST", {
    operationId: uid(),
    revisionId: A,
    draftVersion: 3,
    targetRevisionId: uid(),
  });
  assert.deepEqual([invented.status, invented.body], [409, { error: "nothing_to_redo" }]);
  assert.equal(f.count(), 2);

  const redo = { operationId: uid(), revisionId: A, draftVersion: 3, targetRevisionId: B };
  const redone = await f.call("/draft/redo", "POST", redo);
  assert.equal(redone.status, 200);
  assert.equal(redone.body.draftVersion, 4);
  assert.notEqual(redone.body.revisionId, B); // new head, not the target
  assert.notEqual(redone.body.revisionId, A);
  assert.equal(f.count(), 3);
  const read = (await f.call("", "GET")).body.project;
  assert.equal(read.revision.sections[0].fields.title, "New heading");
  // Replay returns the stored receipt; Check finds it (stored as apply).
  assert.deepEqual(await f.call("/draft/redo", "POST", redo), redone);
  assert.equal(f.count(), 3);
  assert.deepEqual((await f.call("/draft/operations/" + redo.operationId, "GET")).body, {
    status: "recorded",
    revisionId: redone.body.revisionId,
    draftVersion: 4,
  });
  const kinds = f.sql
    .prepare("SELECT kind FROM workspace_draft_operations ORDER BY committed_version")
    .all()
    .map((r) => r.kind);
  assert.deepEqual(kinds, ["apply", "apply", "undo", "apply"]); // no 'redo' kind, no migration
});

test("redo route is 404 with the section signal off", async (t) => {
  const f = await fixture(t, false);
  const res = await f.call("/draft/redo", "POST", {
    operationId: uid(),
    revisionId: f.first,
    draftVersion: 1,
    targetRevisionId: f.first,
  });
  assert.deepEqual([res.status, res.body], [404, { error: "not_found" }]);
  assert.equal(f.count(), 1);
});

test("store redo: multi-undo/redo, ordinary apply clears, document copy", async (t) => {
  const f = await fixture(t);
  const { store, ctx, projectId } = f;
  const apply = (baseRevisionId, draftVersion, title) =>
    store.apply({
      ...ctx,
      projectId,
      operationId: uid(),
      baseRevisionId,
      draftVersion,
      revision: base(title),
    });
  const A = f.first;
  const B = (await apply(A, 1, "B")).revisionId;
  const C = (await apply(B, 2, "C")).revisionId;
  await store.undo({ ...ctx, projectId, operationId: uid(), revisionId: C, draftVersion: 3 });
  await store.undo({ ...ctx, projectId, operationId: uid(), revisionId: B, draftVersion: 4 });
  // Wrong stack top (C before B) is nothing_to_redo.
  assert.equal(
    (
      await store.redo({
        ...ctx,
        projectId,
        operationId: uid(),
        revisionId: A,
        draftVersion: 5,
        targetRevisionId: C,
      })
    ).status,
    "nothing_to_redo",
  );
  const rB = await store.redo({
    ...ctx,
    projectId,
    operationId: uid(),
    revisionId: A,
    draftVersion: 5,
    targetRevisionId: B,
  });
  assert.equal(rB.status, "ok");
  const rC = await store.redo({
    ...ctx,
    projectId,
    operationId: uid(),
    revisionId: rB.revisionId,
    draftVersion: 6,
    targetRevisionId: C,
  });
  assert.equal(rC.status, "ok");
  assert.equal((await store.current({ ...ctx, projectId })).revision.sections[0].fields.title, "C");
  // Undo then an ordinary apply clears the redo lineage.
  const u = await store.undo({
    ...ctx,
    projectId,
    operationId: uid(),
    revisionId: rC.revisionId,
    draftVersion: 7,
  });
  const D = await apply(u.revisionId, 8, "D");
  assert.equal(
    (
      await store.redo({
        ...ctx,
        projectId,
        operationId: uid(),
        revisionId: D.revisionId,
        draftVersion: 9,
        targetRevisionId: rC.revisionId,
      })
    ).status,
    "nothing_to_redo",
  );
});

// --- Adapter / view / bridge with a synthetic transport ---
function fakeServer({ redoResponder } = {}) {
  const A = uid(),
    B = uid(),
    C = uid();
  const manifest = (title) => ({
    sectionContractVersion: 1,
    sections: [{ id: "hero", kind: "hero", fields: { title } }],
  });
  const calls = [];
  const transport = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    if (method === "GET" && path === `revisions/${B}`)
      return {
        status: 200,
        body: {
          revisionId: B,
          revision: { id: `rev-${B}`, ...manifest("New") },
          html: "<p>New</p>",
        },
      };
    if (method === "GET" && path === `revisions/${A}`)
      return {
        status: 200,
        body: {
          revisionId: A,
          revision: { id: `rev-${A}`, ...manifest("Old") },
          html: "<p>Old</p>",
        },
      };
    if (method === "GET" && path === `revisions/${C}`)
      return {
        status: 200,
        body: {
          revisionId: C,
          revision: { id: `rev-${C}`, ...manifest("New") },
          html: "<p>New</p>",
        },
      };
    if (method === "POST" && path === "draft/undo")
      return { status: 200, body: { revisionId: A, draftVersion: body.draftVersion + 1 } };
    if (method === "POST" && path === "draft/redo") {
      if (redoResponder) return redoResponder(body, calls);
      return { status: 200, body: { revisionId: C, draftVersion: body.draftVersion + 1 } };
    }
    if (method === "GET" && path === "history")
      return {
        status: 200,
        body: {
          projectId: "p",
          revisionId: C,
          draftVersion: 4,
          revisions: [
            { revisionId: C, createdAt: 1700000000000 },
            { revisionId: B, createdAt: 1690000000000 },
            { revisionId: A, createdAt: 1680000000000 },
          ],
        },
      };
    if (method === "GET" && path.startsWith("draft/operations/"))
      return { status: 200, body: { status: "recorded", revisionId: C, draftVersion: 4 } };
    return { status: 404, body: { error: "not_found" } };
  };
  return { A, B, C, calls, transport };
}

test("adapter redo: undo pushes, redo pops to a new head, history is generic", async () => {
  const { A, B, C, calls, transport } = fakeServer();
  const s = createSectionApiAdapter({ transport });
  await s.load(B, { draftVersion: 2 });
  assert.equal(s.canRedo(), false);
  await s.redo(); // nothing to redo: zero dispatch
  assert.equal(s.state, "nothing-to-redo");
  assert.equal(calls.filter((c) => c.path === "draft/redo").length, 0);
  await s.undo();
  assert.equal(s.state, "undone");
  assert.equal(s.redoTargetRevisionId, B);
  assert.equal(s.canRedo(), true);
  // Dirty typed work blocks Redo with zero dispatch.
  s.draftChanges = { title: "Typed" };
  assert.equal(s.canRedo(), false);
  await s.redo();
  assert.equal(calls.filter((c) => c.path === "draft/redo").length, 0);
  assert.match(s.message, /unsaved changes/);
  s.draftChanges = null;
  await s.redo();
  assert.equal(s.state, "redone");
  assert.equal(s.base.revisionId, C);
  assert.equal(s.base.draftVersion, 4);
  assert.equal(s.canRedo(), false);
  const redoCall = calls.find((c) => c.path === "draft/redo");
  assert.equal(redoCall.body.revisionId, A);
  assert.equal(redoCall.body.targetRevisionId, B);
  await s.loadHistory();
  const view = sectionControlsView(s);
  assert.equal(view.controls.redo.disabled, true);
  assert.deepEqual(
    view.history.map((h) => h.label),
    ["Saved version", "Saved version", "Saved version"],
  );
  assert.equal(view.history[0].isCurrent, true);
  const html = renderSectionPanel(view);
  assert.match(html, /data-section-action="redo"/);
  assert.match(html, /Current version/);
  assert.doesNotMatch(html, /Redid|Undid|Restored/);
  // Teardown destroys redo state.
  s.redoStack = [B];
  s.dispose();
  assert.equal(s.redoTargetRevisionId, null);
  assert.equal(s.historyEntries, null);
});

test("adapter redo unknown resolves via operations Check, not replay", async () => {
  const { B, C, calls, transport } = fakeServer({
    redoResponder: () => {
      throw new Error("network");
    },
  });
  const s = createSectionApiAdapter({ transport });
  await s.load(B, { draftVersion: 2 });
  await s.undo();
  await s.redo();
  assert.equal(s.state, "outcome-unknown");
  await s.resolveUnknown();
  assert.equal(s.state, "redone");
  assert.equal(s.base.revisionId, C);
  assert.equal(calls.filter((c) => c.path === "draft/redo").length, 1); // no blind replay
  assert.equal(calls.filter((c) => c.path.startsWith("draft/operations/")).length, 1);
});

test("adapter redo refusals: nothing_to_redo clears, conflict retains", async () => {
  for (const [code, state, stackKept] of [
    ["nothing_to_redo", "nothing-to-redo", false],
    ["conflict", "redo-refused", true],
  ]) {
    const { B, transport } = fakeServer({
      redoResponder: () => ({ status: 409, body: { error: code } }),
    });
    const s = createSectionApiAdapter({ transport });
    await s.load(B, { draftVersion: 2 });
    await s.undo();
    await s.redo();
    assert.equal(s.state, state, code);
    assert.equal(Boolean(s.redoTargetRevisionId), stackKept, code);
  }
});

test("bridge allowlist admits draft/redo only", async () => {
  const seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    return { status: 200, redirected: false, text: async () => "{}" };
  };
  const ref = "w1_" + "a".repeat(43);
  const t = createSectionTransport({ fetchFn, projectId: "p1", accountRef: ref });
  await t({ method: "POST", path: "draft/redo", body: {} });
  assert.match(seen[0], /\/draft\/redo$/);
  await assert.rejects(
    () => t({ method: "POST", path: "draft/restore", body: {} }),
    /not allowlisted/,
  );
});
