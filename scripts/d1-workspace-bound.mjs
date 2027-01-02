// Local-only real Workerd/D1 integration contract. Synthetic accounts, no
// network provider, production route, migration, or real user content.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before, after } from "node:test";
import { Miniflare } from "miniflare";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { captureBoundStudioTransport } from "../src/workspace/studio-bound-transport.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

const origin = "https://studio.example.invalid";
const id = () => crypto.randomUUID();
const document = { documentContractVersion: 1, html: "<html><body>Synthetic A</body></html>" };
let root, mf, db;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "lw-bound-d1-"));
  // Ship the exact server adapter modules into Workerd for a second path:
  // actual Worker fetch dispatch (not just Node calling the D1 binding).
  const modulePaths = [
    "src/account-generation-delivery.mjs",
    "src/auth/session.mjs",
    "src/auth/closure-source-identity.mjs",
    "src/auth/workspace-lifecycle-schema.mjs",
    "src/auth/request-security.mjs",
    "public/content-csp.js",
    "src/section.mjs",
    "src/section-rules.mjs",
    "src/section-render.mjs",
    "src/section-photo-lift.mjs",
    "public/lw-photo-slots.mjs",
    "public/section-theme.mjs",
    "src/pixabay-catalog-adapter.mjs",
    "src/photo-resolver.mjs",
    "public/pixabay-photos.js",
    "public/curated-credits.js",
    "public/curated-detection.js",
    "src/workspace-production-policy.mjs",
    "src/workspace/actor-scope.mjs",
    "src/workspace/account-binding.mjs",
    "src/workspace/bound-http.mjs",
    "src/workspace/d1.mjs",
    "src/workspace/document.mjs",
    "src/workspace/http.mjs",
    "src/workspace/project-metadata.mjs",
    "src/workspace/project-revision-restore.mjs",
    "src/workspace/revisions.mjs",
    "src/workspace/rolling-autosave.mjs",
    "src/workspace/schema-attestation.mjs",
    "src/workspace/section-edit.mjs",
    "src/workspace/source-fence.mjs",
  ];
  const modules = Object.fromEntries(
    await Promise.all(
      modulePaths.map(async (path) => [
        path,
        { type: "esm", contents: await readFile(new URL("../" + path, import.meta.url), "utf8") },
      ]),
    ),
  );
  mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "workspace-bound-d1",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "workspace-bound-d1" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              ...modules,
              "index.mjs": {
                type: "esm",
                contents: `import { createBoundWorkspaceHttp } from "./src/workspace/bound-http.mjs";
                  export default { async fetch(request, env) {
                    const handle = await createBoundWorkspaceHttp({
                      mode: "test", studioOrigin: "${origin}", db: env.DB,
                      key: new Uint8Array(32).fill(9),
                    });
                    return (await handle(request)) ?? new Response("Not found", { status: 404 });
                  } };`,
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  db = await mf.getD1Database("DB");
  await db.batch(
    [
      ...googleAccountSchema,
      ...publicOAuthSchema,
      ...publicCallbackSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
    ].map((sql) => db.prepare(sql)),
  );
});
after(async () => {
  try {
    await mf?.dispose();
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
});
const write = (sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .run();
const row = (sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .first();
async function fixture() {
  const a = id(),
    b = id();
  const now = Date.now() - 10000; // App clock lags DB clock for expiry negative control.
  const tokens = [],
    digests = [];
  for (const owner of [a, b])
    await write(
      "INSERT INTO auth_accounts VALUES (?,?,?,1)",
      owner,
      "https://accounts.google.com",
      owner,
    );
  for (const [n, owner, linked] of [
    [1, a, true],
    [2, b, true],
    [3, a, true],
    [4, a, false],
  ]) {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    tokens[n] = token;
    digests[n] = await digestToken(token);
    await write(
      "INSERT INTO auth_account_sessions VALUES (?,?,?,0)",
      digests[n],
      owner,
      now + 120000,
    );
    if (linked) {
      const state = id();
      await write(
        "INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)",
        state,
        id(),
        id(),
        id(),
        "",
        "",
        now - 1000,
        now + 1000,
      );
      await write("INSERT INTO public_oauth_session_links VALUES (?,?)", state, digests[n]);
    }
  }
  let race = null;
  let afterRace = null;
  let failPrimary = false;
  // Only intercept the scoped SQL write/read, AFTER the real two binding
  // lookups. The SQL and transactional batch continue on actual local D1.
  const beforeScoped = async () => {
    const action = race;
    race = null;
    if (action) await action();
  };
  const afterScoped = async () => {
    const action = afterRace;
    afterRace = null;
    if (action) await action();
  };
  const wrapped = {
    withSession(mode) {
      if (failPrimary) throw Error("Fixture primary unavailable");
      return db.withSession(mode);
    },
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...args) {
          const bound = statement.bind(...args);
          return {
            statement: bound,
            first: (...x) => bound.first(...x),
            async all() {
              await beforeScoped();
              const result = await bound.all();
              await afterScoped();
              return result;
            },
          };
        },
      };
    },
    async batch(statements) {
      await beforeScoped();
      const result = await db.batch(statements.map((x) => x.statement));
      await afterScoped();
      return result;
    },
  };
  const handle = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db: wrapped,
    key: new Uint8Array(32).fill(9),
    clock: () => now,
  });
  const dispatch = (n, path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", "__Host-liveward_session=" + tokens[n]);
    headers.set("Origin", origin);
    return handle(new Request(origin + path, { ...init, headers }));
  };
  const request = (n, ref, path, method = "GET", body) =>
    dispatch(n, path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        ...(ref === undefined ? {} : { "X-Liveward-Account-Ref": ref }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const workerDispatch = (n, path, init) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", "__Host-liveward_session=" + tokens[n]);
    headers.set("Origin", origin);
    headers.set("Sec-Fetch-Site", "same-origin");
    return mf.dispatchFetch(origin + path, { ...init, headers });
  };
  const workerRequest = (n, ref, path, method = "GET", body, extraHeaders = {}) =>
    mf.dispatchFetch(origin + path, {
      method,
      headers: {
        Cookie: "__Host-liveward_session=" + tokens[n],
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        ...(method === "GET"
          ? {}
          : { "Content-Type": "application/json", "X-Liveward-Mutation": "1" }),
        ...(ref === undefined ? {} : { "X-Liveward-Account-Ref": ref }),
        ...extraHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const binding = async (n) =>
    await (await request(n, undefined, "/api/workspace/account-binding")).json();
  const refA = (await binding(1)).accountRef,
    refB = (await binding(2)).accountRef;
  assert.match(refA, /^w1_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(refA, refB);
  const created = await request(1, refA, "/api/projects", "POST", {
    operationId: id(),
    title: "A",
    brief: "private A",
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const draft = { operationId: id(), baseRevisionId: null, draftVersion: 0, document };
  const patch = { operationId: id(), expectedInputVersion: 1, brief: "new private A" };
  const count = async (table) => {
    assert.ok(
      [
        "workspace_projects",
        "workspace_operations",
        "workspace_draft_operations",
        "workspace_revisions",
      ].includes(table),
    );
    return (await row("SELECT COUNT(*) AS n FROM " + table + " WHERE owner IN (?,?)", a, b)).n;
  };
  const unchanged = async () => {
    const found = await row(
      "SELECT owner,brief,input_version,draft_version FROM workspace_projects WHERE id=?",
      project.id,
    );
    assert.deepEqual(found, { owner: a, brief: "private A", input_version: 1, draft_version: 0 });
    assert.equal(await count("workspace_projects"), 1);
    assert.equal(await count("workspace_operations"), 1);
    assert.equal(await count("workspace_draft_operations"), 0);
    assert.equal(await count("workspace_revisions"), 0);
  };
  return {
    a,
    b,
    now,
    digests,
    tokens,
    handle,
    request,
    dispatch,
    workerRequest,
    workerDispatch,
    binding,
    refA,
    refB,
    path,
    project,
    draft,
    patch,
    count,
    unchanged,
    race: (fn) => {
      race = fn;
    },
    afterRace: (fn) => {
      afterRace = fn;
    },
    primaryFailure: (value) => {
      failPrimary = value;
    },
  };
}

const scopedRoutes = [
  ["list", () => ["/api/projects"]],
  [
    "create",
    (f) => [
      "/api/projects",
      "POST",
      { operationId: f.patch.operationId, title: "wrong", brief: "wrong" },
    ],
  ],
  ["detail", (f) => [f.path]],
  ["history", (f) => [f.path + "/history"]],
  ["brief", (f) => [f.path, "PATCH", f.patch]],
  ["draft", (f) => [f.path + "/draft", "POST", f.draft]],
  ["receipt", (f) => [f.path + "/draft/operations/" + f.draft.operationId]],
];
for (const [name, route] of scopedRoutes) {
  test("real D1: wrong displayed account refuses " + name, async () => {
    const f = await fixture();
    const response = await f.request(2, f.refA, ...route(f));
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "session_changed" });
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
    await f.unchanged();
  });
}
for (const [name, ref] of [
  ["missing", () => undefined],
  ["empty", () => ""],
  ["malformed", () => "bad"],
  ["ambiguous", (f) => f.refA + ", " + f.refB],
]) {
  test("real D1: " + name + " reference refuses mutation", async () => {
    const f = await fixture();
    const response = await f.request(1, ref(f), f.path + "/draft", "POST", f.draft);
    assert.equal(response.status, 409);
    await f.unchanged();
  });
}
for (const [name, alter] of [
  [
    "owner change",
    (f) => write("UPDATE auth_account_sessions SET account_id=? WHERE digest=?", f.b, f.digests[1]),
  ],
  [
    "revocation",
    (f) => write("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", f.digests[1]),
  ],
  ["unlink", (f) => write("DELETE FROM public_oauth_session_links WHERE digest=?", f.digests[1])],
  ["closure", (f) => write("UPDATE auth_accounts SET active=0 WHERE id=?", f.a)],
  [
    "expiry by DB clock",
    (f) =>
      write(
        "UPDATE auth_account_sessions SET expires_at=? WHERE digest=?",
        f.now + 1000,
        f.digests[1],
      ),
  ],
]) {
  test("real D1: " + name + " after binding refuses atomic draft", async () => {
    const f = await fixture();
    let ran = false;
    f.race(async () => {
      ran = true;
      await alter(f);
    });
    const response = await f.request(1, f.refA, f.path + "/draft", "POST", f.draft);
    assert.equal(ran, true);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "session_ended" });
    await f.unchanged();
  });
}
test("real D1: legacy unlinked cookie refuses draft", async () => {
  const f = await fixture();
  assert.equal((await f.request(4, f.refA, f.path + "/draft", "POST", f.draft)).status, 401);
  await f.unchanged();
});
test("real D1: same-owner rotation writes once and reopens exact bytes", async () => {
  const f = await fixture();
  assert.equal((await f.binding(3)).accountRef, f.refA);
  const first = await f.request(3, f.refA, f.path + "/draft", "POST", f.draft);
  assert.equal(first.status, 200);
  const receipt = await first.json();
  const repeated = await f.request(1, f.refA, f.path + "/draft", "POST", f.draft);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), receipt);
  const opened = await (await f.request(1, f.refA, f.path)).json();
  assert.equal(opened.project.revision.html, document.html);
  assert.equal(await f.count("workspace_draft_operations"), 1);
  assert.equal(await f.count("workspace_revisions"), 1);
});
test("real D1: older receipt and stale read cannot move the newer saved revision", async () => {
  const f = await fixture();
  const draftPath = f.path + "/draft";
  const receiptPath = draftPath + "/operations/" + f.draft.operationId;
  const first = await f.request(1, f.refA, draftPath, "POST", f.draft);
  assert.equal(first.status, 200);
  const r1 = await first.json();

  // Hold an already completed read of R1, then independently save R2.
  // The mounted UI must fence this old response; this test pins storage semantics.
  const held = await f.request(1, f.refA, f.path);
  assert.equal(held.status, 200);
  const secondDraft = {
    operationId: id(),
    baseRevisionId: r1.revisionId,
    draftVersion: r1.draftVersion,
    document: { ...document, html: "<html><body>Synthetic R2</body></html>" },
  };
  const second = await f.request(3, f.refA, draftPath, "POST", secondDraft);
  assert.equal(second.status, 200);
  const r2 = await second.json();
  assert.notEqual(r2.revisionId, r1.revisionId);
  assert.equal(r2.draftVersion, r1.draftVersion + 1);
  const stale = (await held.json()).project;
  assert.equal(stale.revisionId, r1.revisionId);
  assert.equal(stale.revision.html, document.html);

  const snapshot = async () => ({
    pointer: await row(
      "SELECT revision_id,draft_version FROM workspace_projects WHERE id=?",
      f.project.id,
    ),
    old: await row("SELECT * FROM workspace_revisions WHERE id=?", r1.revisionId),
    current: await row("SELECT * FROM workspace_revisions WHERE id=?", r2.revisionId),
    revisions: await f.count("workspace_revisions"),
    operations: await f.count("workspace_draft_operations"),
    receipts: (
      await db
        .prepare(
          "SELECT * FROM workspace_draft_operations WHERE owner=? AND project_id=? ORDER BY operation_id",
        )
        .bind(f.a, f.project.id)
        .all()
    ).results,
  });
  const before = await snapshot();
  assert.equal(before.revisions, 2);
  assert.equal(before.operations, 2);
  assert.equal(before.receipts.length, 2);
  assert.deepEqual(before.pointer, {
    revision_id: r2.revisionId,
    draft_version: r2.draftVersion,
  });
  assert.ok(before.old && before.current);

  // Checking the original receipt must return its original identity, never R2.
  for (const ownerSession of [1, 3]) {
    const check = await f.request(ownerSession, f.refA, receiptPath);
    assert.equal(check.status, 200);
    assert.deepEqual(await check.json(), { status: "recorded", ...r1 });
  }
  assert.equal((await f.request(2, f.refA, receiptPath)).status, 409);
  assert.equal((await f.request(2, f.refB, receiptPath)).status, 404);
  assert.deepEqual(await snapshot(), before, "receipt checks must be read-only");

  // A fresh operation formed from stale R1 must not overwrite R2.
  const staleSave = await f.request(1, f.refA, draftPath, "POST", {
    ...secondDraft,
    operationId: id(),
    baseRevisionId: r1.revisionId,
    draftVersion: r1.draftVersion,
    document,
  });
  assert.equal(staleSave.status, 409);
  assert.deepEqual(await staleSave.json(), { error: "conflict" });
  assert.deepEqual(await snapshot(), before, "stale CAS must write nothing");
  const opened = (await (await f.request(1, f.refA, f.path)).json()).project;
  assert.equal(opened.revisionId, r2.revisionId);
  assert.equal(opened.draftVersion, r2.draftVersion);
  assert.equal(opened.revision.html, secondDraft.document.html);
});
test("real D1: even valid B binding cannot read A or list A", async () => {
  const f = await fixture();
  assert.equal((await f.request(2, f.refB, f.path)).status, 404);
  assert.deepEqual(await (await f.request(2, f.refB, "/api/projects")).json(), { projects: [] });
  await f.unchanged();
});

async function clientFixture(f, fault) {
  let cookie = 1,
    pending = null,
    posts = 0;
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => f.now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => {},
    readBinding: () => f.binding(cookie),
  });
  await controller.refresh();
  const make = () =>
    createStudioSaveClient({
      mode: "test",
      ...captureBoundStudioTransport({
        mode: "test",
        controller,
        transport: async (path, init) => {
          if (init.method === "POST") {
            posts++;
            if (fault === "switch") cookie = 2;
          }
          const response = await f.dispatch(cookie, path, init);
          if (init.method === "POST" && fault === "lost" && posts === 1) {
            assert.equal(response.status, 200);
            await response.arrayBuffer();
            throw Error("synthetic transport ack lost");
          }
          return response;
        },
      }),
      allowTransfer: () => true,
      newId: () => f.draft.operationId,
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
  return {
    controller,
    make,
    get pending() {
      return pending;
    },
    get posts() {
      return posts;
    },
  };
}
test("real D1: committed but lost acknowledgement reconciles read-only", async () => {
  const f = await fixture(),
    c = await clientFixture(f, "lost"),
    client = c.make();
  const input = {
    projectId: f.project.id,
    baseRevisionId: null,
    draftVersion: 0,
    html: document.html,
  };
  assert.equal((await client.save(input)).status, "outcome_unconfirmed");
  assert.equal(c.pending.operationId, f.draft.operationId);
  assert.equal((await client.check(f.project.id)).status, "confirmed");
  assert.equal(c.pending, null);
  assert.equal(c.posts, 1);
  assert.equal(await f.count("workspace_draft_operations"), 1);
  assert.equal(await f.count("workspace_revisions"), 1);
});
test("real D1: checking a lost R1 acknowledgement after R2 clears only the local receipt", async () => {
  const f = await fixture(),
    c = await clientFixture(f, "lost"),
    client = c.make();
  const input = {
    projectId: f.project.id,
    baseRevisionId: null,
    draftVersion: 0,
    html: document.html,
  };
  assert.equal((await client.save(input)).status, "outcome_unconfirmed");
  assert.equal(c.pending.operationId, f.draft.operationId);
  assert.equal(c.posts, 1);
  const r1 = (await (await f.request(3, f.refA, f.path)).json()).project;
  assert.equal(r1.draftVersion, 1);
  assert.equal(r1.revision.html, input.html);
  // Another verified session of A saves newer bytes while the first
  // client is still uncertain. It does not consume the first journal.
  const r2Html = "<html><body>Another session saved R2</body></html>";
  const r2Response = await f.request(3, f.refA, f.path + "/draft", "POST", {
    operationId: id(),
    baseRevisionId: r1.revisionId,
    draftVersion: r1.draftVersion,
    document: { ...document, html: r2Html },
  });
  assert.equal(r2Response.status, 200);
  const r2 = await r2Response.json();
  assert.equal(r2.draftVersion, 2);
  assert.equal(c.pending.operationId, f.draft.operationId);
  const snapshot = async () => ({
    pointer: await row(
      "SELECT revision_id,draft_version FROM workspace_projects WHERE id=?",
      f.project.id,
    ),
    revisions: (
      await db
        .prepare("SELECT * FROM workspace_revisions WHERE owner=? AND project_id=? ORDER BY id")
        .bind(f.a, f.project.id)
        .all()
    ).results,
    receipts: (
      await db
        .prepare(
          "SELECT * FROM workspace_draft_operations WHERE owner=? AND project_id=? ORDER BY operation_id",
        )
        .bind(f.a, f.project.id)
        .all()
    ).results,
  });
  const before = await snapshot();
  assert.equal(before.revisions.length, 2);
  assert.equal(before.receipts.length, 2);
  assert.deepEqual(before.pointer, { revision_id: r2.revisionId, draft_version: 2 });

  // Client confirmation must not conflate R1 with R2 or resend either.
  assert.deepEqual(await client.check(f.project.id), {
    status: "newer_revision",
    revisionId: r2.revisionId,
    draftVersion: 2,
  });
  assert.equal(c.pending, null);
  assert.equal(c.posts, 1);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await client.check(f.project.id), { status: "no_pending_operation" });
  assert.equal(c.posts, 1);
  const reopened = await client.reopen(f.project.id);
  assert.equal(reopened.status, "ok");
  assert.equal(reopened.project.revisionId, r2.revisionId);
  assert.equal(reopened.project.revision.html, r2Html);
  assert.deepEqual(await snapshot(), before);
});
test("real D1: client cookie changes at POST; neither old nor new capture replays", async () => {
  const f = await fixture(),
    c = await clientFixture(f, "switch"),
    client = c.make();
  const input = {
    projectId: f.project.id,
    baseRevisionId: null,
    draftVersion: 0,
    html: document.html,
  };
  assert.equal((await client.save(input)).status, "session_changed");
  assert.equal(c.controller.current(), null);
  assert.equal(c.pending.operationId, f.draft.operationId);
  assert.equal("html" in c.pending, false);
  await c.controller.refresh();
  assert.equal((await client.replay(f.project.id, document.html)).status, "session_changed");
  assert.equal((await c.make().replay(f.project.id, document.html)).status, "not_found");
  assert.equal(c.posts, 1);
  await f.unchanged();
});

test("real D1: read-only history is bounded, metadata-only and owner-scoped", async () => {
  const f = await fixture();
  const history = f.path + "/history";
  const empty = await f.request(1, f.refA, history);
  assert.equal(empty.status, 200);
  assert.match(empty.headers.get("Cache-Control"), /no-store/);
  assert.deepEqual(await empty.json(), {
    projectId: f.project.id,
    revisionId: null,
    draftVersion: 0,
    revisions: [],
  });
  const first = await (await f.request(1, f.refA, f.path + "/draft", "POST", f.draft)).json();
  const second = await (
    await f.request(3, f.refA, f.path + "/draft", "POST", {
      ...f.draft,
      operationId: id(),
      baseRevisionId: first.revisionId,
      draftVersion: 1,
      document: { ...document, html: "<html><body>Second private content</body></html>" },
    })
  ).json();
  assert.equal(second.draftVersion, 2);
  const before = await db
    .prepare("SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id")
    .bind(f.project.id)
    .all();
  const read = await f.request(3, f.refA, history);
  assert.equal(read.status, 200);
  const body = await read.json();
  assert.deepEqual(body, {
    projectId: f.project.id,
    revisionId: second.revisionId,
    draftVersion: 2,
    revisions: [first.revisionId, second.revisionId]
      .sort()
      .map((revisionId) => ({ revisionId, createdAt: f.now })),
  });
  assert.equal((await f.request(2, f.refB, history)).status, 404);
  assert.equal((await f.request(1, f.refA, history, "POST", {})).status, 405);
  assert.equal((await f.request(1, f.refA, history + "?limit=1")).status, 404);
  assert.deepEqual(
    (
      await db
        .prepare("SELECT * FROM workspace_revisions WHERE project_id=? ORDER BY id")
        .bind(f.project.id)
        .all()
    ).results,
    before.results,
  );
  assert.equal(await f.count("workspace_draft_operations"), 2);
});

test("real D1: history denies session revoked between binding and SQL", async () => {
  const f = await fixture();
  f.race(() => write("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", f.digests[1]));
  assert.equal((await f.request(1, f.refA, f.path + "/history")).status, 401);
  await f.unchanged();
});

test("real D1: inconsistent current pointer and excessive history fail closed", async () => {
  const f = await fixture();
  const history = f.path + "/history";
  const first = await (await f.request(1, f.refA, f.path + "/draft", "POST", f.draft)).json();
  assert.equal(first.draftVersion, 1);
  await write("UPDATE workspace_projects SET revision_id=? WHERE id=?", id(), f.project.id);
  const missing = await f.request(1, f.refA, history);
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { error: "outcome_unconfirmed" });
  await write(
    "UPDATE workspace_projects SET revision_id=? WHERE id=?",
    first.revisionId,
    f.project.id,
  );
  // Inject excess metadata directly to simulate inconsistent retained history;
  // ordinary Apply already enforces its own capacity limits.
  await db.batch(
    Array.from({ length: 200 }, () =>
      db
        .prepare("INSERT INTO workspace_revisions VALUES (?,?,?,?,?,?,?)")
        .bind(
          id(),
          f.project.id,
          f.a,
          first.revisionId,
          "a".repeat(64),
          JSON.stringify(document),
          f.now,
        ),
    ),
  );
  const excessive = await f.request(1, f.refA, history);
  assert.equal(excessive.status, 503);
  assert.deepEqual(await excessive.json(), { error: "outcome_unconfirmed" });
  assert.equal(await f.count("workspace_revisions"), 201);
  assert.equal(await f.count("workspace_draft_operations"), 1);
});

test("actual Workerd fetch: bound identity, canonical routes, and exact save/receipt/history/reopen", async () => {
  const f = await fixture();
  const binding = await f.workerRequest(1, undefined, "/api/workspace/account-binding");
  assert.equal(binding.status, 200);
  const verified = await binding.json();
  assert.equal(verified.accountRef, f.refA);
  assert.deepEqual(Object.keys(verified).sort(), ["accountRef", "expiresAt", "status"]);
  assert.match(binding.headers.get("Cache-Control"), /no-store/);
  const list = await f.workerRequest(1, f.refA, "/api/projects");
  assert.deepEqual(
    (await list.json()).projects.map((p) => p.id),
    [f.project.id],
  );
  const draftPath = f.path + "/draft";
  const receiptPath = draftPath + "/operations/" + f.draft.operationId;
  const initial = await f.workerRequest(1, f.refA, receiptPath);
  assert.deepEqual(await initial.json(), { status: "not_recorded" });
  const saved = await f.workerRequest(1, f.refA, draftPath, "POST", f.draft);
  assert.equal(saved.status, 200);
  const ack = await saved.json();
  assert.equal(ack.draftVersion, 1);
  const rotated = await f.workerRequest(3, undefined, "/api/workspace/account-binding");
  assert.equal((await rotated.json()).accountRef, f.refA);
  const checked = await f.workerRequest(3, f.refA, receiptPath);
  assert.deepEqual(await checked.json(), { status: "recorded", ...ack });
  const history = await f.workerRequest(3, f.refA, f.path + "/history");
  assert.equal(history.status, 200);
  const entries = await history.json();
  assert.equal(entries.revisionId, ack.revisionId);
  assert.deepEqual(
    entries.revisions.map((x) => x.revisionId),
    [ack.revisionId],
  );
  const reopened = await f.workerRequest(3, f.refA, f.path);
  assert.equal((await reopened.json()).project.revision.html, document.html);
  assert.equal(await f.count("workspace_draft_operations"), 1);
  assert.equal(await f.count("workspace_revisions"), 1);
});

test("actual Workerd fetch: wrong owner, wrong origin, revoked cookie and unsupported route fail closed", async () => {
  const f = await fixture();
  const path = f.path + "/draft";
  const rejected = await f.workerRequest(2, f.refA, path, "POST", f.draft);
  assert.equal(rejected.status, 409);
  assert.deepEqual(await rejected.json(), { error: "session_changed" });
  assert.equal((await f.workerRequest(2, f.refB, f.path + "/history")).status, 404);
  const wrongOrigin = await f.workerRequest(1, f.refA, path, "POST", f.draft, {
    Origin: "https://other.example.invalid",
  });
  assert.equal(wrongOrigin.status, 403);
  const withoutMutation = await f.workerRequest(1, f.refA, path, "POST", f.draft, {
    "X-Liveward-Mutation": "0",
  });
  assert.equal(withoutMutation.status, 403);
  await write("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", f.digests[1]);
  assert.equal((await f.workerRequest(1, f.refA, f.path)).status, 401);
  assert.equal((await f.workerRequest(1, undefined, "/api/account-binding")).status, 404);
  await f.unchanged();
});

test("actual Workerd fetch: create and brief CAS are scoped and idempotent", async () => {
  const f = await fixture();
  const request = {
    operationId: id(),
    title: "Created in Workerd",
    brief: "Initial synthetic brief",
  };
  const created = await f.workerRequest(1, f.refA, "/api/projects", "POST", request);
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const replay = await f.workerRequest(3, f.refA, "/api/projects", "POST", request);
  assert.equal(replay.status, 201);
  assert.deepEqual(await replay.json(), { project });
  const path = "/api/projects/" + project.id;
  const update = { operationId: id(), expectedInputVersion: 1, brief: "Updated synthetic brief" };
  const patched = await f.workerRequest(3, f.refA, path, "PATCH", update);
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).project.inputVersion, 2);
  assert.equal(
    (await f.workerRequest(1, f.refA, path, "PATCH", { ...update, operationId: id() })).status,
    409,
  );
  assert.equal((await f.workerRequest(2, f.refB, path, "PATCH", update)).status, 404);
  assert.equal((await f.workerRequest(2, f.refB, path)).status, 404);
  const current = await f.workerRequest(1, f.refA, path);
  assert.equal((await current.json()).project.brief, update.brief);
  assert.equal(await f.count("workspace_projects"), 2);
  assert.equal(await f.count("workspace_operations"), 3);
  assert.equal(await f.count("workspace_draft_operations"), 0);
});

test("actual Workerd fetch: captured client list/history remain scoped and stale History cannot repaint R2", async () => {
  const f = await fixture();
  let cookie = 1,
    held,
    release,
    started,
    pending = null;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => f.now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => {},
    readBinding: async () =>
      (await f.workerRequest(cookie, undefined, "/api/workspace/account-binding")).json(),
  });
  await controller.refresh();
  const capture = captureBoundStudioTransport({
    mode: "test",
    controller,
    transport: async (path, init) => {
      const response = await f.workerDispatch(cookie, path, init);
      if (held && path.endsWith("/history")) {
        started();
        await hold;
      }
      return response;
    },
  });
  const client = createStudioSaveClient({
    mode: "test",
    ...capture,
    allowTransfer: () => true,
    journal: {
      read: async () => pending,
      reserve: async (r) => {
        pending = r;
        return true;
      },
      clear: async () => {
        pending = null;
        return true;
      },
    },
  });
  assert.deepEqual(
    (await client.list()).projects.map((p) => p.id),
    [f.project.id],
  );
  assert.deepEqual(await client.history(f.project.id), {
    status: "ok",
    projectId: f.project.id,
    revisionId: null,
    draftVersion: 0,
    revisions: [],
  });
  const r1 = await client.save({
    projectId: f.project.id,
    baseRevisionId: null,
    draftVersion: 0,
    html: document.html,
  });
  assert.equal(r1.status, "confirmed");
  held = true;
  const late = client.history(f.project.id);
  await waiting;
  const html2 = "<html><body>Second local synthetic draft</body></html>";
  const r2 = await client.save({
    projectId: f.project.id,
    baseRevisionId: r1.revisionId,
    draftVersion: 1,
    html: html2,
  });
  assert.equal(r2.status, "confirmed");
  release();
  assert.deepEqual(await late, { status: "stale_history" });
  held = false;
  assert.equal((await client.history(f.project.id)).revisionId, r2.revisionId);
  assert.equal((await client.reopen(f.project.id)).project.revision.html, html2);
  assert.equal(await f.count("workspace_draft_operations"), 2);
  assert.equal(await f.count("workspace_revisions"), 2);
  cookie = 2;
  assert.deepEqual(await client.list(), { status: "session_changed" });
  assert.deepEqual(await client.history(f.project.id), { status: "session_changed" });
  assert.equal(await f.count("workspace_draft_operations"), 2);
  capture.close();
  controller.dispose();
});

test("actual Workerd fetch: captured create/brief original receipt is idempotent and not current draft authority", async () => {
  const f = await fixture();
  let cookie = 1,
    loseCreate = true,
    posts = 0,
    patches = 0;
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => f.now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => {},
    readBinding: async () =>
      (await f.workerRequest(cookie, undefined, "/api/workspace/account-binding")).json(),
  });
  await controller.refresh();
  const capture = captureBoundStudioTransport({
    mode: "test",
    controller,
    transport: async (path, init) => {
      if (init.method === "POST") posts++;
      if (init.method === "PATCH") patches++;
      const response = await f.workerDispatch(cookie, path, init);
      if (init.method === "POST" && loseCreate) {
        loseCreate = false;
        assert.equal(response.status, 201);
        await response.arrayBuffer();
        throw Error("synthetic lost create acknowledgement");
      }
      return response;
    },
  });
  const client = createStudioSaveClient({
    mode: "test",
    ...capture,
    allowBriefTransfer: () => true,
    journal: {
      read() {
        throw Error("journal not needed for explicit brief");
      },
    },
  });
  const intent = { operationId: id(), title: "Captured create", brief: "Initial" };
  assert.deepEqual(await client.createProject(intent), { status: "outcome_unconfirmed" });
  assert.equal(posts, 1);
  assert.equal(await f.count("workspace_projects"), 2);
  const created = await client.createProject(intent);
  assert.equal(created.status, "accepted");
  assert.equal(posts, 2);
  assert.equal(await f.count("workspace_projects"), 2);
  const path = "/api/projects/" + created.projectId;
  const r = await f.workerRequest(1, f.refA, path + "/draft", "POST", {
    ...f.draft,
    operationId: id(),
  });
  assert.equal(r.status, 200);
  const saved = await r.json();
  const first = {
    projectId: created.projectId,
    operationId: id(),
    expectedInputVersion: 1,
    brief: "First",
  };
  const second = { ...first, operationId: id(), expectedInputVersion: 2, brief: "Second" };
  assert.equal((await client.saveBrief(first)).inputVersion, 2);
  assert.equal((await client.saveBrief(second)).inputVersion, 3);
  const old = await client.saveBrief(first);
  assert.equal(old.status, "accepted");
  assert.equal(old.inputVersion, 2);
  assert.equal(Object.hasOwn(old, "revisionId"), false);
  const active = (await client.reopen(created.projectId)).project;
  assert.equal(active.inputVersion, 3);
  assert.equal(active.brief, "Second");
  assert.equal(active.revisionId, saved.revisionId);
  assert.equal(active.revision.html, document.html);
  assert.deepEqual(await client.saveBrief({ ...first, operationId: id() }), { status: "conflict" });
  assert.equal(patches, 4);
  assert.equal(await f.count("workspace_operations"), 4);
  cookie = 2;
  assert.deepEqual(
    await client.saveBrief({ ...second, operationId: id(), expectedInputVersion: 3 }),
    { status: "session_changed" },
  );
  assert.equal(await f.count("workspace_operations"), 4);
  assert.equal(await f.count("workspace_draft_operations"), 1);
  capture.close();
  controller.dispose();
});

test("late session revocation after authoritative read suppresses private document", async () => {
  const f = await fixture();
  assert.equal((await f.request(1, f.refA, f.path + "/draft", "POST", f.draft)).status, 200);
  f.afterRace(() =>
    write("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", f.digests[1]),
  );
  const response = await f.request(1, f.refA, f.path);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "session_ended" });
  const fresh = await f.request(3, f.refA, f.path);
  assert.equal(fresh.status, 200);
  assert.equal((await fresh.json()).project.revision.html, document.html);
});
test("late revocation after committed Save withholds receipt without undo or second write", async () => {
  const f = await fixture();
  f.afterRace(() =>
    write("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?", f.digests[1]),
  );
  const response = await f.request(1, f.refA, f.path + "/draft", "POST", f.draft);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "session_ended" });
  assert.equal(await f.count("workspace_draft_operations"), 1);
  assert.equal(await f.count("workspace_revisions"), 1);
  const receipt = await f.request(3, f.refA, f.path + "/draft/operations/" + f.draft.operationId);
  assert.equal(receipt.status, 200);
  const confirmed = await receipt.json();
  assert.equal(confirmed.status, "recorded");
  const reopened = (await (await f.request(3, f.refA, f.path)).json()).project;
  assert.equal(reopened.revisionId, confirmed.revisionId);
  assert.equal(reopened.revision.html, document.html);
  assert.equal(await f.count("workspace_revisions"), 1);
});

test("primary unavailable after committed Save reports unconfirmed; exact receipt is recoverable", async () => {
  const f = await fixture();
  f.afterRace(() => f.primaryFailure(true));
  const response = await f.request(1, f.refA, f.path + "/draft", "POST", f.draft);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "outcome_unconfirmed" });
  assert.equal(await f.count("workspace_revisions"), 1);
  f.primaryFailure(false);
  const r = await f.request(3, f.refA, f.path + "/draft/operations/" + f.draft.operationId);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "recorded");
  assert.equal(await f.count("workspace_revisions"), 1);
});
test("parallel account reads on shared HTTP constructor never reuse another request owner", async () => {
  const f = await fixture();
  const b = await f.request(2, f.refB, "/api/projects", "POST", {
    operationId: id(),
    title: "B",
    brief: "private B",
  });
  assert.equal(b.status, 201);
  const bPath = "/api/projects/" + (await b.json()).project.id;
  let entered, release;
  const pending = new Promise((resolve) => {
    entered = resolve;
  });
  const proceed = new Promise((resolve) => {
    release = resolve;
  });
  f.afterRace(async () => {
    entered();
    await proceed;
  });
  const aRead = f.request(1, f.refA, f.path);
  await pending;
  try {
    const bRead = await f.request(2, f.refB, bPath);
    assert.equal(bRead.status, 200);
    assert.equal((await bRead.json()).project.brief, "private B");
  } finally {
    release();
  }
  const a = await aRead;
  assert.equal(a.status, 200);
  assert.equal((await a.json()).project.brief, "private A");
});

test("mounted workspace rejects mixed credentials and malformed identity envelope before any write", async () => {
  const f = await fixture();
  const routes = [
    ["/api/workspace/account-binding", undefined, "GET"],
    ["/api/projects", f.refA, "GET"],
    [
      "/api/projects",
      f.refA,
      "POST",
      { operationId: id(), title: "Must not create", brief: "private" },
    ],
    [f.path, f.refA, "GET"],
    [f.path, f.refA, "PATCH", f.patch],
    [f.path + "/history", f.refA, "GET"],
    [f.path + "/draft", f.refA, "POST", f.draft],
    [f.path + "/draft/operations/" + f.draft.operationId, f.refA, "GET"],
  ];
  for (const [path, ref, method, body] of routes) {
    const response = await f.workerRequest(1, ref, path, method, body, {
      Authorization: "Bearer fixture-not-a-real-token",
    });
    assert.equal(response.status, 403, method + " " + path);
    assert.deepEqual(await response.json(), { error: "forbidden" });
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  }
  await f.unchanged();
});

test("mounted workspace denies ambiguous public session cookie before resolving identity", async () => {
  const f = await fixture();
  for (const Cookie of [
    "__Host-liveward_session=" + f.tokens[1] + "; __Host-liveward_session =" + f.tokens[2],
    "__Host-liveward_session =" + f.tokens[2] + "; __Host-liveward_session=" + f.tokens[1],
    "__Host-liveward_session=" + f.tokens[1] + "; __Host-liveward_session",
    "__Host-liveward_session=" + f.tokens[1] + "; __Host-liveward_session=" + f.tokens[2],
  ]) {
    const identity = await f.workerRequest(
      1,
      undefined,
      "/api/workspace/account-binding",
      "GET",
      undefined,
      { Cookie },
    );
    assert.equal(identity.status, 401);
    assert.deepEqual(await identity.json(), { status: "anonymous" });
    const read = await f.workerRequest(1, f.refA, f.path, "GET", undefined, { Cookie });
    assert.equal(read.status, 401);
    assert.deepEqual(await read.json(), { error: "session_ended" });
    const save = await f.workerRequest(1, f.refA, f.path + "/draft", "POST", f.draft, { Cookie });
    assert.equal(save.status, 401);
    assert.deepEqual(await save.json(), { error: "session_ended" });
  }
  await f.unchanged();
  const clean = await f.workerRequest(1, f.refA, f.path, "GET", undefined, {
    Cookie: "unrelated=1; __Host-liveward_session=" + f.tokens[1] + "; theme=light",
  });
  assert.equal(clean.status, 200);
  assert.equal((await clean.json()).project.brief, "private A");
});

test("workspace rejects present but empty or foreign origin headers", async () => {
  const f = await fixture();
  for (const headers of [
    { Origin: "" },
    { Origin: "https://foreign.example.invalid" },
    { "Sec-Fetch-Site": "" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    for (const [path, ref] of [
      ["/api/workspace/account-binding", undefined],
      [f.path, f.refA],
    ]) {
      // Workerd transport may strip empty headers; direct Request preserves
      // explicit presence while still using real D1. Nonempty foreign values
      // also exercise the actual mounted Worker route.
      const response = await f.handle(
        new Request(origin + path, {
          headers: {
            Cookie: "__Host-liveward_session=" + f.tokens[1],
            Origin: origin,
            "Sec-Fetch-Site": "same-origin",
            ...(ref ? { "X-Liveward-Account-Ref": ref } : {}),
            ...headers,
          },
        }),
      );
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { error: "forbidden" });
      if (!Object.values(headers).includes("")) {
        const mounted = await f.workerRequest(1, ref, path, "GET", undefined, headers);
        assert.equal(mounted.status, 403);
        assert.deepEqual(await mounted.json(), { error: "forbidden" });
      }
    }
  }
  await f.unchanged();
});

// #69 one-section edit on actual local D1 (Miniflare). Section editing is a
// switch that defaults off: the Workerd entry above never passes it, so the
// same routes there are 404. Synthetic accounts and sessions; no inference.
test("real D1: one-section preview, apply, replay, stale, undo and reopen; off in Workerd", async () => {
  const f = await fixture();
  const manifest = {
    id: "draft",
    sectionContractVersion: 1,
    sections: [
      {
        id: "hero",
        kind: "hero",
        fields: { title: "Corner Cafe", ctaLabel: "Visit", ctaTarget: "contact" },
      },
      { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
    ],
  };
  const seeded = await createRevisionStore(db, { expectedAccountId: f.a }).apply({
    sessionDigest: f.digests[1],
    now: f.now,
    operationId: id(),
    projectId: f.project.id,
    baseRevisionId: null,
    draftVersion: 0,
    revision: manifest,
  });
  assert.equal(seeded.status, "ok");
  const B = seeded.revisionId;
  const on = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db,
    key: new Uint8Array(32).fill(9),
    clock: () => f.now,
    sectionEditing: true,
  });
  const call = async (route, method = "GET", body) => {
    const res = await on(
      new Request(origin + f.path + route, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + f.tokens[1],
          Origin: origin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Account-Ref": f.refA,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return [res.status, await res.json()];
  };
  const revisions = async () => await f.count("workspace_revisions");
  const hero = { sectionId: "hero", changes: { title: "New heading" } };
  const [ps, preview] = await call("/draft/section-preview", "POST", {
    baseRevisionId: B,
    ...hero,
  });
  assert.equal(ps, 200);
  assert.equal(preview.revision.sections[0].fields.title, "New heading");
  assert.deepEqual(preview.revision.sections[1], manifest.sections[1]);
  assert.equal(await revisions(), 1);
  const apply = { operationId: id(), baseRevisionId: B, draftVersion: 1, ...hero };
  const [as, applied] = await call("/draft/section", "POST", apply);
  assert.deepEqual([as, applied.draftVersion], [200, 2]);
  assert.deepEqual(await call("/draft/section", "POST", apply), [200, applied]);
  assert.deepEqual(await call("/draft/operations/" + apply.operationId), [
    200,
    { status: "recorded", ...applied },
  ]);
  assert.deepEqual(await call("/draft/section", "POST", { ...apply, operationId: id() }), [
    409,
    { error: "conflict" },
  ]);
  assert.equal(await revisions(), 2);
  const [rs, old] = await call("/revisions/" + B);
  assert.equal(rs, 200);
  assert.equal(old.revision.sections[0].fields.title, "Corner Cafe");
  const undo = { operationId: id(), revisionId: applied.revisionId, draftVersion: 2 };
  assert.deepEqual(await call("/draft/undo", "POST", undo), [
    200,
    { revisionId: B, draftVersion: 3 },
  ]);
  assert.deepEqual(await call("/draft/undo", "POST", undo), [
    200,
    { revisionId: B, draftVersion: 3 },
  ]);
  assert.deepEqual(await call("/draft/section", "POST", { ...apply, operationId: id() }), [
    409,
    { error: "conflict" },
  ]);
  // At the first revision: explicit nothing_to_undo; a stale view stays a conflict.
  assert.deepEqual(
    await call("/draft/undo", "POST", { operationId: id(), revisionId: B, draftVersion: 3 }),
    [409, { error: "nothing_to_undo" }],
  );
  assert.deepEqual(
    await call("/draft/undo", "POST", { operationId: id(), revisionId: B, draftVersion: 1 }),
    [409, { error: "conflict" }],
  );
  // Exact reopen through the ordinary handler (switch off) and session 3.
  const reopened = await (await f.request(3, f.refA, f.path)).json();
  assert.deepEqual(reopened.project.revision, { ...manifest, id: "rev-" + B });
  assert.equal(reopened.project.draftVersion, 3);
  // Actual Workerd fetch loads the new modules and keeps the routes off.
  for (const [route, method, body] of [
    ["/revisions/" + B, "GET"],
    ["/draft/section", "POST", { ...apply, operationId: id(), draftVersion: 3 }],
    ["/draft/undo", "POST", { operationId: id(), revisionId: B, draftVersion: 3 }],
  ]) {
    const res = await f.workerRequest(1, f.refA, f.path + route, method, body);
    assert.deepEqual([res.status, await res.json()], [404, { error: "not_found" }]);
  }
  assert.equal(await revisions(), 2);
});
