import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";

const now = 1_800_000_000_000;
const uid = () => crypto.randomUUID();
const ctx = (c) => ({ sessionDigest: c.repeat(43), now });

test("private workspace storage with synthetic accounts and local D1", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liveward-workspace-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "workspace-test",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "workspace-test" } },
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
  // The list reads the draft pointer, so the store runs on the full candidate schema.
  await db.batch(
    [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema].map((sql) =>
      db.prepare(sql),
    ),
  );
  const a = ctx("a");
  const b = ctx("b");
  const next = ctx("c");
  const inactive = ctx("d");
  const expired = ctx("e");
  const store = createD1WorkspaceStore(db);
  const other = createD1WorkspaceStore(db);
  for (const [id, active] of [
    ["account-A", 1],
    ["account-B", 1],
    ["disabled", 0],
  ]) {
    await db
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,?)")
      .bind(id, id, active)
      .run();
  }
  const seed = (context, owner, expires_at = now + 1000) =>
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(context.sessionDigest, owner, expires_at)
      .run();
  await seed(a, "account-A");
  await seed(b, "account-B");
  await seed(inactive, "disabled");
  await seed(expired, "account-A", now);
  const op = uid();
  let projectId;
  let saved;

  await t.test("account-scoped create, replay, empty list and reopen", async () => {
    assert.deepEqual(await store.list(a), { status: "ok", projects: [] });
    const input = { ...a, operationId: op, title: "Studio", brief: "Original brief" };
    const [one, two] = await Promise.all([store.create(input), other.create(input)]);
    assert.equal(one.status, "ok");
    assert.deepEqual(two, one);
    projectId = one.project.id;
    assert.equal(one.project.revisionId, null);
    assert.equal((await store.list(a)).projects.length, 1);
    assert.deepEqual(await store.list(b), { status: "ok", projects: [] });
    assert.equal((await store.read({ ...a, projectId })).project.brief, "Original brief");
    assert.deepEqual(
      await store.read({ ...b, projectId }),
      await store.read({ ...b, projectId: uid() }),
    );
    assert.deepEqual(
      await store.saveBrief({
        ...b,
        projectId,
        operationId: uid(),
        expectedInputVersion: 1,
        brief: "B brief",
      }),
      { status: "not_found" },
    );
    assert.deepEqual(await store.create({ ...input, brief: "changed" }), { status: "conflict" });
    assert.equal(
      (await store.create({ ...b, operationId: op, title: "B project", brief: "B" })).status,
      "ok",
    );
  });

  await t.test(
    "two writers at the same version have one winner; replay cannot overwrite",
    async () => {
      const save = { ...a, projectId, expectedInputVersion: 1 };
      const requests = [
        { ...save, operationId: uid(), brief: "First update" },
        { ...save, operationId: uid(), brief: "Second update" },
      ];
      const results = await Promise.all([
        store.saveBrief(requests[0]),
        other.saveBrief(requests[1]),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), ["conflict", "ok"]);
      const winner = results.findIndex((r) => r.status === "ok");
      assert.equal(results[winner].project.inputVersion, 2);
      saved = requests[winner].brief;
      assert.equal((await store.read({ ...a, projectId })).project.brief, saved);
      assert.deepEqual(await other.saveBrief(requests[winner]), results[winner]);
      assert.deepEqual(await store.saveBrief({ ...requests[winner], brief: "different" }), {
        status: "conflict",
      });
    },
  );

  await t.test(
    "revoked, expired, disabled and missing sessions cannot read or mutate",
    async () => {
      await db
        .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
        .bind(a.sessionDigest)
        .run();
      for (const context of [a, inactive, expired, ctx("f")]) {
        const ended = { status: "session_ended" };
        assert.deepEqual(await store.list(context), ended);
        assert.deepEqual(await store.read({ ...context, projectId }), ended);
        assert.deepEqual(
          await store.saveBrief({
            ...context,
            projectId,
            operationId: uid(),
            expectedInputVersion: 2,
            brief: "unavailable",
          }),
          ended,
        );
        assert.deepEqual(
          await store.create({ ...context, operationId: uid(), title: "No", brief: "" }),
          ended,
        );
      }
      await seed(next, "account-A");
      assert.equal((await other.read({ ...next, projectId })).project.brief, saved);
    },
  );

  await t.test("a lost storage acknowledgment can be retried without writing twice", async () => {
    const uncertain = createD1WorkspaceStore({
      prepare: (sql) => db.prepare(sql),
      async batch(queries) {
        await db.batch(queries);
        throw Error("Synthetic lost acknowledgment");
      },
    });
    const input = {
      ...next,
      projectId,
      operationId: uid(),
      expectedInputVersion: 2,
      brief: "Keep this",
    };
    assert.deepEqual(await uncertain.saveBrief(input), { status: "outcome_unconfirmed" });
    assert.equal((await store.saveBrief(input)).project.inputVersion, 3);
    const view = (await other.read({ ...next, projectId })).project;
    assert.equal(view.inputVersion, 3);
    assert.equal(view.brief, "Keep this");
    assert.equal(
      (
        await db
          .prepare("SELECT count(*) AS n FROM workspace_operations WHERE pending_brief IS NOT NULL")
          .first()
      ).n,
      0,
    );
  });

  await t.test("project capacity refuses an extra project without overwriting", async () => {
    const fillers = Array.from({ length: 49 }, () =>
      db
        .prepare(
          "INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at) VALUES (?,'account-A','Fixture','',1,?)",
        )
        .bind(uid(), now),
    );
    await db.batch(fillers);
    assert.equal((await store.list(next)).projects.length, 50);
    assert.deepEqual(
      await store.create({ ...next, operationId: uid(), title: "No room", brief: "" }),
      { status: "capacity" },
    );
    assert.equal((await store.read({ ...next, projectId })).project.brief, "Keep this");
  });
});
