import test from "node:test";
import assert from "node:assert/strict";
import { createProjectRestoreFlow } from "../public/project-restore-flow.mjs";
import { fixtureRestoreJournal } from "./fixtures/project-restore-journal.mjs";

const uid = () => crypto.randomUUID();
const doc = (revisionId, html = "<html>Old</html>") => ({
  id: "rev-" + revisionId,
  documentContractVersion: 1,
  html,
});

function fixture() {
  const projectId = uid(),
    base = uid(),
    source = uid(),
    restored = uid();
  let head = { clean: true, leaseKey: "fixture-1", projectId, revisionId: base, draftVersion: 3 };
  const writes = [];
  const calls = [];
  const ports = {
    journal: fixtureRestoreJournal(),
    getHead: () => head,
    preview: async ({ projectId, sourceRevisionId }) => ({
      status: "ok",
      projectId,
      sourceRevisionId,
      revisionId: base,
      draftVersion: 3,
      revision: doc(source),
    }),
    restore: async (request) => {
      writes.push(request);
      return { status: "ok", revisionId: restored, draftVersion: 4 };
    },
    readCurrent: async (id) => {
      calls.push(id);
      return {
        status: "ok",
        projectId,
        revisionId: restored,
        draftVersion: 4,
        revision: doc(restored),
      };
    },
    check: async () => ({ status: "recorded", revisionId: restored, draftVersion: 4 }),
  };
  return {
    projectId,
    base,
    source,
    restored,
    ports,
    writes,
    calls,
    update: (delta) => (head = { ...head, ...delta }),
  };
}

test("preview does not write; explicit confirmation saves a newly reopened exact version", async () => {
  const f = fixture();
  const flow = createProjectRestoreFlow(f.ports);
  assert.equal((await flow.select(f.source)).phase, "preview");
  assert.equal(f.writes.length, 0);
  const result = await flow.confirm();
  assert.equal(result.phase, "restored");
  assert.equal(result.revisionId, f.restored);
  assert.equal(result.draftVersion, 4);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].baseRevisionId, f.base);
  assert.equal(f.calls.length, 1);
  await flow.confirm();
  assert.equal(f.writes.length, 1);
});

test("cancel while preview is loading discards the late result and sends no write", async () => {
  const f = fixture();
  const original = f.ports.preview;
  let release;
  f.ports.preview = (request) => new Promise((r) => (release = () => r(original(request))));
  const flow = createProjectRestoreFlow(f.ports);
  const work = flow.select(f.source);
  assert.equal(flow.cancel().phase, "idle");
  release();
  assert.equal((await work).phase, "idle");
  assert.equal(f.writes.length, 0);
});

test("newer local head after preview requires a fresh selection", async () => {
  const f = fixture();
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  f.update({ revisionId: uid(), draftVersion: 4 });
  const result = await flow.confirm();
  assert.equal(result.status, "conflict");
  assert.equal(f.writes.length, 0);
});

test("double confirmation shares one in-flight restore and cannot cancel it", async () => {
  const f = fixture();
  const original = f.ports.restore;
  let release;
  f.ports.restore = (request) => new Promise((r) => (release = () => r(original(request))));
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  const write = flow.confirm();
  assert.equal((await flow.confirm()).phase, "applying");
  assert.equal(flow.cancel().phase, "applying");
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await write).phase, "restored");
  assert.equal(f.writes.length, 1);
});

test("capacity result is explicit and does not reopen or overwrite", async () => {
  const f = fixture();
  f.ports.restore = async () => ({ status: "capacity" });
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  const result = await flow.confirm();
  assert.equal(result.status, "capacity");
  assert.equal(f.calls.length, 0);
});

test("unknown acknowledgment requires check; not recorded never starts a new write", async () => {
  const f = fixture();
  const original = f.ports.restore;
  f.ports.restore = async (request) => {
    await original(request);
    return { status: "outcome_unconfirmed" };
  };
  let checks = 0;
  f.ports.check = async () =>
    ++checks === 1
      ? { status: "not_recorded" }
      : { status: "recorded", revisionId: f.restored, draftVersion: 4 };
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  assert.equal((await flow.confirm()).phase, "unknown");
  assert.equal((await flow.checkStatus()).phase, "unknown");
  assert.equal((await flow.confirm()).phase, "unknown");
  assert.equal((await flow.checkStatus()).phase, "restored");
  assert.equal(f.writes.length, 1);
});

test("mismatched reopened content cannot be called restored", async () => {
  const f = fixture();
  f.ports.readCurrent = async () => ({
    status: "ok",
    projectId: f.projectId,
    revisionId: f.restored,
    draftVersion: 4,
    revision: doc(f.restored, "<html>Different</html>"),
  });
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  assert.equal((await flow.confirm()).phase, "unknown");
});

test("account switch during save does not paint a returned previous draft", async () => {
  const f = fixture();
  const original = f.ports.restore;
  f.ports.restore = async (request) => {
    const receipt = await original(request);
    f.update({ leaseKey: "fixture-2" });
    return receipt;
  };
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  const result = await flow.confirm();
  assert.equal(result.phase, "detached");
  assert.equal(result.revision, undefined);
  assert.equal(f.calls.length, 0);
});

test("restore reserves the same five-field journal before the write, and clears only after reopen", async () => {
  const f = fixture();
  const original = f.ports.restore;
  const reopen = f.ports.readCurrent;
  let persisted;
  f.ports.restore = async (request) => {
    persisted = await f.ports.journal.read(f.projectId);
    assert.equal(persisted.operationId, request.operationId);
    assert.deepEqual(Object.keys(persisted).sort(), [
      "baseRevisionId",
      "contentHash",
      "draftVersion",
      "operationId",
      "projectId",
    ]);
    const hash = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("<html>Old</html>")),
    ).toString("hex");
    assert.equal(persisted.contentHash, hash);
    return original(request);
  };
  f.ports.readCurrent = async (id) => {
    assert.deepEqual(await f.ports.journal.read(id), persisted);
    return reopen(id);
  };
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  assert.equal(await f.ports.journal.read(f.projectId), null);
  assert.equal((await flow.confirm()).phase, "restored");
  assert.equal(await f.ports.journal.read(f.projectId), null);
});

test("an existing pending save prevents another restore without replacing the record", async () => {
  const f = fixture();
  const record = {
    projectId: f.projectId,
    operationId: uid(),
    baseRevisionId: f.base,
    draftVersion: 3,
    contentHash: "a".repeat(64),
  };
  await f.ports.journal.reserve(record);
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  assert.equal((await flow.confirm()).status, "pending_operation");
  assert.equal(f.writes.length, 0);
  assert.deepEqual(await f.ports.journal.read(f.projectId), record);
});

test("unavailable journal leaves the saved draft alone", async () => {
  const f = fixture();
  f.ports.journal.reserve = async () => {
    throw Error("Unavailable");
  };
  const flow = createProjectRestoreFlow(f.ports);
  await flow.select(f.source);
  assert.equal((await flow.confirm()).status, "storage_unavailable");
  assert.equal(f.writes.length, 0);
});

test("a second restore controller cannot replace an unresolved reservation", async () => {
  const f = fixture();
  const original = f.ports.restore;
  let release;
  f.ports.restore = (request) =>
    new Promise((resolve) => {
      release = () => resolve(original(request));
    });
  const a = createProjectRestoreFlow(f.ports);
  const b = createProjectRestoreFlow(f.ports);
  await a.select(f.source);
  await b.select(f.source);
  const first = a.confirm();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await b.confirm()).status, "pending_operation");
  release();
  assert.equal((await first).phase, "restored");
  assert.equal(f.writes.length, 1);
});

test("a structured preview does not offer restore until its recovery contract is supported", async () => {
  const f = fixture();
  const original = f.ports.preview;
  f.ports.preview = async (request) => ({
    ...(await original(request)),
    revision: { id: "rev-" + f.source, sectionContractVersion: 1, sections: [] },
  });
  const flow = createProjectRestoreFlow(f.ports);
  assert.equal((await flow.select(f.source)).status, "unsupported");
  await flow.confirm();
  assert.equal(f.writes.length, 0);
});

function structuredFixture() {
  const f = fixture();
  const manifest = (id) => ({
    id: "rev-" + id,
    sectionContractVersion: 1,
    sections: [
      {
        id: "hero",
        kind: "hero",
        fields: { title: "Bakery" },
        photos: ['<img alt="bread">'],
        credits: ["asset"],
      },
    ],
  });
  const source = manifest(f.source),
    restored = manifest(f.restored),
    html = "<html><body>Exact rendered bakery</body></html>";
  const originalPreview = f.ports.preview,
    originalRead = f.ports.readCurrent;
  f.ports.preview = async (request) => ({ ...(await originalPreview(request)), revision: source });
  f.ports.readCurrent = async (id) => ({ ...(await originalRead(id)), revision: restored });
  f.ports.allowStructured = true;
  f.ports.readRendered = async ({ projectId, revisionId }) => ({
    status: "ok",
    projectId,
    revisionId,
    revision: revisionId === f.source ? source : restored,
    html,
  });
  return { ...f, sourceManifest: source, restoredManifest: restored, html };
}

test("structured restore uses the trusted rendered page hash and retains all section details", async () => {
  const f = structuredFixture();
  const flow = createProjectRestoreFlow(f.ports);
  assert.equal((await flow.select(f.source)).revision.html, f.html);
  const result = await flow.confirm();
  assert.equal(result.phase, "restored");
  assert.deepEqual(result.revision.sections, f.sourceManifest.sections);
  assert.equal(result.revision.html, f.html);
  assert.equal(f.writes.length, 1);
  assert.equal(await f.ports.journal.read(f.projectId), null);
});

test("structured restore with lost acknowledgement checks read-only and detects changed photo data", async () => {
  const f = structuredFixture();
  const original = f.ports.restore;
  f.ports.restore = async (request) => {
    await original(request);
    return { status: "outcome_unconfirmed" };
  };
  const flow = createProjectRestoreFlow(f.ports);
  assert.equal((await flow.select(f.source)).phase, "preview");
  assert.equal((await flow.confirm()).phase, "unknown");
  const intent = await f.ports.journal.read(f.projectId);
  assert.equal(
    intent.contentHash,
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.html)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
  );
  f.restoredManifest.sections[0].photos = ['<img alt="different">'];
  assert.equal((await flow.checkStatus()).phase, "unknown");
  assert.equal(f.writes.length, 1);
  assert.deepEqual(await f.ports.journal.read(f.projectId), intent);
  f.restoredManifest.sections[0].photos = f.sourceManifest.sections[0].photos;
  assert.equal((await flow.checkStatus()).phase, "restored");
  assert.equal(f.writes.length, 1);
});

test("structured restore is not confirmed when the reopened colours differ (#68)", async () => {
  const f = structuredFixture();
  f.sourceManifest.theme = { "--bg": "#eff5f7" };
  f.restoredManifest.theme = { "--bg": "#202722" };
  const flow = createProjectRestoreFlow(f.ports);
  assert.equal((await flow.select(f.source)).phase, "preview");
  assert.notEqual((await flow.confirm()).phase, "restored");
});
