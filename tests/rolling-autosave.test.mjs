// Local disposable D1 proof; no production schema, customer data, or inference.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore, WORKSPACE_STORAGE_LIMITS } from "../src/workspace/revisions.mjs";
import {
  createRollingAutosaveStore,
  ROLLING_DAILY_WRITE_LIMIT,
} from "../src/workspace/rolling-autosave.mjs";
import { checkWorkspaceAccounting } from "../src/workspace/accounting-reconcile.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { rollingAutosaveSchema } from "./fixtures/rolling-autosave-schema.mjs";

const now = 1_800_000_000_000;
const ctx = (c) => ({ sessionDigest: c.repeat(43), now });
const id = () => crypto.randomUUID();
const page = (text) => `<!doctype html><html><body><h1>${text}</h1></body></html>`;
const document = (html) => ({ id: "draft", documentContractVersion: 1, html });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "liveward-rolling-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "rolling",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "rolling" } },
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
    [
      ...googleAccountSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
      ...(await rollingAutosaveSchema()),
    ].map((sql) => db.prepare(sql)),
  );
  for (const owner of ["account-A", "account-B"])
    await db
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .bind(owner, owner)
      .run();
  for (const [c, owner, expires, revoked] of [
    ["a", "account-A", now + 1000, 0],
    ["b", "account-B", now + 1000, 0],
    ["e", "account-A", now, 0],
    ["r", "account-A", now + 1000, 1],
  ])
    await db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
      .bind(ctx(c).sessionDigest, owner, expires, revoked)
      .run();
  const projects = createD1WorkspaceStore(db);
  const revisions = createRevisionStore(db);
  const makeProject = async (c = "a") => {
    const created = await projects.create({
      ...ctx(c),
      operationId: id(),
      title: "Cafe",
      brief: "A cafe",
    });
    assert.equal(created.status, "ok");
    const projectId = created.project.id;
    const saved = await revisions.apply({
      ...ctx(c),
      projectId,
      operationId: id(),
      baseRevisionId: null,
      draftVersion: 0,
      revision: document(page("First Save")),
    });
    assert.equal(saved.status, "ok");
    return { projectId, baseRevisionId: saved.revisionId, draftVersion: saved.draftVersion };
  };
  const usage = async (projectId) =>
    db
      .prepare(
        "SELECT content_bytes,documents FROM workspace_revision_usage WHERE scope='project' AND scope_id=?",
      )
      .bind(projectId)
      .first();
  const immutable = async (projectId) =>
    db
      .prepare(
        "SELECT id,content FROM workspace_revisions WHERE project_id=? ORDER BY created_at,id",
      )
      .bind(projectId)
      .all();
  const pointer = async (projectId) =>
    db
      .prepare("SELECT revision_id,draft_version FROM workspace_projects WHERE id=?")
      .bind(projectId)
      .first();
  return {
    db,
    revisions,
    makeProject,
    usage,
    immutable,
    pointer,
    store: createRollingAutosaveStore(db, { mode: "test" }),
  };
}

test("one rolling slot updates exact bytes without advancing the immutable history or consuming a document", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject(),
    before = await f.usage(head.projectId);
  assert.deepEqual(await f.store.read({ ...ctx("a"), projectId: head.projectId }), {
    status: "empty",
    rolling: null,
  });
  const first = {
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("Edit 1"),
  };
  const one = await f.store.put(first);
  assert.equal(one.status, "ok");
  assert.deepEqual(await f.store.put(first), one, "same operation is idempotent");
  const second = {
    ...first,
    expectedToken: one.token,
    operationId: id(),
    html: page("Longer edit 2"),
  };
  const two = await f.store.put(second);
  assert.equal(two.status, "ok");
  assert.equal(
    (await f.store.put(first)).status,
    "conflict",
    "superseded operation cannot replay as current",
  );
  const restored = await f.store.read({ ...ctx("a"), projectId: head.projectId });
  assert.equal(restored.rolling.html, second.html);
  assert.equal(restored.rolling.token, two.token);
  assert.equal(restored.rolling.stale, false);
  assert.deepEqual(await f.pointer(head.projectId), {
    revision_id: head.baseRevisionId,
    draft_version: head.draftVersion,
  });
  assert.equal((await f.immutable(head.projectId)).results.length, 1);
  const after = await f.usage(head.projectId);
  assert.equal(after.documents, before.documents);
  assert.equal(
    after.content_bytes,
    before.content_bytes +
      new TextEncoder().encode(JSON.stringify({ documentContractVersion: 1, html: second.html }))
        .length,
  );
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) AS n FROM workspace_rolling_drafts").first()).n,
    1,
  );
  assert.equal(
    (await f.store.read({ ...ctx("b"), projectId: head.projectId })).status,
    "not_found",
  );
  assert.equal(
    (await f.store.put({ ...second, ...ctx("b"), operationId: id() })).status,
    "not_found",
  );
  assert.equal(
    (await f.store.read({ ...ctx("e"), projectId: head.projectId })).status,
    "session_ended",
  );
  assert.equal(
    (await f.store.put({ ...second, ...ctx("r"), operationId: id() })).status,
    "session_ended",
  );
});

test("two tabs race one exact working token, and lost acknowledgement settles without duplicate writes", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject();
  const first = {
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("First working copy"),
  };
  const one = await f.store.put(first);
  const x = { ...first, expectedToken: one.token, operationId: id(), html: page("A") };
  const y = { ...x, operationId: id(), html: page("B") };
  const results = await Promise.all([f.store.put(x), f.store.put(y)]);
  assert.equal(results.filter((r) => r.status === "ok").length, 1);
  assert.equal(results.filter((r) => r.status === "conflict").length, 1);
  const winner = results.find((r) => r.status === "ok");
  const next = {
    ...x,
    expectedToken: winner.token,
    operationId: id(),
    html: page("Lost response"),
  };
  const losingClient = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (statements) => {
      await f.db.batch(statements);
      throw Error("lost acknowledgement");
    },
  };
  assert.equal(
    (await createRollingAutosaveStore(losingClient, { mode: "test" }).put(next)).status,
    "outcome_unconfirmed",
  );
  const settled = await f.store.put(next);
  assert.equal(settled.status, "ok");
  assert.equal(settled.token, next.operationId);
  assert.equal(
    (await f.store.read({ ...ctx("a"), projectId: head.projectId })).rolling.html,
    next.html,
  );
  assert.equal((await f.usage(head.projectId)).documents, 1);
});

test("explicit promotion atomically replaces rolling bytes with one immutable version and is replayable", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject();
  const first = {
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("Working"),
  };
  const rolling = await f.store.put(first);
  const save = {
    ...first,
    expectedToken: rolling.token,
    operationId: id(),
    html: page("Explicit latest Save"),
  };
  assert.equal((await f.store.promote({ ...save, ...ctx("b") })).status, "not_found");
  assert.equal((await f.store.promote({ ...save, expectedToken: id() })).status, "conflict");
  assert.equal(
    (await f.store.read({ ...ctx("a"), projectId: head.projectId })).rolling.html,
    first.html,
  );
  const missingResponse = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (stmts) => {
      await f.db.batch(stmts);
      throw Error("lost ack");
    },
  };
  assert.equal(
    (await createRollingAutosaveStore(missingResponse, { mode: "test" }).promote(save)).status,
    "outcome_unconfirmed",
  );
  const approved = await f.store.promote(save);
  assert.equal(approved.status, "ok");
  assert.deepEqual(await f.store.promote(save), approved);
  assert.equal(
    (await f.store.promote({ ...save, html: page("Different bytes") })).status,
    "conflict",
  );
  assert.deepEqual(await f.store.read({ ...ctx("a"), projectId: head.projectId }), {
    status: "empty",
    rolling: null,
  });
  assert.deepEqual(await f.pointer(head.projectId), {
    revision_id: approved.revisionId,
    draft_version: 2,
  });
  const all = (await f.immutable(head.projectId)).results;
  assert.equal(all.length, 2);
  assert.equal(JSON.parse(all.find((x) => x.id === approved.revisionId).content).html, save.html);
  assert.equal(
    JSON.parse(all.find((x) => x.id === head.baseRevisionId).content).html,
    page("First Save"),
  );
  assert.equal((await f.usage(head.projectId)).documents, 2);
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) AS n FROM workspace_rolling_promote_commands").first()).n,
    0,
  );
});

test("capacity refuses promotion without deleting working copy; ordinary Save creates a stale slot, not data loss", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject();
  const limited = createRollingAutosaveStore(f.db, {
    mode: "test",
    limits: { ...WORKSPACE_STORAGE_LIMITS, documentsPerProject: 1 },
  });
  const first = {
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("Recover this"),
  };
  const rolling = await limited.put(first);
  assert.equal(rolling.status, "ok");
  assert.equal(
    (await limited.promote({ ...first, expectedToken: rolling.token, operationId: id() })).status,
    "capacity",
  );
  assert.equal(
    (await limited.read({ ...ctx("a"), projectId: head.projectId })).rolling.html,
    first.html,
  );
  const next = await f.revisions.apply({
    ...ctx("a"),
    ...head,
    operationId: id(),
    revision: document(page("Manual Save from other tab")),
  });
  assert.equal(next.status, "ok");
  const stale = await f.store.read({ ...ctx("a"), projectId: head.projectId });
  assert.equal(stale.rolling.stale, true);
  assert.equal(stale.rolling.html, first.html);
  assert.equal(
    (
      await f.store.put({
        ...first,
        baseRevisionId: next.revisionId,
        draftVersion: next.draftVersion,
        expectedToken: rolling.token,
        operationId: id(),
      })
    ).status,
    "stale_base",
  );
  assert.equal(
    (await f.store.promote({ ...first, expectedToken: rolling.token, operationId: id() })).status,
    "stale_base",
  );
});

test("rolling data follows project deletion, counters account bytes and refuses over-budget writes", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject();
  const cap = await f.usage(head.projectId);
  const limited = createRollingAutosaveStore(f.db, {
    mode: "test",
    limits: { ...WORKSPACE_STORAGE_LIMITS, projectBytes: cap.content_bytes + 4 },
  });
  const input = {
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("Too many bytes"),
  };
  assert.equal((await limited.put(input)).status, "capacity");
  assert.equal((await f.store.put(input)).status, "ok");
  await f.db.prepare("DELETE FROM workspace_projects WHERE id=?").bind(head.projectId).run();
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) AS n FROM workspace_rolling_drafts").first()).n,
    0,
  );
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) AS n FROM workspace_revision_usage").first()).n,
    0,
  );
});

test("eight explicit versions remain available while repeated rolling edits use one slot", async (t) => {
  const f = await fixture(t);
  let head = await f.makeProject();
  let token = null;
  for (let i = 0; i < 12; i++) {
    const r = await f.store.put({
      ...ctx("a"),
      ...head,
      expectedToken: token,
      operationId: id(),
      html: page("Working " + i),
    });
    assert.equal(r.status, "ok");
    token = r.token;
  }
  assert.equal((await f.usage(head.projectId)).documents, 1);
  assert.equal(
    (await checkWorkspaceAccounting(f.db, { mode: "test", rollingAutosave: true })).status,
    "consistent",
  );
  const p = await f.store.promote({
    ...ctx("a"),
    ...head,
    expectedToken: token,
    operationId: id(),
    html: page("Promoted 2"),
  });
  assert.equal(p.status, "ok");
  head = { projectId: head.projectId, baseRevisionId: p.revisionId, draftVersion: p.draftVersion };
  for (let i = 3; i <= 8; i++) {
    const next = await f.revisions.apply({
      ...ctx("a"),
      ...head,
      operationId: id(),
      revision: document(page("Explicit " + i)),
    });
    assert.equal(next.status, "ok");
    head = {
      projectId: head.projectId,
      baseRevisionId: next.revisionId,
      draftVersion: next.draftVersion,
    };
  }
  const r = await f.store.put({
    ...ctx("a"),
    ...head,
    expectedToken: null,
    operationId: id(),
    html: page("Still a working copy"),
  });
  assert.equal(r.status, "ok");
  assert.equal((await f.usage(head.projectId)).documents, 8);
  assert.equal(
    (
      await f.store.promote({
        ...ctx("a"),
        ...head,
        expectedToken: r.token,
        operationId: id(),
        html: page("Cannot create 9"),
      })
    ).status,
    "capacity",
  );
  assert.equal(
    (await f.store.read({ ...ctx("a"), projectId: head.projectId })).rolling.html,
    page("Still a working copy"),
  );
  assert.equal(
    (await f.store.discard({ ...ctx("b"), projectId: head.projectId, expectedToken: r.token }))
      .status,
    "not_found",
  );
  assert.equal(
    (await f.store.discard({ ...ctx("a"), projectId: head.projectId, expectedToken: id() })).status,
    "conflict",
  );
  assert.equal(
    (await f.store.discard({ ...ctx("a"), projectId: head.projectId, expectedToken: r.token }))
      .status,
    "empty",
  );
  assert.equal((await f.usage(head.projectId)).documents, 8);
  assert.equal(
    (await checkWorkspaceAccounting(f.db, { mode: "test", rollingAutosave: true })).status,
    "consistent",
  );
});

test("structured revision cannot be converted by rolling write at the server boundary", async (t) => {
  const f = await fixture(t),
    head = await f.makeProject();
  const section = await f.revisions.apply({
    ...ctx("a"),
    ...head,
    operationId: id(),
    revision: {
      id: "draft",
      sectionContractVersion: 1,
      sections: [
        {
          id: "hero",
          kind: "hero",
          fields: { title: "Cafe", ctaLabel: "Visit", ctaTarget: "contact" },
        },
        { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
      ],
    },
  });
  assert.equal(section.status, "ok");
  const r = await f.store.put({
    ...ctx("a"),
    projectId: head.projectId,
    baseRevisionId: section.revisionId,
    draftVersion: section.draftVersion,
    expectedToken: null,
    operationId: id(),
    html: page("Would flatten structure"),
  });
  assert.equal(r.status, "unsupported_revision");
  assert.equal((await f.immutable(head.projectId)).results.length, 2);
  assert.equal((await f.store.read({ ...ctx("a"), projectId: head.projectId })).status, "empty");
});

test("unapproved production mode cannot mount rolling autosave", () => {
  assert.throws(() => createRollingAutosaveStore({}, { mode: "production" }), /verified schema/);
});

test("shared daily autosave budget is atomic, idempotent, owner independent and does not prevent explicit Save", async (t) => {
  const f = await fixture(t);
  const a = await f.makeProject(),
    b = await f.makeProject("b");
  const day = Math.floor(now / 86400000);
  await f.db
    .prepare("INSERT INTO workspace_rolling_daily_budget VALUES (1,?,?)")
    .bind(day, ROLLING_DAILY_WRITE_LIMIT - 1)
    .run();
  const request = (c, head) => ({
    ...ctx(c),
    ...head,
    operationId: id(),
    expectedToken: null,
    html: page(c),
  });
  const one = request("a", a),
    two = request("b", b);
  const results = await Promise.all([f.store.put(one), f.store.put(two)]);
  assert.equal(results.filter((x) => x.status === "ok").length, 1);
  assert.equal(results.filter((x) => x.status === "rolling_limit").length, 1);
  const winning = results[0].status === "ok" ? one : two,
    lost = winning === one ? two : one;
  const receipt = results.find((x) => x.status === "ok");
  assert.deepEqual(
    await f.store.put(winning),
    receipt,
    "current token replay does not consume a second write",
  );
  const denied = await f.store.put({
    ...winning,
    operationId: id(),
    expectedToken: receipt.token,
    html: page("denied"),
  });
  assert.equal(denied.status, "rolling_limit");
  assert.equal((await f.store.read(winning)).rolling.html, winning.html);
  const before = await f.db.prepare("SELECT * FROM workspace_rolling_daily_budget").first();
  assert.equal(before.accepted_writes, ROLLING_DAILY_WRITE_LIMIT);
  const saved = await f.store.promote({
    ...winning,
    operationId: id(),
    expectedToken: receipt.token,
  });
  assert.equal(saved.status, "ok", "explicit Save remains available");
  assert.deepEqual(
    await f.db.prepare("SELECT * FROM workspace_rolling_daily_budget").first(),
    before,
  );
  assert.equal((await f.store.put(lost)).status, "rolling_limit", "promotion cannot reset count");
  // Backwards day is a definitive refusal, not another allowance.
  assert.equal((await f.store.put({ ...lost, now: now - 86400000 })).status, "rolling_limit");
  await f.db
    .prepare("UPDATE auth_account_sessions SET expires_at=? WHERE revoked=0")
    .bind(now + 2 * 86400000)
    .run();
  const next = await f.store.put({ ...lost, now: now + 86400000 });
  assert.equal(next.status, "ok");
  assert.equal(
    (await f.db.prepare("SELECT * FROM workspace_rolling_daily_budget").first()).accepted_writes,
    1,
  );
});
