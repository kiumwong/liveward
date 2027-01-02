import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createProjectRevisionRestore } from "../src/workspace/project-revision-restore.mjs";
import { ORIGINAL_THEME } from "../public/section-theme.mjs";
import { PALETTE_PRESETS } from "../public/join/palette-studio.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";

const origin = "https://studio.example.invalid";
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const uid = () => crypto.randomUUID();
const document = { documentContractVersion: 1, html: "<html><body>Private</body></html>" };

async function fixture(t) {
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
    sectionEditing: true,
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

// #69 section edit over the bound account API, on in-memory SQLite with the
// real schema and SQL. Synthetic accounts and sessions only; no inference.
const base = () => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});
async function seeded(t) {
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  assert.equal(created.status, 201);
  const projectId = (await created.json()).project.id;
  // The account API can't yet write a manifest (account generation returns
  // HTML), so the synthetic structured site is stored directly.
  const store = createRevisionStore(f.db, { expectedAccountId: f.a });
  const first = await store.apply({
    sessionDigest: f.digests[1],
    now: f.now,
    operationId: uid(),
    projectId,
    baseRevisionId: null,
    draftVersion: 0,
    revision: base(),
  });
  assert.equal(first.status, "ok");
  const path = "/api/projects/" + projectId;
  const count = () =>
    f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(projectId)
      .n;
  const pointer = () => ({
    ...f.sql
      .prepare("SELECT revision_id, draft_version FROM workspace_projects WHERE id=?")
      .get(projectId),
  });
  const call = async (route, method, body, n = 1, ref = f.refA) => {
    const res = await f.request(n, ref, path + route, method, body);
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { ...f, projectId, path, base: first.revisionId, count, pointer, call };
}

test("hero example: preview writes nothing, apply once, replay, lost ack, stale, undo, reopen", async (t) => {
  const f = await seeded(t);
  const B = f.base;
  const hero = { sectionId: "hero", changes: { title: "New heading" } };

  // Preview (and so Cancel) leaves the store unchanged.
  const preview = await f.call("/draft/section-preview", "POST", { baseRevisionId: B, ...hero });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.revision.id, "rev-candidate");
  assert.equal(preview.body.revision.sections[0].fields.title, "New heading");
  assert.deepEqual(preview.body.revision.sections[1], base().sections[1]);
  assert.match(preview.body.html, /New heading/);
  assert.doesNotMatch(preview.body.html, /<script/i);
  assert.equal(preview.headers.get("Cache-Control"), "no-store, private");
  assert.equal(f.count(), 1);
  assert.deepEqual(f.pointer(), { revision_id: B, draft_version: 1 });

  // Apply v1 -> v2.
  const apply = { operationId: uid(), baseRevisionId: B, draftVersion: 1, ...hero };
  const applied = await f.call("/draft/section", "POST", apply);
  assert.equal(applied.status, 200);
  assert.equal(applied.body.draftVersion, 2);
  const N = applied.body.revisionId;
  assert.notEqual(N, B);
  assert.equal(f.count(), 2);
  const read = (await f.call("", "GET")).body.project;
  assert.equal(read.revisionId, N);
  assert.equal(read.draftVersion, 2);
  assert.equal(read.revision.sections[0].fields.title, "New heading");
  assert.equal(read.revision.sections[0].fields.ctaTarget, "contact");
  assert.deepEqual(read.revision.sections[1], base().sections[1], "contact is untouched");

  // Duplicate request: same receipt, nothing new written.
  assert.deepEqual(await f.call("/draft/section", "POST", apply), applied);
  assert.equal(f.count(), 2);
  // Lost acknowledgement: the operation reads back as recorded.
  assert.deepEqual((await f.call("/draft/operations/" + apply.operationId, "GET")).body, {
    status: "recorded",
    revisionId: N,
    draftVersion: 2,
  });
  // Same operation ID with a different edit is a conflict, never a silent overwrite.
  const reused = await f.call("/draft/section", "POST", {
    ...apply,
    changes: { title: "Other" },
  });
  assert.deepEqual([reused.status, reused.body], [409, { error: "conflict" }]);
  // Stale edit from an old tab.
  const stale = await f.call("/draft/section", "POST", { ...apply, operationId: uid() });
  assert.deepEqual([stale.status, stale.body], [409, { error: "conflict" }]);
  assert.equal(f.count(), 2);

  // Reading the old revision for preview doesn't move the draft.
  const old = await f.call("/revisions/" + B, "GET");
  assert.equal(old.status, 200);
  assert.equal(old.body.revision.id, "rev-" + B);
  assert.equal(old.body.revision.sections[0].fields.title, "Corner Cafe");
  assert.match(old.body.html, /Corner Cafe/);
  assert.deepEqual(f.pointer(), { revision_id: N, draft_version: 2 });

  // Undo v2 -> v3 restores the original revision; replay returns the same receipt.
  const undo = { operationId: uid(), revisionId: N, draftVersion: 2 };
  const undone = await f.call("/draft/undo", "POST", undo);
  assert.deepEqual([undone.status, undone.body], [200, { revisionId: B, draftVersion: 3 }]);
  assert.deepEqual(await f.call("/draft/undo", "POST", undo), undone);
  assert.deepEqual(f.pointer(), { revision_id: B, draft_version: 3 });
  // The old v1 edit still conflicts after Undo, even though the ID matches again.
  const again = await f.call("/draft/section", "POST", { ...apply, operationId: uid() });
  assert.deepEqual([again.status, again.body], [409, { error: "conflict" }]);
  // A stale view and "nothing to undo" are distinct outcomes (#69 8102759500).
  const staleUndo = await f.call("/draft/undo", "POST", { ...undo, operationId: uid() });
  assert.deepEqual([staleUndo.status, staleUndo.body], [409, { error: "conflict" }]);
  // Current view at the first revision: nothing before it.
  const firstOp = { operationId: uid(), revisionId: B, draftVersion: 3 };
  const first = await f.call("/draft/undo", "POST", firstOp);
  assert.deepEqual([first.status, first.body], [409, { error: "nothing_to_undo" }]);
  // Stable on retry, and nothing is recorded or moved.
  assert.deepEqual(await f.call("/draft/undo", "POST", firstOp), first);
  assert.deepEqual(f.pointer(), { revision_id: B, draft_version: 3 });
  // A stale view of the first revision is still a conflict, not nothing_to_undo.
  const staleFirst = await f.call("/draft/undo", "POST", {
    ...firstOp,
    operationId: uid(),
    draftVersion: 1,
  });
  assert.deepEqual([staleFirst.status, staleFirst.body], [409, { error: "conflict" }]);

  // Exact reopen from a fresh handler and session of the same account.
  const fresh = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db: f.db,
    key: new Uint8Array(32).fill(7),
    clock: () => f.now,
    sectionEditing: true,
  });
  const reopened = await (
    await fresh(
      new Request(origin + f.path, {
        headers: {
          Cookie: "__Host-liveward_session=" + token(3),
          Origin: origin,
          "X-Liveward-Account-Ref": f.refA,
        },
      }),
    )
  ).json();
  assert.deepEqual(reopened.project.revision, { ...base(), id: "rev-" + B });
  assert.equal(reopened.project.draftVersion, 3);
});

test("colours (#68): preview, one Apply, replay, stale, text edit, Undo, Redo, restore, Reset", async (t) => {
  const f = await seeded(t);
  const B = f.base;
  const theme = { ...PALETTE_PRESETS.find((p) => p.name === "Ocean").palette };
  const original = (await f.call("/revisions/" + B, "GET")).body.html;
  const head = async () => (await f.call("", "GET")).body.project;
  const html = async (r) => (await f.call("/revisions/" + r, "GET")).body.html;

  // Preview, and so Cancel, writes nothing.
  const preview = await f.call("/draft/theme-preview", "POST", { baseRevisionId: B, theme });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.revision, { ...base(), id: "rev-candidate", theme });
  assert.equal(f.count(), 1);
  assert.deepEqual(f.pointer(), { revision_id: B, draft_version: 1 });

  // Apply writes one immutable draft that reopens as exactly what was previewed.
  const apply = { operationId: uid(), baseRevisionId: B, draftVersion: 1, theme };
  const applied = await f.call("/draft/theme", "POST", apply);
  assert.deepEqual([applied.status, applied.body.draftVersion], [200, 2]);
  const N = applied.body.revisionId;
  assert.equal(f.count(), 2);
  assert.deepEqual((await head()).revision, { ...base(), id: "rev-" + N, theme });
  assert.equal(await html(N), preview.body.html);
  assert.equal(await html(B), original, "the earlier version still renders as it did");

  // Same receipt on replay and Check; a stale tab, a reused ID and an
  // unchanged palette write nothing.
  assert.deepEqual(await f.call("/draft/theme", "POST", apply), applied);
  assert.deepEqual((await f.call("/draft/operations/" + apply.operationId, "GET")).body, {
    status: "recorded",
    ...applied.body,
  });
  const midnight = { ...PALETTE_PRESETS.find((p) => p.name === "Midnight").palette };
  for (const body of [
    { ...apply, operationId: uid() },
    { ...apply, theme: midnight },
  ])
    assert.deepEqual((await f.call("/draft/theme", "POST", body)).body, { error: "conflict" });
  const same = { operationId: uid(), baseRevisionId: N, draftVersion: 2, theme };
  assert.deepEqual((await f.call("/draft/theme", "POST", same)).body, {
    error: "invalid_edit",
    code: "empty_edit",
  });
  assert.equal(f.count(), 2);

  // A text edit keeps the colours; Undo and Redo move through both.
  const text = await f.call("/draft/section", "POST", {
    operationId: uid(),
    baseRevisionId: N,
    draftVersion: 2,
    sectionId: "hero",
    changes: { title: "New heading" },
  });
  assert.equal(text.status, 200);
  assert.deepEqual((await head()).revision.theme, theme);
  const undo = (revisionId, draftVersion) =>
    f.call("/draft/undo", "POST", { operationId: uid(), revisionId, draftVersion });
  assert.equal((await undo(text.body.revisionId, 3)).body.revisionId, N);
  assert.equal((await undo(N, 4)).body.revisionId, B);
  assert.equal(Object.hasOwn((await head()).revision, "theme"), false);
  const redone = await f.call("/draft/redo", "POST", {
    operationId: uid(),
    revisionId: B,
    draftVersion: 5,
    targetRevisionId: N,
  });
  assert.equal(redone.status, 200);
  assert.equal(await html(redone.body.revisionId), preview.body.html);

  // Reset previews and stores the original page, byte for byte.
  const resetPreview = await f.call("/draft/theme-preview", "POST", {
    baseRevisionId: redone.body.revisionId,
    theme: { ...ORIGINAL_THEME },
  });
  assert.equal(resetPreview.body.html, original);
  const reset = await f.call("/draft/theme", "POST", {
    operationId: uid(),
    baseRevisionId: redone.body.revisionId,
    draftVersion: 6,
    theme: { ...ORIGINAL_THEME },
  });
  assert.equal(reset.status, 200);
  assert.equal(await html(reset.body.revisionId), original);

  // Restoring the coloured version from history brings the colours back.
  const restored = await createProjectRevisionRestore(f.db, {
    revisions: createRevisionStore(f.db, { expectedAccountId: f.a }),
    expectedAccountId: f.a,
  }).restore({
    sessionDigest: f.digests[1],
    now: f.now,
    operationId: uid(),
    projectId: f.projectId,
    sourceRevisionId: N,
    baseRevisionId: reset.body.revisionId,
    draftVersion: 7,
  });
  assert.equal(restored.status, "ok");
  assert.equal(await html(restored.revisionId), preview.body.html);
});

test("colours (#68): bad themes, other accounts and HTML sites are refused with no write", async (t) => {
  const f = await seeded(t);
  const theme = { ...PALETTE_PRESETS[0].palette };
  const at = { baseRevisionId: f.base, draftVersion: 1 };
  const post = (body, ...who) =>
    f.call("/draft/theme", "POST", { operationId: uid(), ...at, ...body }, ...who);
  for (const bad of [
    null,
    {},
    { ...theme, "--bg": "red;}body{display:none" },
    { ...theme, x: 1 },
  ]) {
    const res = await post({ theme: bad });
    assert.deepEqual(
      [res.status, res.body],
      [400, { error: "invalid_edit", code: "invalid_theme" }],
    );
  }
  assert.equal((await post({ theme, extra: 1 })).body.error, "invalid_request");
  assert.equal((await post({ theme }, 2, f.refB)).status, 404);
  assert.equal((await post({ theme }, 1, f.refB)).body.error, "session_changed");
  assert.equal(f.count(), 1);

  const saved = await f.call("/draft", "POST", { operationId: uid(), ...at, document });
  assert.equal(saved.status, 200);
  const html = await post({ baseRevisionId: saved.body.revisionId, draftVersion: 2, theme });
  assert.deepEqual([html.status, html.body], [409, { error: "not_structured" }]);
  assert.equal(f.count(), 2);
});

test("invalid section edits are refused with fixed codes and write nothing", async (t) => {
  const f = await seeded(t);
  const cases = [
    [{ sectionId: "hero", changes: { heading: "x" } }, "invalid_field"],
    [{ sectionId: "hero", changes: { title: "<b>x</b>" } }, "invalid_text"],
    [{ sectionId: "hero", changes: { title: " " } }, "invalid_text"],
    [{ sectionId: "hero", changes: { ctaTarget: "nowhere" } }, "invalid_cta_target"],
    [{ sectionId: "hero", changes: { ctaTarget: "hero" } }, "self_cta"],
    [{ sectionId: "contact", changes: {} }, "empty_edit"],
    [{ sectionId: "menu", changes: { title: "x" } }, "unknown_section"],
    [{ sectionId: "Hero!", changes: { title: "x" } }, "unknown_section"],
  ];
  for (const [edit, code] of cases) {
    for (const [route, extra] of [
      ["/draft/section-preview", {}],
      ["/draft/section", { operationId: uid(), draftVersion: 1 }],
    ]) {
      const res = await f.call(route, "POST", { baseRevisionId: f.base, ...extra, ...edit });
      assert.deepEqual([res.status, res.body], [400, { error: "invalid_edit", code }], code);
      assert.doesNotMatch(JSON.stringify(res.body), /<b>|nowhere/);
    }
  }
  // Malformed requests.
  for (const body of [
    { baseRevisionId: f.base, sectionId: "hero" },
    { baseRevisionId: "rev-" + f.base, sectionId: "hero", changes: { title: "x" } },
    { baseRevisionId: f.base, sectionId: "hero", changes: { title: "x" }, extra: 1 },
  ])
    assert.equal((await f.call("/draft/section-preview", "POST", body)).status, 400);
  assert.equal(
    (
      await f.call("/draft/section", "POST", {
        operationId: uid(),
        baseRevisionId: f.base,
        draftVersion: 0,
        sectionId: "hero",
        changes: { title: "x" },
      })
    ).status,
    400,
  );
  assert.equal((await f.call("/draft/section", "GET")).status, 405);
  assert.equal(f.count(), 1);
  assert.deepEqual(f.pointer(), { revision_id: f.base, draft_version: 1 });
});

test("section routes stay inside the owner's project and leave HTML sites alone", async (t) => {
  const f = await seeded(t);
  const edit = { sectionId: "hero", changes: { title: "Taken" } };
  // Another account: not found for reads, previews and applies.
  assert.equal((await f.call("/revisions/" + f.base, "GET", undefined, 2, f.refB)).status, 404);
  const foreign = await f.call(
    "/draft/section",
    "POST",
    { operationId: uid(), baseRevisionId: f.base, draftVersion: 1, ...edit },
    2,
    f.refB,
  );
  assert.equal(foreign.status, 404);
  // Wrong displayed account.
  assert.equal((await f.call("/revisions/" + f.base, "GET", undefined, 2, f.refA)).status, 409);
  // A revision of another project of the same account is not found here.
  const other = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Salon",
    brief: "A salon",
  });
  const otherPath = "/api/projects/" + (await other.json()).project.id;
  assert.equal((await f.request(1, f.refA, otherPath + "/revisions/" + f.base)).status, 404);
  const crossed = await f.request(1, f.refA, otherPath + "/draft/section", "POST", {
    operationId: uid(),
    baseRevisionId: f.base,
    draftVersion: 1,
    ...edit,
  });
  assert.equal(crossed.status, 404);
  // An HTML document project keeps its own path; no section structure is guessed.
  const saved = await f.request(1, f.refA, otherPath + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    document,
  });
  const { revisionId } = await saved.json();
  const html = await f.request(1, f.refA, otherPath + "/revisions/" + revisionId);
  assert.equal((await html.json()).html, document.html);
  for (const [route, extra] of [
    ["/draft/section-preview", {}],
    ["/draft/section", { operationId: uid(), draftVersion: 1 }],
  ]) {
    const res = await f.request(1, f.refA, otherPath + route, "POST", {
      baseRevisionId: revisionId,
      ...extra,
      ...edit,
    });
    assert.deepEqual([res.status, await res.json()], [409, { error: "not_structured" }]);
  }
  assert.equal(f.count(), 1);
});

test("two tabs applying different edits on the same base: exactly one wins", async (t) => {
  const f = await seeded(t);
  const results = await Promise.all(
    ["First tab", "Second tab"].map((title) =>
      f.call("/draft/section", "POST", {
        operationId: uid(),
        baseRevisionId: f.base,
        draftVersion: 1,
        sectionId: "hero",
        changes: { title },
      }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(f.count(), 2);
  assert.equal(f.pointer().draft_version, 2);
});

test("section routes don't exist unless section editing is switched on", async (t) => {
  const f = await seeded(t);
  for (const sectionEditing of [undefined, false, "true", 1]) {
    const off = await createBoundWorkspaceHttp({
      mode: "test",
      studioOrigin: origin,
      db: f.db,
      key: new Uint8Array(32).fill(7),
      clock: () => f.now,
      ...(sectionEditing === undefined ? {} : { sectionEditing }),
    });
    for (const [route, method, body] of [
      ["/revisions/" + f.base, "GET"],
      [
        "/draft/section-preview",
        "POST",
        { baseRevisionId: f.base, sectionId: "hero", changes: { title: "x" } },
      ],
      [
        "/draft/section",
        "POST",
        {
          operationId: uid(),
          baseRevisionId: f.base,
          draftVersion: 1,
          sectionId: "hero",
          changes: { title: "x" },
        },
      ],
      ["/draft/undo", "POST", { operationId: uid(), revisionId: f.base, draftVersion: 1 }],
      ["/draft/theme-preview", "POST", { baseRevisionId: f.base, theme: { ...ORIGINAL_THEME } }],
      [
        "/draft/theme",
        "POST",
        {
          operationId: uid(),
          baseRevisionId: f.base,
          draftVersion: 1,
          theme: { ...PALETTE_PRESETS[0].palette },
        },
      ],
    ]) {
      const res = await off(
        new Request(origin + f.path + route, {
          method,
          headers: {
            Cookie: "__Host-liveward_session=" + token(1),
            Origin: origin,
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
            "X-Liveward-Account-Ref": f.refA,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
      assert.deepEqual([res.status, await res.json()], [404, { error: "not_found" }]);
    }
  }
  assert.equal(f.count(), 1);
  assert.deepEqual(f.pointer(), { revision_id: f.base, draft_version: 1 });
});

test("first Save of a section-based site stores the section revision, then edits apply to it", async (t) => {
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  const projectId = (await created.json()).project.id;
  const path = "/api/projects/" + projectId;
  const { sectionContractVersion, sections } = base();
  const revision = { sectionContractVersion, sections };
  const save = (body, n = 1) => f.request(n, f.refA, path + "/draft", "POST", body);
  const count = () =>
    f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(projectId)
      .n;

  // Malformed section revisions are refused and write nothing.
  for (const bad of [
    { ...revision, id: "draft" },
    { sectionContractVersion: 2, sections: revision.sections },
    { sectionContractVersion: 1, sections: [] },
    {
      sectionContractVersion: 1,
      sections: [{ id: "hero", kind: "hero", fields: { title: " ", body: "" } }],
    },
    {
      sectionContractVersion: 1,
      sections: [{ id: "hero", kind: "hero", fields: { title: "x", ctaLabel: "Go" } }],
    },
    {
      sectionContractVersion: 1,
      sections: [{ id: "hero", kind: "hero", fields: { title: "<b>x</b>" } }],
    },
  ]) {
    const res = await save({
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      revision: bad,
    });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  // A body with both a document and a revision is refused too.
  assert.equal(
    (
      await save({
        operationId: uid(),
        baseRevisionId: null,
        draftVersion: 0,
        revision,
        document,
      })
    ).status,
    400,
  );
  assert.equal(count(), 0);

  const operationId = uid();
  const first = await save({ operationId, baseRevisionId: null, draftVersion: 0, revision });
  assert.equal(first.status, 200);
  const receipt = await first.json();
  assert.equal(receipt.draftVersion, 1);
  // Replay of the same operation returns the same receipt and writes nothing new.
  const again = await save({ operationId, baseRevisionId: null, draftVersion: 0, revision });
  assert.deepEqual(await again.json(), receipt);
  assert.equal(count(), 1);

  // Reopen returns the stored section revision exactly.
  const reopened = await (await f.request(1, f.refA, path)).json();
  assert.deepEqual(reopened.project.revision, { id: "rev-" + receipt.revisionId, ...revision });

  // A section revision is accepted only as the first Save: later whole-revision
  // Saves are refused and write nothing; changes go through section Apply.
  const later = await save({
    operationId: uid(),
    baseRevisionId: receipt.revisionId,
    draftVersion: 1,
    revision,
  });
  assert.deepEqual([later.status, await later.json()], [400, { error: "invalid_request" }]);
  assert.equal(count(), 1);

  // The saved section site is editable section by section.
  const applied = await f.request(1, f.refA, path + "/draft/section", "POST", {
    operationId: uid(),
    baseRevisionId: receipt.revisionId,
    draftVersion: 1,
    sectionId: "hero",
    changes: { title: "Corner Cafe & Bakery" },
  });
  assert.equal(applied.status, 200);
  assert.equal((await applied.json()).draftVersion, 2);
});

test("with section editing off, Save accepts only documents", async (t) => {
  const f = await fixture(t);
  const off = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db: f.db,
    key: new Uint8Array(32).fill(7),
    clock: () => f.now,
  });
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  const projectId = (await created.json()).project.id;
  const { sectionContractVersion, sections } = base();
  const revision = { sectionContractVersion, sections };
  const res = await off(
    new Request(origin + "/api/projects/" + projectId + "/draft", {
      method: "POST",
      headers: {
        Cookie: "__Host-liveward_session=" + token(1),
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Account-Ref": f.refA,
      },
      body: JSON.stringify({ operationId: uid(), baseRevisionId: null, draftVersion: 0, revision }),
    }),
  );
  assert.equal(res.status, 400);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) AS n FROM workspace_revisions WHERE project_id=?").get(projectId)
      .n,
    0,
  );
});

// #69 P0 (Dec 31): the real journey through Studio's own save client. A
// section-based Create page saved unchanged keeps its sections, reopens in
// Studio as the same bytes, and section edits reopen too. Mocked provider.
test("Create page saved unchanged keeps its sections and reopens in Studio (#69 P0)", async (t) => {
  const { generateSections } = await import("../src/section-generation.mjs");
  const { MODELS } = await import("../src/generation.mjs");
  const { createStudioSaveClient } = await import(
    "../public/workspace-runtime/studio-save-client.mjs"
  );
  const registry = await import("../public/section-generated.mjs");
  registry.clearGeneratedSections();
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  const projectId = (await created.json()).project.id;
  const sectionContractVersion = 1;
  const sections = [
    ...base().sections.slice(0, 1),
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    ...base().sections.slice(1),
  ];
  const ai = {
    run: async () => ({
      choices: [{ message: { content: JSON.stringify({ sections }) }, finish_reason: "stop" }],
    }),
  };
  const generated = await generateSections(ai, MODELS.qwen, [], "draft");
  const { exactRepair } = await import("../src/section-generation.mjs");
  const page = exactRepair(generated.html).html; // what account Create returns
  assert.ok(registry.rememberGeneratedSections(page, generated.revision));

  const posts = [];
  const records = new Map();
  const client = createStudioSaveClient({
    mode: "test",
    allowTransfer: () => true,
    sectionsFor: registry.generatedSectionsFor,
    journal: {
      read: async (key) => records.get(key) ?? null,
      reserve: async (r) =>
        records.has(r.projectId) ? false : (records.set(r.projectId, r), true),
      clear: async (key, op) => records.get(key)?.operationId === op && records.delete(key),
    },
    transport: async (path, init) => {
      if (init.method === "POST") posts.push(JSON.parse(init.body));
      return f.request(1, f.refA, path, init.method, init.body && JSON.parse(init.body));
    },
  });

  // First Save, without reopening: stores the section revision.
  const saved = await client.save({ projectId, baseRevisionId: null, draftVersion: 0, html: page });
  assert.equal(saved.status, "confirmed");
  assert.deepEqual(Object.keys(posts[0]).sort(), [
    "baseRevisionId",
    "draftVersion",
    "operationId",
    "revision",
  ]);
  assert.deepEqual(posts[0].revision, {
    sectionContractVersion,
    sections: generated.revision.sections,
  });
  assert.equal(records.size, 0, "confirmed against the page rendered from the stored sections");
  const raw = (await (await f.request(1, f.refA, "/api/projects/" + projectId)).json()).project;
  assert.equal(raw.revision.sectionContractVersion, 1);

  // Reopen in Studio: the same bytes, marked section-based.
  const reopened = await client.reopen(projectId);
  assert.equal(reopened.status, "ok");
  assert.equal(reopened.project.structured, true);
  assert.equal(reopened.project.revision.html, page);

  // A section edit through the section routes reopens with the new heading.
  const applied = await f.request(1, f.refA, `/api/projects/${projectId}/draft/section`, "POST", {
    operationId: uid(),
    baseRevisionId: saved.revisionId,
    draftVersion: 1,
    sectionId: "hero",
    changes: { title: "Evening Cafe" },
  });
  assert.equal(applied.status, 200);
  const after = await client.reopen(projectId);
  assert.equal(after.project.draftVersion, 2);
  assert.match(after.project.revision.html, /Evening Cafe/);
  assert.doesNotMatch(after.project.revision.html, /Content-Security-Policy/);

  // A photo change from Studio's photo editor, saved as the whole page, is
  // kept as sections: the server reads the photo back into the hero.
  const { insertPhotoSlot } = await import("../public/lw-photo-slots.mjs");
  const withPhoto = insertPhotoSlot(after.project.revision.html, {
    src: "data:image/jpeg;base64," + "/9j/".repeat(200),
    alt: "Our counter",
    placement: "top",
  }).html;
  const photoSaved = await client.save({
    projectId,
    baseRevisionId: after.project.revisionId,
    draftVersion: 2,
    html: withPhoto,
  });
  assert.equal(photoSaved.status, "confirmed");
  const stillSections = (await (await f.request(1, f.refA, "/api/projects/" + projectId)).json())
    .project;
  assert.equal(stillSections.draftVersion, 3);
  assert.equal(stillSections.revision.sectionContractVersion, 1, "photo change kept as sections");
  assert.equal(stillSections.revision.sections[0].photosBefore.length, 1);
  const afterPhoto = await client.reopen(projectId);
  assert.equal(afterPhoto.project.structured, true);
  assert.equal(afterPhoto.project.revision.html, withPhoto);
  // ...and the section panel can keep editing it.
  const again = await f.request(1, f.refA, `/api/projects/${projectId}/draft/section`, "POST", {
    operationId: uid(),
    baseRevisionId: afterPhoto.project.revisionId,
    draftVersion: 3,
    sectionId: "hero",
    changes: { title: "Late Cafe" },
  });
  assert.equal(again.status, 200);
  const latest = await client.reopen(projectId);
  assert.match(latest.project.revision.html, /Late Cafe/);
  assert.match(latest.project.revision.html, /alt="Our counter"/);

  // Any other whole-page Save (Refine, colours) is kept as a whole page, and
  // the site then reports that sections are unavailable instead of refusing it.
  const before = posts.length;
  const whole = latest.project.revision.html.replace("Late Cafe", "Night Cafe");
  const wholeSaved = await client.save({
    projectId,
    baseRevisionId: latest.project.revisionId,
    draftVersion: 4,
    html: whole,
  });
  assert.equal(wholeSaved.status, "confirmed");
  assert.equal(posts.length, before + 1);
  const asPage = await client.reopen(projectId);
  assert.equal(asPage.status, "ok");
  assert.equal(asPage.project.draftVersion, 5);
  assert.equal(asPage.project.structured, undefined);
  assert.equal(asPage.project.revision.html, whole);
});

test("a Create page changed before its first Save is saved as HTML (#69 P0)", async (t) => {
  const { createStudioSaveClient } = await import(
    "../public/workspace-runtime/studio-save-client.mjs"
  );
  const registry = await import("../public/section-generated.mjs");
  registry.clearGeneratedSections();
  const f = await fixture(t);
  const created = await f.request(1, f.refA, "/api/projects", "POST", {
    operationId: uid(),
    title: "Cafe",
    brief: "A corner cafe",
  });
  const projectId = (await created.json()).project.id;
  const page = "<!doctype html><html><head></head><body>Generated</body></html>";
  registry.rememberGeneratedSections(page, base());
  const posts = [];
  const client = createStudioSaveClient({
    mode: "test",
    allowTransfer: () => true,
    sectionsFor: registry.generatedSectionsFor,
    journal: {
      read: async () => null,
      reserve: async () => true,
      clear: async () => true,
    },
    transport: async (path, init) => {
      if (init.method === "POST") posts.push(JSON.parse(init.body));
      return f.request(1, f.refA, path, init.method, init.body && JSON.parse(init.body));
    },
  });
  const edited = page.replace("Generated", "Edited");
  const saved = await client.save({
    projectId,
    baseRevisionId: null,
    draftVersion: 0,
    html: edited,
  });
  assert.equal(saved.status, "confirmed");
  assert.equal(posts[0].document.html, edited);
  assert.equal(posts[0].revision, undefined);
  // Sign-out forgets pending Create pages.
  registry.clearGeneratedSections();
  assert.equal(registry.generatedSectionsFor(page), null);
});
