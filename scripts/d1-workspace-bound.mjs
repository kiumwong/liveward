// Local-only real Workerd/D1 integration contract. Synthetic accounts, no
// network provider, production route, migration, or real user content.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before, after } from "node:test";
import { Miniflare } from "miniflare";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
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
  // Only intercept the scoped SQL write/read, AFTER the real two binding
  // lookups. The SQL and transactional batch continue on actual local D1.
  const beforeScoped = async () => {
    const action = race;
    race = null;
    if (action) await action();
  };
  const wrapped = {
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
              return bound.all();
            },
          };
        },
      };
    },
    async batch(statements) {
      await beforeScoped();
      return db.batch(statements.map((x) => x.statement));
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
    request,
    dispatch,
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
