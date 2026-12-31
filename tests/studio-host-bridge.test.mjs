import { test } from "node:test";
import assert from "node:assert/strict";
import { createStudioSectionHost, createSectionTransport } from "../public/studio-host-bridge.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";

function setup(opts = {}) {
  const backend = createFixtureBackend(opts.backend);
  const listeners = {};
  const root = {
    innerHTML: "<ol id=sectionsOutline></ol>",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: (t) => {
      delete listeners[t];
    },
  };
  const previewFrame = { srcdoc: "" };
  const host = createStudioSectionHost({
    enabled: opts.enabled ?? true,
    root,
    previewFrame,
    transport: backend.transport,
    projectId: "proj-1",
    nonce: "n-1",
    frameId: "frame-1",
  });
  const tick = () => new Promise((r) => setImmediate(r));
  const click = async (action) => {
    listeners.click?.({
      target: {
        closest: (sel) => (sel.includes("joined") ? null : { dataset: { sectionAction: action } }),
      },
    });
    await tick();
    await tick();
  };
  const type = (value) => listeners.input?.({ target: { dataset: { sectionTitle: "" }, value } });
  return { backend, root, previewFrame, host, click, type, listeners };
}
async function savedHost() {
  const s = setup();
  await s.host.acceptGenerated(s.backend.generateBody());
  await s.host.firstSave();
  return s;
}

test("switch off: no mount, no calls, root untouched (main today)", () => {
  const { backend, root, host } = setup({ enabled: false });
  assert.equal(host.mounted, false);
  assert.equal(root.innerHTML, "<ol id=sectionsOutline></ol>");
  assert.equal(backend.calls.length, 0);
  assert.equal(host.selectFromList("contact").rejected, true);
});

test("transport: allowlisted same-origin JSON; bad path/non-JSON throw", async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, init });
    return { status: 200, redirected: false, text: async () => '{"ok":true}' };
  };
  const REF = "w1_" + "A".repeat(43);
  const t = createSectionTransport({ fetchFn, projectId: "p 1", accountRef: REF });
  assert.deepEqual(await t({ method: "GET", path: "history" }), {
    status: 200,
    body: { ok: true },
  });
  assert.equal(seen[0].url, "/api/projects/p%201/history");
  assert.equal(seen[0].init.credentials, "same-origin");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(seen[0].init.headers["X-Liveward-Account-Ref"], REF);
  assert.equal(seen[0].init.headers["X-Liveward-Mutation"], undefined); // GET
  await t({ method: "POST", path: "draft/undo", body: {} });
  assert.equal(seen[1].init.headers["X-Liveward-Mutation"], "1");
  await assert.rejects(() => t({ method: "GET", path: "../admin" }), /not allowlisted/);
  const bad = createSectionTransport({
    fetchFn: async () => ({ status: 200, redirected: false, text: async () => "<html>" }),
    projectId: "p",
    accountRef: REF,
  });
  await assert.rejects(() => bad({ method: "POST", path: "draft/undo", body: {} }), /non-JSON/);
});

test("entry: preselected hero is #180 list selection; preview frame routed", async () => {
  const { host, previewFrame, root } = await savedHost();
  assert.equal(host.session.selectedId, "hero");
  const rows = host.rows();
  assert.equal(rows.find((r) => r.id === "hero").ariaSelected, true);
  assert.equal(rows.find((r) => r.id === "contact").minHeightPx, 44);
  assert.match(previewFrame.srcdoc, /Old heading/);
  assert.match(root.innerHTML, /Saved · version 1/);
});

test("#180 list switch clears typed title (never previewed on new section)", async () => {
  const { host, type, backend } = await savedHost();
  type("Hero typed");
  const blocked = host.selectFromList("contact");
  assert.equal(blocked.requiresResolve, true);
  assert.equal(blocked.state, "typed-unpreviewed");
  assert.equal(host.session.selectedId, "hero"); // not silently dropped
  host.keepEditing();
  type("Old heading"); // back to current title = not dirty
  const ok = host.selectFromList("contact");
  assert.equal(ok.selectedId, "contact");
  assert.equal(host.mount.typedTitle, null);
  assert.equal(backend.posts("draft/section-preview").length, 0);
});

test("confirm discard switches; previewing blocks tap until discard", async () => {
  const { host, type, click } = await savedHost();
  type("New heading");
  await click("preview");
  assert.equal(host.session.state, "previewing");
  host.setSelectMode(true);
  const tap = host.handleBridgeMessage({
    nonce: "n-1",
    frameId: "frame-1",
    projectId: "proj-1",
    revisionId: "rev-1",
    sectionId: "contact",
  });
  assert.equal(tap.requiresResolve, true);
  assert.equal(host.session.selectedId, "hero");
  const done = host.confirmDiscardAndSelect();
  assert.equal(done.selectedId, "contact");
  assert.equal(host.session.candidate, null);
});

test("bridge binding: forged/stale/cross-project rejected, no mutation", async () => {
  const { host } = await savedHost();
  // Preview mode inert first.
  assert.equal(
    host.handleBridgeMessage({
      nonce: "n-1",
      frameId: "frame-1",
      projectId: "proj-1",
      revisionId: "rev-1",
      sectionId: "contact",
    }).reason,
    "preview-mode",
  );
  host.setSelectMode(true);
  for (const msg of [
    {
      nonce: "x",
      frameId: "frame-1",
      projectId: "proj-1",
      revisionId: "rev-1",
      sectionId: "contact",
    },
    {
      nonce: "n-1",
      frameId: "frame-1",
      projectId: "other",
      revisionId: "rev-1",
      sectionId: "contact",
    },
    {
      nonce: "n-1",
      frameId: "frame-1",
      projectId: "proj-1",
      revisionId: "rev-0",
      sectionId: "contact",
    },
  ])
    assert.equal(host.handleBridgeMessage(msg).rejected, true);
  assert.equal(host.session.selectedId, "hero");
});

test("apply -> refresh rebinds #180 to new revision; old tap stale; terminal switch ok", async () => {
  const { host, type, click } = await savedHost();
  host.setSelectMode(true);
  type("New heading");
  await click("preview");
  await click("apply");
  assert.equal(host.session.state, "applied");
  host.refresh(); // host observes panel action
  const stale = host.handleBridgeMessage({
    nonce: "n-1",
    frameId: "frame-1",
    projectId: "proj-1",
    revisionId: "rev-1",
    sectionId: "contact",
  });
  assert.equal(stale.reason, "stale-revision");
  const tap = host.handleBridgeMessage({
    nonce: "n-1",
    frameId: "frame-1",
    projectId: "proj-1",
    revisionId: host.session.base.revisionId,
    sectionId: "contact",
  });
  assert.equal(tap.selectedId, "contact"); // applied is editable/switchable
});

test("undo nothing_to_undo distinct + still switchable; keyboard list", async () => {
  const { host, click } = await savedHost();
  await click("undo");
  assert.equal(host.session.state, "nothing-to-undo");
  host.refresh();
  assert.equal(host.selectFromList("contact").selectedId, "contact");
  host.key("ArrowUp");
  const enter = host.key("Enter");
  assert.equal(enter.selectedId, "hero");
});

test("legacy plain-HTML: unsupported, select mode refused, no dead controls", async () => {
  const s = setup({ backend: { structured: false } });
  await s.host.load("rev-legacy", { draftVersion: 1 });
  assert.equal(s.host.session.state, "unsupported");
  assert.equal(s.host.setSelectMode(true).rejected, true);
  assert.equal(s.host.selectFromList("hero").rejected, true);
  assert.doesNotMatch(s.root.innerHTML, /data-section-action="apply"/);
});

test("Dot 8123472822: operation IDs are canonical UUIDs, not the counter", async () => {
  const { backend, type, click } = await savedHost();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  assert.match(backend.posts("draft")[0].body.operationId, uuid);
  type("New heading");
  await click("preview");
  await click("apply");
  assert.match(backend.posts("draft/section")[0].body.operationId, uuid);
});

test("Dot 8123472822: reopen uses revision pointer, never manifest id", async () => {
  const pointer = "123e4567-e89b-42d3-a456-426614174000";
  const calls = [];
  const sections = [
    { id: "hero", kind: "hero", fields: { title: "Old heading" } },
    { id: "contact", kind: "contact", fields: { title: "Contact" } },
  ];
  const transport = async (call) => {
    calls.push(call);
    if (call.method === "GET")
      return {
        status: 200,
        body: {
          projectId: "proj-1",
          revisionId: pointer,
          revision: { sectionContractVersion: 1, sections },
          html: "<section>Old heading</section>",
        },
      };
    return { status: 200, body: { revision: { sections }, html: "<p>x</p>" } };
  };
  const listeners = {};
  const root = {
    innerHTML: "",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: () => {},
  };
  const host = createStudioSectionHost({
    enabled: true,
    root,
    transport,
    projectId: "proj-1",
    nonce: "n-1",
    frameId: "frame-1",
  });
  const read = {
    revisionId: pointer,
    draftVersion: 3,
    revision: { id: `rev-${pointer}`, sectionContractVersion: 1, sections },
  };
  assert.equal(await host.openProjectRevision(read), "browsing");
  assert.equal(calls[0].path, `revisions/${pointer}`); // not rev-<uuid>
  assert.equal(host.session.base.revisionId, pointer);
  // Missing / mismatched pointer fails closed, zero further calls.
  assert.equal(
    (await host.openProjectRevision({ revision: read.revision })).reason,
    "revision-pointer-required",
  );
  assert.equal(
    (await host.openProjectRevision({ revisionId: pointer, revision: { id: "rev-other" } })).reason,
    "revision-pointer-mismatch",
  );
  assert.equal(calls.length, 1);
});

test("Dot 8123506423: reseed after Apply/Undo; dirty truthful; conflict retains", async () => {
  const { host, backend, root, type, click } = await savedHost();
  type("New heading");
  assert.equal(host.mount.dirty, true);
  assert.equal(host.mount.savedLabel, null);
  assert.doesNotMatch(root.innerHTML, /Saved · version/);
  type("Old heading"); // back to saved title
  assert.equal(host.mount.dirty, false);
  assert.match(root.innerHTML, /Saved · version 1/);
  type("New heading");
  await click("preview");
  await click("apply");
  assert.equal(host.session.state, "applied");
  assert.equal(host.mount.typedTitle, null); // reseeded from applied revision
  await click("undo");
  assert.equal(host.session.state, "undone");
  assert.equal(host.mount.typedTitle, null);
  await click("preview"); // must not reuse stale pre-Undo "New heading"
  const previews = backend.posts("draft/section-preview");
  assert.equal(previews.at(-1).body.changes.title, "Old heading");
  await click("cancel");
  // Conflict retains the typed edit.
  type("Typed kept");
  await click("preview");
  backend.externalAdvance();
  await click("apply");
  assert.equal(host.session.state, "conflict");
  assert.equal(host.mount.typedTitle, "Typed kept");
});

test("typed Description (not just heading) blocks a section switch", async () => {
  const { host, listeners } = await savedHost();
  listeners.input({ target: { dataset: { sectionBody: "" }, value: "Fresh tea" } });
  assert.equal(host.mount.typedDirty, true);
  const blocked = host.selectFromList("contact");
  assert.equal(blocked.requiresResolve, true);
  assert.equal(blocked.state, "typed-unpreviewed");
  assert.equal(host.session.selectedId, "hero"); // typed Description not dropped
  host.confirmDiscardAndSelect();
  assert.equal(host.session.selectedId, "contact");
  assert.equal(host.mount.typedDirty, false);
});
