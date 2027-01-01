import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { captureBoundStudioTransport } from "../src/workspace/studio-bound-transport.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { createStudioMount } from "../public/workspace-mount.mjs";
import { fakeDoc, findText } from "./fixtures/restore-mount-dom.mjs";
import { fixtureRestoreJournal } from "./fixtures/project-restore-journal.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { rollingAutosaveSchema } from "./fixtures/rolling-autosave-schema.mjs";

const origin = "https://studio.example.invalid";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const uid = () => crypto.randomUUID();
const document = { documentContractVersion: 1, html: "<html><body>Private</body></html>" };

async function fixture(t, { historyRestore = false, rollingAutosave = false } = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [
    ...googleAccountSchema,
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...workspaceSchema,
    ...sectionRevisionSchema,
    ...(rollingAutosave ? await rollingAutosaveSchema() : []),
  ])
    sql.exec(statement);
  let beforeScoped = () => {};
  // Small synchronous SQLite adapter; an injected hook changes auth state
  // after the HTTP resolver's two lookups but before the store's SQL action.
  const db = {
    withSession(mode) {
      assert.equal(mode, "first-primary");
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
          return {
            run,
            async first() {
              return run().results[0] ?? null;
            },
            async all() {
              beforeScoped();
              return run();
            },
          };
        },
      };
    },
    async batch(statements) {
      beforeScoped();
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
  const a = uid(),
    b = uid();
  const now = Date.now();
  for (const owner of [a, b])
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
      .run(owner, "https://accounts.google.com", owner);
  const digests = [];
  for (const [n, owner, linked] of [
    [1, a, true],
    [2, b, true],
    [3, a, true],
    [4, a, false],
  ]) {
    const digest = await digestToken(token(n));
    digests[n] = digest;
    sql
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .run(digest, owner, now + 60000);
    if (!linked) continue;
    const state = "state-" + n;
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
      .run(state, "challenge-" + n, "proof-" + n, "browser-" + n, "", "", now - 1000, now + 1000);
    sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(state, digest);
  }
  const handle = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db,
    key: new Uint8Array(32).fill(7),
    clock: () => now,
    historyRestore,
    rollingAutosave,
  });
  const request = (n, ref, path, method = "GET", body) =>
    handle(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + token(n),
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...(ref === undefined ? {} : { "X-Liveward-Account-Ref": ref }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const ns = async (n) =>
    (await (await request(n, undefined, "/api/workspace/account-binding")).json()).accountRef;
  const refA = await ns(1),
    refB = await ns(2);
  return {
    sql,
    db,
    now,
    a,
    b,
    digests,
    request,
    handle,
    refA,
    refB,
    ns,
    race: (fn) => {
      beforeScoped = fn;
    },
  };
}

test("all bound project routes reject wrong displayed account; same-account rotation works", async (t) => {
  const f = await fixture(t);
  const { request, refA, refB, sql } = f;
  assert.equal(await f.ns(3), refA);
  const createBody = { operationId: uid(), title: "A draft", brief: "A private brief" };
  const wrong = await request(2, refA, "/api/projects", "POST", createBody);
  assert.equal(wrong.status, 409);
  assert.deepEqual(await wrong.json(), { error: "session_changed" });
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM workspace_projects").get().n, 0);
  for (const ref of [undefined, "", "bad", refA + ", " + refA]) {
    assert.equal((await request(1, ref, "/api/projects")).status, 409);
  }
  assert.equal((await request(4, refA, "/api/projects")).status, 401);
  const created = await request(3, refA, "/api/projects", "POST", createBody);
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const draft = { operationId: uid(), baseRevisionId: null, draftVersion: 0, document };
  const patch = { operationId: uid(), expectedInputVersion: 1, brief: "Updated A brief" };
  const routes = [
    ["/api/projects"],
    [path],
    [path, "PATCH", patch],
    [path + "/draft", "POST", draft],
    [path + "/draft/operations/" + draft.operationId],
  ];
  for (const [route, method, body] of routes) {
    const refused = await request(2, refA, route, method, body);
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "session_changed" });
    assert.equal(refused.headers.get("Cache-Control"), "no-store, private");
  }
  assert.equal((await request(2, refB, path)).status, 404);
  assert.deepEqual(await (await request(2, refB, "/api/projects")).json(), { projects: [] });
  assert.equal((await request(1, refA, path, "PATCH", patch)).status, 200);
  const saved = await request(1, refA, path + "/draft", "POST", draft);
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  assert.deepEqual(
    await (await request(1, refA, path + "/draft/operations/" + draft.operationId)).json(),
    { status: "recorded", ...receipt },
  );
  const reopened = await (await request(3, refA, path)).json();
  assert.equal(reopened.project.brief, patch.brief);
  assert.equal(reopened.project.revision.html, document.html);
  assert.equal(sql.prepare("SELECT owner FROM workspace_projects").get().owner, f.a);
});

for (const [name, alter] of [
  [
    "owner changes",
    (f) =>
      f.sql
        .prepare("UPDATE auth_account_sessions SET account_id=? WHERE digest=?")
        .run(f.b, f.digests[1]),
  ],
  [
    "revocation",
    (f) =>
      f.sql.prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?").run(f.digests[1]),
  ],
  [
    "unlink",
    (f) => f.sql.prepare("DELETE FROM public_oauth_session_links WHERE digest=?").run(f.digests[1]),
  ],
  ["closure", (f) => f.sql.prepare("UPDATE auth_accounts SET active=0 WHERE id=?").run(f.a)],
  [
    "expiry",
    (f) =>
      f.sql
        .prepare("UPDATE auth_account_sessions SET expires_at=? WHERE digest=?")
        .run(Date.now() - 1, f.digests[1]),
  ],
]) {
  test("atomic create rejects " + name + " after binding", async (t) => {
    const f = await fixture(t);
    let ran = false;
    f.race(() => {
      if (!ran) {
        ran = true;
        alter(f);
      }
    });
    const response = await f.request(1, f.refA, "/api/projects", "POST", {
      operationId: uid(),
      title: "A draft",
      brief: "A private brief",
    });
    assert.equal(ran, true);
    assert.equal(response.status, 401);
    assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_projects").get().n, 0);
    assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_operations").get().n, 0);
  });
}

test("SQL scope also fences read, direct revision helpers and operation replay regardless of preflight", async (t) => {
  const f = await fixture(t);
  const store = createD1WorkspaceStore(f.db, { expectedAccountId: f.a });
  const revisions = createRevisionStore(f.db, { expectedAccountId: f.a });
  const ctx = { sessionDigest: f.digests[1], now: f.now };
  const created = await store.create({ ...ctx, operationId: uid(), title: "A", brief: "A" });
  assert.equal(created.status, "ok");
  const projectId = created.project.id;
  const applied = await revisions.apply({
    ...ctx,
    projectId,
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: { id: "draft", ...document },
  });
  assert.equal(applied.status, "ok");
  const applied2 = await revisions.apply({
    ...ctx,
    projectId,
    operationId: uid(),
    baseRevisionId: applied.revisionId,
    draftVersion: 1,
    revision: { id: "draft", ...document },
  });
  assert.equal(applied2.status, "ok");
  const undone = await revisions.undo({
    ...ctx,
    projectId,
    operationId: uid(),
    revisionId: applied2.revisionId,
    draftVersion: 2,
  });
  assert.equal(undone.status, "ok");
  assert.equal((await revisions.current({ ...ctx, projectId })).revisionId, applied.revisionId);
  assert.equal((await store.read({ ...ctx, projectId })).status, "ok");
  const switched = { sessionDigest: f.digests[2], now: f.now };
  for (const result of [
    await store.list(switched),
    await store.read({ ...switched, projectId }),
    await store.readCurrent({ ...switched, projectId }),
    await store.saveBrief({
      ...switched,
      projectId,
      operationId: uid(),
      expectedInputVersion: 1,
      brief: "Wrong",
    }),
    await revisions.current({ ...switched, projectId }),
    await revisions.operationStatus({ ...switched, projectId, operationId: uid() }),
    await revisions.apply({
      ...switched,
      projectId,
      operationId: uid(),
      baseRevisionId: applied.revisionId,
      draftVersion: 3,
      revision: { id: "draft", ...document },
    }),
    await revisions.undo({
      ...switched,
      projectId,
      operationId: uid(),
      revisionId: applied.revisionId,
      draftVersion: 3,
    }),
  ])
    assert.equal(result.status, "session_ended");
  assert.equal(
    f.sql.prepare("SELECT draft_version FROM workspace_projects").get().draft_version,
    3,
  );
});

test("post-binding unlink prevents project list, detail, brief, draft and receipt access", async (t) => {
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "A",
    brief: "original",
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const draft = { operationId: uid(), baseRevisionId: null, draftVersion: 0, document };
  const routes = [
    ["/api/projects"],
    [path],
    [path, "PATCH", { operationId: uid(), expectedInputVersion: 1, brief: "changed" }],
    [path + "/draft", "POST", draft],
    [path + "/draft/operations/" + draft.operationId],
  ];
  for (const [route, method, body] of routes) {
    let ran = false;
    f.race(() => {
      if (ran) return;
      ran = true;
      f.sql.prepare("DELETE FROM public_oauth_session_links WHERE digest=?").run(f.digests[1]);
    });
    const denied = await f.request(1, f.refA, route, method, body);
    assert.equal(ran, true);
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), { error: "session_ended" });
    f.sql
      .prepare("INSERT INTO public_oauth_session_links VALUES (?,?)")
      .run("state-1", f.digests[1]);
  }
  const row = f.sql
    .prepare("SELECT brief,input_version,draft_version FROM workspace_projects")
    .get();
  assert.deepEqual({ ...row }, { brief: "original", input_version: 1, draft_version: 0 });
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_draft_operations").get().n, 0);
});

for (const [name, nextCookie] of [
  ["different owner", 2],
  ["same owner", 3],
]) {
  test(
    "captured save meets real bound HTTP and SQLite after cookie rotation: " + name,
    async (t) => {
      const f = await fixture(t);
      const created = await f.request(1, f.refA, "/api/projects", "POST", {
        operationId: uid(),
        title: "A",
        brief: "A private brief",
      });
      assert.equal(created.status, 201);
      const { project } = await created.json();
      const projectId = project.id;
      const operationId = uid();
      let cookie = 1;
      let pending = null;
      let posts = 0;
      let hides = 0;
      let switchOnPost = true;
      const controller = createStudioBindingController({
        mode: "test",
        clock: () => f.now,
        setTimer: () => 1,
        clearTimer: () => {},
        hide: () => hides++,
        readBinding: async () =>
          (await f.request(cookie, undefined, "/api/workspace/account-binding")).json(),
      });
      await controller.refresh();
      const makeClient = () =>
        createStudioSaveClient({
          mode: "test",
          ...captureBoundStudioTransport({
            mode: "test",
            controller,
            transport: async (path, init) => {
              if (init.method === "POST") {
                posts++;
                if (switchOnPost) cookie = nextCookie;
              }
              const headers = new Headers(init.headers);
              headers.set("Cookie", "__Host-liveward_session=" + token(cookie));
              headers.set("Origin", origin);
              return f.handle(new Request(origin + path, { ...init, headers }));
            },
          }),
          allowTransfer: () => true,
          newId: () => operationId,
          journal: {
            read: async () => pending,
            reserve: async (value) => {
              if (pending) return false;
              pending = value;
              return true;
            },
            clear: async () => {
              pending = null;
              return true;
            },
          },
        });
      const client = makeClient();
      const input = { projectId, baseRevisionId: null, draftVersion: 0, html: document.html };
      const result = await client.save(input);
      assert.equal(posts, 1);
      if (nextCookie === 2) {
        assert.deepEqual(result, { status: "session_changed" });
        assert.equal(controller.current(), null);
        assert.ok(hides > 0);
        assert.equal(pending.operationId, operationId);
        assert.equal("html" in pending, false);
        assert.equal(
          f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_draft_operations").get().n,
          0,
        );
        assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions").get().n, 0);
        await controller.refresh();
        assert.deepEqual(await client.replay(projectId, input.html), { status: "session_changed" });
        assert.deepEqual(await client.check(projectId), { status: "session_changed" });
        assert.equal(posts, 1);
        const b = makeClient();
        // Even an accidentally shared journal cannot replay bytes to B: its
        // current-project GET is rejected by the real owner-scoped store.
        assert.deepEqual(await b.replay(projectId, input.html), { status: "not_found" });
        assert.equal(posts, 1);
        assert.equal((await f.request(2, f.refB, "/api/projects/" + projectId)).status, 404);
        cookie = 3;
        switchOnPost = false;
        await controller.refresh();
        assert.equal((await makeClient().check(projectId)).status, "outcome_unconfirmed");
        assert.equal(pending.operationId, operationId);
        // Only an explicit same-owner replay with original bytes may proceed.
        assert.equal((await makeClient().replay(projectId, input.html)).status, "confirmed");
        assert.equal(posts, 2);
      } else {
        assert.equal(result.status, "confirmed");
        assert.ok(controller.current());
      }
      assert.equal(pending, null);
      const row = f.sql.prepare("SELECT owner, draft_version FROM workspace_projects").get();
      assert.deepEqual({ ...row }, { owner: f.a, draft_version: 1 });
      assert.equal(
        f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_draft_operations").get().n,
        1,
      );
      assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions").get().n, 1);
      const reopened = await (await f.request(3, f.refA, "/api/projects/" + projectId)).json();
      assert.equal(reopened.project.revision.html, input.html);
    },
  );
}

test("ordinary list carries the stored draft pointer: empty, save, list, save again, stale list discarded", async (t) => {
  const { createCanonicalAdapter } = await import("../public/canonical-adapter.mjs");
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A private brief",
  });
  assert.equal(created.status, 201);
  const projectId = (await created.json()).project.id;
  const listed = async () => (await (await f.request(1, f.refA, "/api/projects")).json()).projects;
  // An empty draft lists null, as before.
  assert.deepEqual(await listed(), [
    { id: projectId, title: "Cafe", inputVersion: 1, revisionId: null },
  ]);

  let pending = null;
  let staleList = null;
  const client = createStudioSaveClient({
    mode: "test",
    allowTransfer: () => true,
    journal: {
      read: async () => pending,
      reserve: async (value) => {
        if (pending) return false;
        pending = value;
        return true;
      },
      clear: async () => {
        pending = null;
        return true;
      },
    },
    transport: async (path, init) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", "__Host-liveward_session=" + token(1));
      headers.set("Origin", origin);
      headers.set("X-Liveward-Account-Ref", f.refA);
      return f.handle(new Request(origin + path, { ...init, headers }));
    },
  });
  // A test seam that replays an earlier list body, as a slow response would.
  const lease = {
    client: {
      ...client,
      list: async () => staleList ?? client.list(),
    },
    contextIsCurrent: () => true,
    close: async () => {},
  };
  const adapter = createCanonicalAdapter({
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => lease,
  });
  const first = await adapter.list();
  assert.equal(first.action, "accept");
  assert.equal(first.projects[0].revisionId, null);
  assert.equal((await adapter.open(projectId, { paint: false })).action, "accept");

  const saved1 = await adapter.save(projectId, "<html><body>First</body></html>");
  assert.equal(saved1.kind, "saved");
  const afterFirst = await listed();
  assert.equal(afterFirst[0].revisionId, saved1.revisionId);
  const fresh1 = await adapter.list();
  assert.equal(fresh1.action, "accept", "a fresh list after a known save is not a false error");
  assert.equal(fresh1.projects[0].revisionId, saved1.revisionId);
  const snapshotAfterFirst = await client.list();

  const saved2 = await adapter.save(projectId, "<html><body>Second</body></html>");
  assert.equal(saved2.kind, "saved");
  assert.notEqual(saved2.revisionId, saved1.revisionId);
  assert.equal((await listed())[0].revisionId, saved2.revisionId);
  const fresh2 = await adapter.list();
  assert.equal(fresh2.action, "accept");
  assert.equal(fresh2.projects[0].revisionId, saved2.revisionId);

  // A genuinely stale list (older pointer than the known head) still paints nothing.
  staleList = snapshotAfterFirst;
  const stale = await adapter.list();
  assert.notEqual(stale.action, "accept");
  assert.equal(stale.projects, null);
  staleList = null;
  assert.equal((await adapter.list()).action, "accept");

  // Other projections are unchanged: detail and create still report their own shapes.
  const detail = await (await f.request(1, f.refA, "/api/projects/" + projectId)).json();
  assert.equal(detail.project.revisionId, saved2.revisionId);
  assert.equal(detail.project.revision.html, "<html><body>Second</body></html>");
});

test("local history restore uses the actual bound router and ordinary saved-operation receipt", async (t) => {
  const { request, refA } = await fixture(t, { historyRestore: true });
  const created = await request(1, refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "Cafe",
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const first = await (
    await request(1, refA, path + "/draft", "POST", {
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      document,
    })
  ).json();
  const second = await (
    await request(1, refA, path + "/draft", "POST", {
      operationId: uid(),
      baseRevisionId: first.revisionId,
      draftVersion: 1,
      document: { ...document, html: "<html>Later</html>" },
    })
  ).json();
  const preview = await request(1, refA, path + "/history/" + first.revisionId);
  assert.equal(preview.status, 200);
  const earlier = await preview.json();
  assert.equal(earlier.revision.html, document.html);
  assert.equal(earlier.revisionId, second.revisionId);
  assert.equal((await (await request(1, refA, path)).json()).project.revisionId, second.revisionId);
  const operationId = uid();
  const restored = await request(
    1,
    refA,
    path + "/history/" + first.revisionId + "/restore",
    "POST",
    { operationId, baseRevisionId: second.revisionId, draftVersion: 2 },
  );
  assert.equal(restored.status, 200);
  const receipt = await restored.json();
  assert.equal(receipt.draftVersion, 3);
  assert.notEqual(receipt.revisionId, first.revisionId);
  const reopened = (await (await request(1, refA, path)).json()).project;
  assert.equal(reopened.revisionId, receipt.revisionId);
  assert.equal(reopened.revision.html, document.html);
  const recorded = await (await request(1, refA, path + "/draft/operations/" + operationId)).json();
  assert.equal(recorded.status, "recorded");
  assert.equal(recorded.revisionId, receipt.revisionId);
  const history = await (await request(1, refA, path + "/history")).json();
  assert.equal(history.revisions.length, 3);
});

test("local exact Studio history mount restores through captured bound transport and then saves without reopen", async (t) => {
  const f = await fixture(t, { historyRestore: true });
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "Cafe",
  });
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const first = await (
    await f.request(1, f.refA, path + "/draft", "POST", {
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      document,
    })
  ).json();
  const second = await (
    await f.request(1, f.refA, path + "/draft", "POST", {
      operationId: uid(),
      baseRevisionId: first.revisionId,
      draftVersion: 1,
      document: { ...document, html: "<html><body>Later</body></html>" },
    })
  ).json();
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => f.now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => {},
    readBinding: async () =>
      (await f.request(1, undefined, "/api/workspace/account-binding")).json(),
  });
  await controller.refresh();
  const journal = fixtureRestoreJournal();
  let restoreWrites = 0;
  const captureClient = async () => {
    const captured = captureBoundStudioTransport({
      mode: "test",
      controller,
      transport: async (path, init) => {
        if (init.method === "POST" && path.endsWith("/restore")) restoreWrites++;
        const headers = new Headers(init.headers);
        headers.set("Cookie", "__Host-liveward_session=" + token(1));
        headers.set("Origin", origin);
        return f.handle(new Request(origin + path, { ...init, headers }));
      },
    });
    const client = createStudioSaveClient({
      mode: "test",
      ...captured,
      journal,
      allowTransfer: () => true,
    });
    return { ...captured, client, journal, restoreTransport: captured.transport };
  };
  const doc = fakeDoc();
  let html = "";
  const getIdentity = () => controller.readIdentity();
  const mount = createStudioMount({
    document: doc,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    now: () => f.now,
    events: doc.createElement("window"),
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    captureClient,
    historyRestoreEnabled: true,
    verifiedWorkspacePorts: {
      getIdentity,
      refresh: async () => getIdentity(),
      refreshState: () => null,
      readCreationPending: async () => ({ status: "none" }),
      currentBuffer: () => null,
    },
    getDraftHtml: () => html,
    setDraftHtml: (value) => {
      html = value;
    },
  });
  assert.equal((await mount.refreshIdentity()).accepted, true);
  assert.equal((await mount.refreshProjects()).action, "accept");
  assert.equal((await mount.open({ projectId: project.id })).action, "opened");
  assert.equal(mount.readCanonicalHead().revisionId, second.revisionId);
  assert.equal((await mount.history()).stale, false);
  const root = doc.main;
  const choose = findText(root, "Preview version");
  assert.ok(choose);
  choose.click();
  const wait = async (predicate) => {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, "UI did not settle");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await wait(() => {
    const btn = findText(root, "Restore as new draft");
    return btn && !btn.hidden;
  });
  const cancel = findText(root, "Cancel");
  assert.ok(cancel);
  cancel.click();
  assert.equal(restoreWrites, 0);
  choose.click();
  await wait(() => {
    const btn = findText(root, "Restore as new draft");
    return btn && !btn.hidden;
  });
  findText(root, "Restore as new draft").click();
  await wait(() => mount.readCanonicalHead()?.draftVersion === 3);
  assert.equal(html, document.html);
  assert.equal(restoreWrites, 1);
  assert.equal(await journal.read(project.id), null);
  const stored = (await (await f.request(1, f.refA, path)).json()).project;
  assert.equal(stored.revisionId, mount.readCanonicalHead().revisionId);
  html = "<html><body>After restore</body></html>";
  mount.edit(html);
  const saved = await mount.save();
  assert.equal(saved.kind, "saved");
  assert.equal(mount.readCanonicalHead().draftVersion, 4);
  assert.equal((await (await f.request(1, f.refA, path)).json()).project.revision.html, html);
});

test("rolling draft bound route stays off normally, and uses owner, origin and exact slot fences when rehearsed", async (t) => {
  const off = await fixture(t);
  assert.deepEqual(
    await (await off.request(1, off.refA, "/api/workspace/rolling-capability")).json(),
    { available: false, writeAllowed: false },
  );
  assert.equal(
    (await off.request(1, off.refA, "/api/projects/" + uid() + "/rolling-draft")).status,
    404,
  );
  const f = await fixture(t, { rollingAutosave: true });
  const { request, refA, refB, sql } = f;
  assert.deepEqual(await (await request(1, refA, "/api/workspace/rolling-capability")).json(), {
    available: true,
    writeAllowed: true,
  });
  assert.equal((await request(2, refA, "/api/workspace/rolling-capability")).status, 409);
  const created = await request(1, refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Draft",
    brief: "Private",
  });
  const { project } = await created.json(),
    path = "/api/projects/" + project.id;
  const first = await request(1, refA, path + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    document,
  });
  assert.equal(first.status, 200);
  const head = await first.json(),
    url = path + "/rolling-draft";
  const working = {
    operationId: uid(),
    baseRevisionId: head.revisionId,
    draftVersion: head.draftVersion,
    expectedToken: null,
    document: { documentContractVersion: 1, html: "<html><body>Working</body></html>" },
  };
  assert.equal((await request(1, undefined, url, "PUT", working)).status, 409);
  assert.equal((await request(2, refA, url, "PUT", working)).status, 409);
  assert.equal((await request(2, refB, url, "PUT", working)).status, 404);
  assert.equal((await request(2, refB, url)).status, 404);
  assert.equal((await request(4, refA, url)).status, 401);
  const crossOrigin = await f.handle(
    new Request(origin + url, {
      method: "PUT",
      headers: {
        Cookie: "__Host-liveward_session=" + token(1),
        Origin: "https://elsewhere.invalid",
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Account-Ref": refA,
      },
      body: JSON.stringify(working),
    }),
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal((await request(1, refA, url, "PUT", { ...working, owner: f.a })).status, 400);
  const put = await request(1, refA, url, "PUT", working);
  assert.equal(put.status, 200);
  assert.equal(put.headers.get("Cache-Control"), "no-store, private");
  const receipt = await put.json();
  assert.equal(receipt.token, working.operationId);
  // A paused automatic-write mode must still allow the exact owner to
  // retrieve and explicitly promote/discard a previously confirmed copy.
  const paused = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db: f.db,
    key: new Uint8Array(32).fill(7),
    clock: () => f.now,
    rollingAutosave: true,
    rollingWritesAllowed: false,
  });
  const pausedRequest = (path, method = "GET", body) =>
    paused(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + token(1),
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Account-Ref": refA,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  assert.deepEqual(await (await pausedRequest("/api/workspace/rolling-capability")).json(), {
    available: true,
    writeAllowed: false,
  });
  const pauseRefusal = await pausedRequest(url, "PUT", {
    ...working,
    operationId: uid(),
    expectedToken: receipt.token,
  });
  assert.equal(pauseRefusal.status, 409);
  assert.deepEqual(await pauseRefusal.json(), { error: "rolling_paused" });
  assert.equal((await (await pausedRequest(url)).json()).rolling.token, receipt.token);
  assert.equal(
    (
      await pausedRequest(path + "/draft", "POST", {
        operationId: uid(),
        baseRevisionId: head.revisionId,
        draftVersion: head.draftVersion,
        document,
      })
    ).status,
    409,
  );
  const restored = await request(3, refA, url);
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).rolling.html, working.document.html);
  assert.equal(
    (await request(1, refA, url, "PUT", { ...working, operationId: uid() })).status,
    409,
  );
  assert.equal(
    sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(project.id)
      .n,
    1,
  );
  const bypass = await request(1, refA, path + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: head.revisionId,
    draftVersion: head.draftVersion,
    document,
  });
  assert.equal(bypass.status, 409, "ordinary Save cannot bypass an active rolling slot");
  const promotion = {
    ...working,
    operationId: uid(),
    expectedToken: receipt.token,
    document: { documentContractVersion: 1, html: "<html><body>Explicit Save</body></html>" },
  };
  assert.equal((await request(2, refB, url + "/promote", "POST", promotion)).status, 404);
  const saved = await pausedRequest(url + "/promote", "POST", promotion);
  assert.equal(saved.status, 200);
  const committed = await saved.json();
  assert.deepEqual(
    await (await request(3, refA, url + "/promote", "POST", promotion)).json(),
    committed,
  );
  assert.deepEqual(await (await request(1, refA, url)).json(), { rolling: null });
  assert.equal(
    sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(project.id)
      .n,
    2,
  );
  assert.equal((await request(1, refA, path)).status, 200);
});

test("local captured rolling client uses durable promotion receipt and owner-fenced exact slot", async (t) => {
  const f = await fixture(t, { rollingAutosave: true });
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Rolling client",
    brief: "Synthetic",
  });
  const { project } = await created.json();
  let cookie = 1,
    pending = null,
    losePromotion = false;
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => f.now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => {},
    readBinding: async () =>
      (await f.request(cookie, undefined, "/api/workspace/account-binding")).json(),
  });
  await controller.refresh();
  const makeClient = () =>
    createStudioSaveClient({
      mode: "test",
      rollingAutosave: true,
      ...captureBoundStudioTransport({
        mode: "test",
        controller,
        rollingAutosave: true,
        transport: async (path, init) => {
          const headers = new Headers(init.headers);
          headers.set("Cookie", "__Host-liveward_session=" + token(cookie));
          headers.set("Origin", origin);
          const response = await f.handle(new Request(origin + path, { ...init, headers }));
          if (losePromotion && path.endsWith("/rolling-draft/promote")) {
            losePromotion = false;
            throw Error("lost response after promotion");
          }
          return response;
        },
      }),
      allowTransfer: () => true,
      journal: {
        read: async () => pending,
        reserve: async (r) => {
          if (pending) return false;
          pending = { ...r };
          return true;
        },
        clear: async (projectId, operationId) => {
          if (pending?.projectId !== projectId || pending?.operationId !== operationId)
            return false;
          pending = null;
          return true;
        },
      },
    });
  const client = makeClient();
  const first = await client.save({
    projectId: project.id,
    baseRevisionId: null,
    draftVersion: 0,
    html: document.html,
  });
  assert.equal(first.status, "confirmed");
  const base = {
    projectId: project.id,
    baseRevisionId: first.revisionId,
    draftVersion: first.draftVersion,
  };
  const put = await client.putRolling({
    ...base,
    expectedToken: null,
    operationId: uid(),
    html: "<html><body>Rolling private</body></html>",
  });
  assert.equal(put.status, "confirmed");
  const read = await client.readRolling(project.id);
  assert.equal(read.rolling.token, put.token);
  assert.equal(read.rolling.html, "<html><body>Rolling private</body></html>");
  assert.equal(
    (await client.reopen(project.id)).project.revision.html,
    document.html,
    "immutable reopen unchanged until explicit promotion",
  );
  losePromotion = true;
  const wanted = "<html><body>Explicit latest private version</body></html>";
  assert.equal(
    (await client.save({ ...base, html: wanted })).status,
    "rolling_resolution_required",
  );
  assert.equal(pending, null);
  const promoted = await client.save({ ...base, rollingToken: put.token, html: wanted });
  assert.equal(promoted.status, "outcome_unconfirmed");
  assert.equal(pending.rollingToken, put.token, "metadata only identifies promotion receipt");
  assert.equal(Object.hasOwn(pending, "html"), false);
  assert.equal(
    (
      await client.putRolling({
        ...base,
        expectedToken: put.token,
        operationId: uid(),
        html: wanted,
      })
    ).status,
    "pending_operation",
  );
  const anotherClient = makeClient();
  const checked = await anotherClient.check(project.id);
  assert.equal(checked.status, "confirmed");
  assert.equal(pending, null);
  assert.equal((await anotherClient.readRolling(project.id)).rolling, null);
  assert.equal((await anotherClient.reopen(project.id)).project.revision.html, wanted);
  cookie = 2;
  await controller.refresh();
  assert.equal((await anotherClient.readRolling(project.id)).status, "session_changed");
  controller.invalidate();
});
