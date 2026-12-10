import assert from "node:assert/strict";
import test from "node:test";
import { sqliteD1 } from "./fixtures/d1-sqlite-shim.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { previewEdit } from "../src/section.mjs";

let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const project = "10000000-0000-4000-8000-000000000001";
const owner = "account-a";
const rev = (title = "Cafe") => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    { id: "hero", kind: "hero", fields: { title, ctaLabel: "Visit", ctaTarget: "contact" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});
const setup = () => {
  const db = sqliteD1(sectionRevisionSchema);
  return { db, store: createRevisionStore(db, { newId: () => "rev-" + uuid() }) };
};

test("apply creates immutable revisions and advances the draft; undo goes back", async () => {
  const { db, store } = setup();
  const first = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: null,
    revision: rev(),
    now: 1,
  });
  assert.equal(first.status, "ok");
  assert.equal(first.version, 1);
  const edited = previewEdit(
    { ...rev(), id: first.revisionId },
    { revisionId: first.revisionId, sectionId: "hero" },
    { revisionId: first.revisionId, sectionId: "hero", changes: { title: "Cafe & bakery" } },
  );
  const second = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: first.revisionId,
    revision: edited,
    now: 2,
  });
  assert.equal(second.status, "ok");
  assert.equal(second.version, 2);
  assert.equal(
    (await store.current({ owner, projectId: project })).revision.sections[0].fields.title,
    "Cafe & bakery",
  );
  const undone = await store.undo({ owner, projectId: project, expectedVersion: 2, now: 3 });
  assert.deepEqual(undone, { status: "ok", revisionId: first.revisionId, version: 3 });
  assert.equal(
    (await store.current({ owner, projectId: project })).revision.sections[0].fields.title,
    "Cafe",
  );
  // Nothing before the first revision.
  assert.equal(
    (await store.undo({ owner, projectId: project, expectedVersion: 3, now: 4 })).status,
    "conflict",
  );
  // History is immutable.
  assert.throws(() => db.raw.exec("UPDATE workspace_revisions SET content='{}'"), /immutable/);
  assert.throws(() => db.raw.exec("DELETE FROM workspace_revisions"), /immutable/);
});

test("stale base and stale undo are conflicts (two tabs)", async () => {
  const { store } = setup();
  const a = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: null,
    revision: rev(),
    now: 1,
  });
  const tab1 = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: a.revisionId,
    revision: rev("One"),
    now: 2,
  });
  assert.equal(tab1.status, "ok");
  const tab2 = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: a.revisionId,
    revision: rev("Two"),
    now: 3,
  });
  assert.equal(tab2.status, "conflict");
  assert.equal(
    (await store.current({ owner, projectId: project })).revision.sections[0].fields.title,
    "One",
  );
  assert.equal(
    (await store.undo({ owner, projectId: project, expectedVersion: 1, now: 4 })).status,
    "conflict",
  );
  // A second "first revision" for an existing project is refused.
  assert.equal(
    (
      await store.apply({
        owner,
        projectId: project,
        operationId: uuid(),
        baseRevisionId: null,
        revision: rev(),
        now: 5,
      })
    ).status,
    "conflict",
  );
});

test("operation replay is idempotent; reuse with different content conflicts", async () => {
  const { store } = setup();
  const op = uuid();
  const a = await store.apply({
    owner,
    projectId: project,
    operationId: op,
    baseRevisionId: null,
    revision: rev(),
    now: 1,
  });
  const again = await store.apply({
    owner,
    projectId: project,
    operationId: op,
    baseRevisionId: null,
    revision: rev(),
    now: 2,
  });
  assert.equal(again.status, "ok");
  assert.equal(again.revisionId, a.revisionId);
  assert.equal(again.replay, true);
  const reused = await store.apply({
    owner,
    projectId: project,
    operationId: op,
    baseRevisionId: null,
    revision: rev("Other"),
    now: 3,
  });
  assert.equal(reused.status, "conflict");
});

test("another account can neither read, extend nor undo the project", async () => {
  const { store } = setup();
  const a = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: null,
    revision: rev(),
    now: 1,
  });
  assert.equal(await store.current({ owner: "account-b", projectId: project }), null);
  assert.equal(
    (
      await store.apply({
        owner: "account-b",
        projectId: project,
        operationId: uuid(),
        baseRevisionId: a.revisionId,
        revision: rev("Hijack"),
        now: 2,
      })
    ).status,
    "conflict",
  );
  assert.equal(
    (
      await store.apply({
        owner: "account-b",
        projectId: project,
        operationId: uuid(),
        baseRevisionId: null,
        revision: rev("Hijack"),
        now: 2,
      })
    ).status,
    "conflict",
  );
  assert.equal(
    (await store.undo({ owner: "account-b", projectId: project, expectedVersion: 1, now: 3 }))
      .status,
    "conflict",
  );
  assert.equal(
    (await store.current({ owner, projectId: project })).revision.sections[0].fields.title,
    "Cafe",
  );
});

test("invalid input never writes", async () => {
  const { db, store } = setup();
  const bad = rev();
  bad.sections[0].fields.title = "<script>";
  for (const args of [
    { revision: bad },
    { revision: rev(), projectId: "nope" },
    { revision: rev(), operationId: "x" },
    { revision: rev(), owner: "" },
    { revision: rev(), now: 1.5 },
    {
      revision: {
        ...rev(),
        sections: [
          { id: "big", kind: "about", fields: { title: "x", body: "y".repeat(2000) } },
          ...Array.from({ length: 31 }, (_, i) => ({
            id: "s" + i,
            kind: "about",
            fields: { title: "t", body: "z".repeat(2000) },
          })),
        ],
      },
    },
  ])
    assert.equal(
      (
        await store.apply({
          owner,
          projectId: project,
          operationId: uuid(),
          baseRevisionId: null,
          now: 1,
          ...args,
        })
      ).status,
      "invalid",
    );
  assert.equal(db.raw.prepare("SELECT count(*) AS c FROM workspace_revisions").get().c, 0);
});

test("default revision ids are valid section-contract ids", async () => {
  const store = createRevisionStore(sqliteD1(sectionRevisionSchema));
  const a = await store.apply({
    owner,
    projectId: project,
    operationId: uuid(),
    baseRevisionId: null,
    revision: rev(),
    now: 1,
  });
  assert.match(a.revisionId, /^rev-[0-9a-f-]{36}$/);
  const current = await store.current({ owner, projectId: project });
  assert.ok(
    previewEdit(
      current.revision,
      { revisionId: a.revisionId, sectionId: "hero" },
      { revisionId: a.revisionId, sectionId: "hero", changes: { title: "New" } },
    ),
  );
});
