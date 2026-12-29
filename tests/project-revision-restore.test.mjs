import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore, WORKSPACE_STORAGE_LIMITS } from "../src/workspace/revisions.mjs";
import { createProjectRevisionRestore } from "../src/workspace/project-revision-restore.mjs";
import { createProjectRestoreFlow } from "../public/project-restore-flow.mjs";
import { fixtureRestoreJournal } from "./fixtures/project-restore-journal.mjs";
import { createStudioSaveClient } from "../public/workspace-runtime/studio-save-client.mjs";
import { createProjectRestoreClient } from "../public/project-restore-client.mjs";
import { createProjectRestoreHistory } from "../public/project-restore-history.mjs";
import { restoreDom } from "./fixtures/project-restore-dom.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";

const now = 1_800_000_000_000;
const context = { sessionDigest: "a".repeat(43), now };
const uid = () => crypto.randomUUID();
const doc = (html) => ({ id: "draft", documentContractVersion: 1, html });

async function fixture(t, cap = 8) {
  const root = await mkdtemp(join(tmpdir(), "liveward-project-restore-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "restore-fixture",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "restore-fixture" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default {fetch(){return new Response()}}",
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
  await db
    .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,?)")
    .bind("account-A", "fixture", 1)
    .run();
  await db
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
    .bind(context.sessionDigest, "account-A", now + 1000, 0)
    .run();
  const workspace = createD1WorkspaceStore(db);
  const created = await workspace.create({
    ...context,
    operationId: uid(),
    title: "Cafe",
    brief: "Cafe",
  });
  assert.equal(created.status, "ok");
  const projectId = created.project.id;
  const revisions = createRevisionStore(db, {
    limits: { ...WORKSPACE_STORAGE_LIMITS, documentsPerProject: cap },
  });
  const service = createProjectRevisionRestore(db, { revisions });
  const apply = (baseRevisionId, draftVersion, revision) =>
    revisions.apply({
      ...context,
      projectId,
      operationId: uid(),
      baseRevisionId,
      draftVersion,
      revision,
    });
  return { db, revisions, service, projectId, apply };
}

test("whole-project restore appends exact retained document without removing history", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const original = "<html><body>  Café\n</body></html>";
  const first = await apply(null, 0, doc(original));
  const second = await apply(first.revisionId, 1, doc("<html><body>New</body></html>"));
  const selected = { ...context, projectId, sourceRevisionId: first.revisionId };
  const preview = await service.preview(selected);
  assert.equal(preview.status, "ok");
  assert.equal(preview.revision.html, original);
  assert.equal(preview.revisionId, second.revisionId);
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, second.revisionId);
  const request = {
    ...selected,
    operationId: uid(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  };
  const restored = await service.restore(request);
  assert.equal(restored.status, "ok");
  assert.equal(restored.draftVersion, 3);
  assert.notEqual(restored.revisionId, first.revisionId);
  const reopened = await revisions.current({ ...context, projectId });
  assert.equal(reopened.revisionId, restored.revisionId);
  assert.equal(reopened.revision.html, original);
  const history = await revisions.history({ ...context, projectId });
  assert.deepEqual(
    new Set(history.revisions.map((r) => r.revisionId)),
    new Set([first.revisionId, second.revisionId, restored.revisionId]),
  );
  assert.deepEqual(await service.restore(request), restored);
});

test("restore at document capacity leaves the saved head and historical bytes unchanged", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t, 2);
  const first = await apply(null, 0, doc("<html>Original</html>"));
  const second = await apply(first.revisionId, 1, doc("<html>Current</html>"));
  const before = await revisions.history({ ...context, projectId });
  const result = await service.restore({
    ...context,
    projectId,
    sourceRevisionId: first.revisionId,
    operationId: uid(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  });
  assert.deepEqual(result, { status: "capacity" });
  assert.deepEqual(await revisions.history({ ...context, projectId }), before);
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, second.revisionId);
});

test("a saved edit after preview requires the person to reopen before restoring", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html>Original</html>"));
  const second = await apply(first.revisionId, 1, doc("<html>Current</html>"));
  const selected = { ...context, projectId, sourceRevisionId: first.revisionId };
  assert.equal((await service.preview(selected)).revisionId, second.revisionId);
  const third = await apply(second.revisionId, 2, doc("<html>Newer edit</html>"));
  const before = await revisions.history({ ...context, projectId });
  const result = await service.restore({
    ...selected,
    operationId: uid(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  });
  assert.deepEqual(result, { status: "conflict" });
  assert.deepEqual(await revisions.history({ ...context, projectId }), before);
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, third.revisionId);
});

test("restore receipt remains stable after a later successful edit", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html>Original</html>"));
  const second = await apply(first.revisionId, 1, doc("<html>Current</html>"));
  const request = {
    ...context,
    projectId,
    sourceRevisionId: first.revisionId,
    operationId: uid(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  };
  const restored = await service.restore(request);
  const later = await apply(restored.revisionId, 3, doc("<html>Later</html>"));
  const before = await revisions.history({ ...context, projectId });
  assert.deepEqual(await service.restore(request), restored);
  assert.deepEqual(await revisions.history({ ...context, projectId }), before);
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, later.revisionId);
});

test("structured saved revisions retain their original section content when restored", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const manifest = (title) => ({
    id: "draft",
    sectionContractVersion: 1,
    sections: [{ id: "hero", kind: "hero", fields: { title } }],
  });
  const first = await apply(null, 0, manifest("Baker"));
  const second = await apply(first.revisionId, 1, manifest("Cafe"));
  assert.equal(first.status, "ok");
  assert.equal(second.status, "ok");
  const source = await service.preview({
    ...context,
    projectId,
    sourceRevisionId: first.revisionId,
  });
  const restored = await service.restore({
    ...context,
    projectId,
    sourceRevisionId: first.revisionId,
    operationId: uid(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  });
  assert.equal(restored.status, "ok");
  assert.deepEqual(
    (await revisions.current({ ...context, projectId })).revision.sections,
    source.revision.sections,
  );
});

test("restore interaction reaches the real local revision store and reopens exact content", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html>Original content</html>"));
  const second = await apply(first.revisionId, 1, doc("<html>Current draft</html>"));
  const original = {
    projectId,
    revisionId: second.revisionId,
    draftVersion: 2,
    clean: true,
    leaseKey: "fixture-1",
  };
  const flow = createProjectRestoreFlow({
    journal: fixtureRestoreJournal(),
    getHead: () => original,
    preview: (request) => service.preview({ ...context, ...request }),
    restore: (request) => service.restore({ ...context, ...request }),
    readCurrent: async (id) => ({
      ...(await revisions.current({ ...context, projectId: id })),
      projectId: id,
    }),
    check: (request) => revisions.operationStatus({ ...context, ...request }),
  });
  const previewed = await flow.select(first.revisionId);
  assert.equal(previewed.phase, "preview");
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, second.revisionId);
  const result = await flow.confirm();
  assert.equal(result.phase, "restored");
  assert.equal(result.draftVersion, 3);
  assert.equal(result.revision.html, "<html>Original content</html>");
  assert.notEqual(result.revisionId, first.revisionId);
  assert.equal((await revisions.current({ ...context, projectId })).revisionId, result.revisionId);
  assert.equal((await revisions.history({ ...context, projectId })).revisions.length, 3);
});

test("restore response lost in transit can be checked against a local stored receipt without a second write", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html>Original</html>"));
  const second = await apply(first.revisionId, 1, doc("<html>Current</html>"));
  const original = {
    projectId,
    revisionId: second.revisionId,
    draftVersion: 2,
    clean: true,
    leaseKey: "fixture-1",
  };
  let writes = 0;
  const flow = createProjectRestoreFlow({
    journal: fixtureRestoreJournal(),
    getHead: () => original,
    preview: (request) => service.preview({ ...context, ...request }),
    restore: async (request) => {
      writes++;
      assert.equal((await service.restore({ ...context, ...request })).status, "ok");
      return { status: "outcome_unconfirmed" };
    },
    readCurrent: async (id) => ({
      ...(await revisions.current({ ...context, projectId: id })),
      projectId: id,
    }),
    check: (request) => revisions.operationStatus({ ...context, ...request }),
  });
  await flow.select(first.revisionId);
  assert.equal((await flow.confirm()).phase, "unknown");
  assert.equal((await flow.checkStatus()).phase, "restored");
  assert.equal(writes, 1);
  assert.equal((await revisions.history({ ...context, projectId })).revisions.length, 3);
});

test("a fresh ordinary Save client reconciles a lost restore response through the existing journal", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html><body>Original</body></html>"));
  const second = await apply(first.revisionId, 1, doc("<html><body>Current</body></html>"));
  const journal = fixtureRestoreJournal();
  const head = {
    projectId,
    revisionId: second.revisionId,
    draftVersion: 2,
    clean: true,
    leaseKey: "fixture-1",
  };
  let writes = 0;
  const flow = createProjectRestoreFlow({
    journal,
    getHead: () => head,
    preview: (request) => service.preview({ ...context, ...request }),
    restore: async (request) => {
      writes++;
      assert.equal((await service.restore({ ...context, ...request })).status, "ok");
      return { status: "outcome_unconfirmed" };
    },
    readCurrent: async (id) => ({
      ...(await revisions.current({ ...context, projectId: id })),
      projectId: id,
    }),
    check: (request) => revisions.operationStatus({ ...context, ...request }),
  });
  await flow.select(first.revisionId);
  assert.equal((await flow.confirm()).phase, "unknown");
  const record = await journal.read(projectId);
  assert.ok(record);
  const requests = [];
  // Simulated page reload: new client, same account's journal, new transport.
  // Only ordinary Get current / Get operation status are routed to local D1.
  const fresh = createStudioSaveClient({
    mode: "test",
    journal,
    transport: async (path, init) => {
      requests.push(init.method);
      assert.equal(init.method, "GET");
      if (path.endsWith("/draft/operations/" + record.operationId))
        return Response.json(
          await revisions.operationStatus({
            ...context,
            projectId,
            operationId: record.operationId,
          }),
        );
      assert.equal(path, "/api/projects/" + projectId);
      const p = await revisions.current({ ...context, projectId });
      return Response.json({
        project: {
          id: projectId,
          revisionId: p.revisionId,
          draftVersion: p.draftVersion,
          revision: p.revision,
        },
      });
    },
  });
  const checked = await fresh.check(projectId);
  assert.equal(checked.status, "confirmed");
  assert.equal(checked.contentHash, record.contentHash);
  assert.equal(await journal.read(projectId), null);
  assert.deepEqual(requests, ["GET", "GET"]);
  assert.equal(writes, 1);
  assert.equal((await revisions.history({ ...context, projectId })).revisions.length, 3);
  assert.equal(
    (await revisions.current({ ...context, projectId })).revision.html,
    "<html><body>Original</body></html>",
  );
});

test("local history controls drive Preview, Cancel, Restore and exact reopen through the proposed client contract", async (t) => {
  const { revisions, service, projectId, apply } = await fixture(t);
  const first = await apply(null, 0, doc("<html><body>Original</body></html>"));
  const second = await apply(first.revisionId, 1, doc("<html><body>Current</body></html>"));
  let head = {
    projectId,
    revisionId: second.revisionId,
    draftVersion: 2,
    clean: true,
    leaseKey: "fixture-1",
  };
  const calls = [];
  const root = "/api/projects/" + projectId;
  // Synthetic dispatcher for the proposed history routes; real D1 services
  // and the actual frontend client run, but the shared app router is not wired.
  const client = createProjectRestoreClient({
    contextIsCurrent: () => true,
    transport: async (path, init) => {
      calls.push({ path, method: init.method });
      if (path === root + "/history/" + first.revisionId && init.method === "GET") {
        return Response.json(
          await service.preview({ ...context, projectId, sourceRevisionId: first.revisionId }),
        );
      }
      if (path === root + "/history/" + first.revisionId + "/restore" && init.method === "POST") {
        return Response.json(
          await service.restore({
            ...context,
            projectId,
            sourceRevisionId: first.revisionId,
            ...JSON.parse(init.body),
          }),
        );
      }
      if (path === root && init.method === "GET") {
        const p = await revisions.current({ ...context, projectId });
        return Response.json({
          project: {
            id: projectId,
            revisionId: p.revisionId,
            draftVersion: p.draftVersion,
            revision: p.revision,
          },
        });
      }
      throw Error("Unexpected fixture request");
    },
  });
  const journal = fixtureRestoreJournal();
  const flow = createProjectRestoreFlow({ ...client, getHead: () => head, journal });
  const document = restoreDom();
  const list = document.createElement("ul");
  const panelHost = document.createElement("div");
  let preview, restored;
  const history = createProjectRestoreHistory({
    document,
    list,
    panelHost,
    flow,
    getHead: () => head,
    formatSavedAt: () => "Jan 15",
    renderPreview: async (revision) => {
      preview = revision.html;
      return true;
    },
    clearPreview: () => {
      preview = undefined;
    },
    onRestored: (result) => {
      restored = result;
      head = { ...head, revisionId: result.revisionId, draftVersion: result.draftVersion };
    },
  });
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, "Interaction did not settle");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  assert.equal(history.render(await revisions.history({ ...context, projectId })), true);
  assert.equal(list.children.length, 2);
  const old = list.children.find((li) => li.children.length === 2).children[1];
  const panel = history.element;
  const [, , actions] = panel.children;
  const [confirm, cancel] = actions.children;
  old.click();
  await waitFor(() => !confirm.hidden);
  assert.equal(preview, "<html><body>Original</body></html>");
  assert.equal(document.activeElement, cancel);
  cancel.click();
  assert.equal(document.activeElement, old);
  assert.equal(preview, undefined);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  old.click();
  await waitFor(() => !confirm.hidden);
  confirm.click();
  await waitFor(() => Boolean(restored));
  assert.equal(restored.revision.html, "<html><body>Original</body></html>");
  assert.equal(head.draftVersion, 3);
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.equal(await journal.read(projectId), null);
  const next = await revisions.history({ ...context, projectId });
  assert.equal(history.render(next), true);
  assert.equal(list.children.length, 3);
  assert.equal(list.children.filter((li) => li.children.length === 1).length, 1);
  old.click(); // obsolete control from prior history never opens another preview
  assert.equal(panel.hidden, true);
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  history.dispose();
});
