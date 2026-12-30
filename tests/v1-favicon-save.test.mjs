import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import test from "node:test";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createProjectRevisionRestore } from "../src/workspace/project-revision-restore.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { prepareNewSavedFavicon, buildConfirmedV1FaviconExport } from "../public/v1-favicon.mjs";
import { repairDocument } from "../public/design.js";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { fixtureRestoreJournal } from "./fixtures/project-restore-journal.mjs";

function transaction(sql, fn) {
  sql.exec("BEGIN");
  try {
    const result = fn();
    sql.exec("COMMIT");
    return result;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

function adapter(sql) {
  const statement = (query, values = []) => {
    const prepared = sql.prepare(query);
    const args = /\?\d/.test(query)
      ? [Object.fromEntries(values.map((value, index) => [String(index + 1), value]))]
      : values;
    const all = () => ({ success: true, results: prepared.all(...args) });
    return {
      bind: (...bound) => statement(query, bound),
      first: async () => prepared.get(...args) ?? null,
      all: async () => all(),
      read: all,
    };
  };
  return {
    prepare: statement,
    batch: async (statements) => transaction(sql, () => statements.map((entry) => entry.read())),
  };
}

const page = (label) =>
  "<!doctype html><html><head><title>" +
  label +
  "</title></head><body><h1>" +
  label +
  "</h1></body></html>";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const icon = (r) => r.html.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];

test("save journal, lost receipt Check, exact restore and mocked publication use identical saved icon", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema])
    sql.exec(statement);
  const db = adapter(sql);
  const ctx = { sessionDigest: "a".repeat(43), now: 1800000000000 };
  sql
    .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
    .run("synthetic-owner", "synthetic-sub");
  sql
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .run(ctx.sessionDigest, "synthetic-owner", ctx.now + 1000);
  const workspace = createD1WorkspaceStore(db);
  const revisions = createRevisionStore(db);
  const restore = createProjectRevisionRestore(db, { revisions });
  const created = await workspace.create({
    ...ctx,
    operationId: crypto.randomUUID(),
    title: "Orchard",
    brief: "Synthetic",
  });
  assert.equal(created.status, "ok");
  const projectId = created.project.id;
  const scoped = { ...ctx, projectId };
  const route = "/api/projects/" + projectId;
  const journal = fixtureRestoreJournal();
  let drop = true,
    writes = 0,
    sent,
    requests = [];
  const transport = async (path, init) => {
    requests.push([init.method, path]);
    if (path === route && init.method === "GET") {
      const current = await workspace.readCurrent(scoped);
      assert.equal(current.status, "ok");
      return Response.json({ project: current.project });
    }
    if (path === route + "/draft" && init.method === "POST") {
      writes++;
      const body = JSON.parse(init.body);
      sent = body.document.html;
      const result = await revisions.apply({
        ...scoped,
        operationId: body.operationId,
        baseRevisionId: body.baseRevisionId,
        draftVersion: body.draftVersion,
        revision: { id: "draft", ...body.document },
      });
      assert.equal(result.status, "ok");
      if (drop) {
        drop = false;
        throw Error("Synthetic response lost after commit");
      }
      return Response.json(result);
    }
    if (path.startsWith(route + "/draft/operations/") && init.method === "GET") {
      return Response.json(
        await revisions.operationStatus({ ...scoped, operationId: path.split("/").at(-1) }),
      );
    }
    throw Error("Unexpected local transport");
  };
  const makeClient = () =>
    createStudioSaveClient({ mode: "test", journal, transport, allowTransfer: () => true });
  const html = await prepareNewSavedFavicon(page("Orchard"), {
    siteName: "Orchard",
    accent: "#214d41",
  });
  const client = makeClient();
  assert.equal(
    (await client.save({ projectId, baseRevisionId: null, draftVersion: 0, html })).status,
    "outcome_unconfirmed",
  );
  const record = await journal.read(projectId);
  assert.equal(record.contentHash, sha(html));
  assert.equal(sent, html);
  assert.deepEqual(Object.keys(record).sort(), [
    "baseRevisionId",
    "contentHash",
    "draftVersion",
    "operationId",
    "projectId",
  ]);
  const reopenedClient = makeClient();
  assert.equal(
    (await reopenedClient.replay(projectId, page("Orchard"))).status,
    "original_draft_required",
  );
  assert.equal(writes, 1);
  const checked = await reopenedClient.check(projectId);
  assert.equal(checked.status, "confirmed");
  assert.equal(checked.contentHash, sha(html));
  assert.equal(await journal.read(projectId), null);
  assert.equal(writes, 1);
  const first = (await reopenedClient.reopen(projectId)).project;
  assert.equal(first.revision.html, html);
  const download = buildConfirmedV1FaviconExport({
    expectedRevisionId: first.revisionId,
    revision: first.revision,
    repair: repairDocument,
  });
  const mockedPublish = buildConfirmedV1FaviconExport({
    expectedRevisionId: first.revisionId,
    revision: first.revision,
    repair: (h) => repairDocument(h, "preserve"),
  });
  assert.ok(download.ok && mockedPublish.ok);
  assert.equal(download.favicon, "embedded");
  assert.equal(icon(download), icon(mockedPublish));
  const served = await new Blob([mockedPublish.html]).text();
  const next = await prepareNewSavedFavicon(page("New"), { siteName: "New", mode: "none" });
  const second = await reopenedClient.save({
    projectId,
    baseRevisionId: first.revisionId,
    draftVersion: 1,
    html: next,
  });
  assert.equal(second.status, "confirmed");
  const secondProject = (await reopenedClient.reopen(projectId)).project;
  assert.equal(
    buildConfirmedV1FaviconExport({
      expectedRevisionId: second.revisionId,
      revision: secondProject.revision,
      repair: repairDocument,
    }).favicon,
    "disabled",
  );
  assert.equal(
    (await restore.preview({ ...scoped, sourceRevisionId: first.revisionId })).revision.html,
    html,
  );
  const restored = await restore.restore({
    ...scoped,
    sourceRevisionId: first.revisionId,
    operationId: crypto.randomUUID(),
    baseRevisionId: second.revisionId,
    draftVersion: 2,
  });
  assert.equal(restored.status, "ok");
  const current = (await reopenedClient.reopen(projectId)).project;
  assert.equal(current.revision.html, html);
  assert.equal(current.draftVersion, 3);
  assert.notEqual(current.revisionId, first.revisionId);
  const restoredArtifact = buildConfirmedV1FaviconExport({
    expectedRevisionId: current.revisionId,
    revision: current.revision,
    repair: repairDocument,
  });
  assert.equal(icon(restoredArtifact), icon(download));
  assert.equal(icon({ html: served }), icon(download));
  assert.equal(
    buildConfirmedV1FaviconExport({
      expectedRevisionId: first.revisionId,
      revision: current.revision,
      repair: repairDocument,
    }).ok,
    false,
  );
  const history = await revisions.history(scoped);
  assert.equal(history.revisions.length, 3);
  const legacy = page("Legacy");
  const fourth = await reopenedClient.save({
    projectId,
    baseRevisionId: current.revisionId,
    draftVersion: 3,
    html: legacy,
  });
  assert.equal(fourth.status, "confirmed");
  const old = (await reopenedClient.reopen(projectId)).project;
  assert.equal(old.revision.html, legacy);
  assert.equal(
    buildConfirmedV1FaviconExport({
      expectedRevisionId: fourth.revisionId,
      revision: old.revision,
      repair: repairDocument,
    }).favicon,
    "legacy",
  );
  assert.equal(writes, 3);
});
