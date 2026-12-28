// Kevin #69/#180 successor gap regressions (2026-12-27): alignments
// against Claude #244 head 4bcfefa + main 7c247f80 that the 87/87
// fixture suite could not see. Synthetic transport only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionTransport } from "../public/studio-host-bridge.mjs";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { sectionControlsView, renderSectionPanel } from "../public/section-view.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";
import { createJoinedSectionMount } from "../public/joined-mount.mjs";

const REF = "w1_" + "A".repeat(43);
const POINTER = "123e4567-e89b-42d3-a456-426614174000";
const SECTIONS = [
  { id: "hero", kind: "hero", fields: { title: "Old heading" } },
  { id: "contact", kind: "contact", fields: { title: "Contact" } },
];

test("transport fails closed without/with stale accountRef, zero dispatch", async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls++;
    return { status: 200, redirected: false, text: async () => "{}" };
  };
  await assert.rejects(
    () => createSectionTransport({ fetchFn, projectId: "p" })({ method: "GET", path: "history" }),
    /accountRef required/,
  );
  let ref = REF;
  const t = createSectionTransport({ fetchFn, projectId: "p", getAccountRef: () => ref });
  await t({ method: "GET", path: "history" });
  ref = null; // signed out / account switched
  await assert.rejects(() => t({ method: "POST", path: "draft/undo", body: {} }), /accountRef/);
  assert.equal(calls, 1);
  // Method/path binding + dot segments refused.
  await assert.rejects(() => t({ method: "DELETE", path: "draft" }), /not allowlisted/);
  ref = REF;
  await assert.rejects(() => t({ method: "GET", path: "revisions/.." }), /not allowlisted/);
  await assert.rejects(() => t({ method: "POST", path: "history", body: {} }), /not allowlisted/);
});

test("adapter default operation IDs are UUIDs (#244 invalid_request otherwise)", async () => {
  const backend = createFixtureBackend();
  const s = createSectionApiAdapter({ transport: backend.transport });
  s.acceptGenerated(backend.generateBody());
  await s.firstSave();
  assert.match(
    backend.posts("draft")[0].body.operationId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
});

test("adapter openProjectRevision uses pointer, never manifest rev-<uuid>", async () => {
  const calls = [];
  const transport = async (c) => {
    calls.push(c);
    return {
      status: 200,
      body: {
        revisionId: POINTER,
        revision: { id: `rev-${POINTER}`, sectionContractVersion: 1, sections: SECTIONS },
        html: "<section>Old heading</section>",
      },
    };
  };
  const s = createSectionApiAdapter({ transport });
  const read = {
    draftVersion: 3,
    revision: { id: `rev-${POINTER}`, sectionContractVersion: 1, sections: SECTIONS },
  };
  assert.equal(await s.openProjectRevision(read), "browsing");
  assert.equal(calls[0].path, `revisions/${POINTER}`);
  assert.equal(s.base.revisionId, POINTER);
  // Mismatched explicit pointer: fail closed, zero further calls.
  assert.equal(await s.openProjectRevision(read, { revisionId: "other" }), "failed");
  assert.equal(calls.length, 1);
});

async function previewing() {
  const backend = createFixtureBackend();
  let fail = null;
  backend.failNext = (path, status, body) => {
    fail = { path, status, body };
  };
  const transport = async (c) => {
    if (fail && c.path === fail.path) {
      const f = fail;
      fail = null;
      return { status: f.status, body: f.body };
    }
    return backend.transport(c);
  };
  const s = createSectionApiAdapter({ transport });
  s.acceptGenerated(backend.generateBody());
  await s.firstSave();
  await s.preview({ title: "New heading" });
  assert.equal(s.state, "previewing");
  return { backend, s };
}

test("capacity_unavailable 503 is definitive, not outcome-unknown; typed kept", async () => {
  const { backend, s } = await previewing();
  backend.failNext("draft/section", 503, { error: "capacity_unavailable" });
  assert.equal(await s.apply(), "failed");
  assert.equal(s.errorCode, "capacity_unavailable");
  assert.match(s.message, /storage limit/);
  assert.equal(s.draftChanges.title, "New heading");
  assert.equal(s.pending, null);
});

test("session_changed 409 is sign-in state, not content conflict", async () => {
  const { backend, s } = await previewing();
  backend.failNext("draft/section", 409, { error: "session_changed" });
  assert.equal(await s.apply(), "failed");
  assert.match(s.message, /sign-in changed/);
  assert.equal(s.draftChanges.title, "New heading");
});

test("outcome_unconfirmed 503 stays outcome-unknown (contrast capacity)", async () => {
  const { backend, s } = await previewing();
  backend.failNext("draft/section", 503, { error: "outcome_unconfirmed" });
  assert.equal(await s.apply(), "outcome-unknown");
  assert.ok(s.pending);
});

test("dropdown/select cannot strand preview; view locks title+select+undo", async () => {
  const { s } = await previewing();
  assert.equal(s.select("contact"), "previewing");
  assert.equal(s.selectedId, "hero");
  const v = sectionControlsView(s);
  assert.equal(v.controls.title.disabled, true);
  assert.equal(v.controls.select.disabled, true);
  assert.equal(v.controls.undo.disabled, true);
  assert.equal(v.controls.apply.disabled, false);
});

test("undo-refused offers reload in view (adapter already allowed it)", () => {
  const v = sectionControlsView({
    state: "undo-refused",
    base: { manifest: { sections: SECTIONS } },
    selectedId: "hero",
    draftChanges: null,
    message: "refused",
  });
  assert.equal(v.controls.reload.disabled, false);
  assert.match(renderSectionPanel(v), /Reload latest and review/);
});

test("joined mount: dropdown switch blocked while typed; undo blocked while typed", async () => {
  const backend = createFixtureBackend();
  const listeners = {};
  const root = {
    innerHTML: "",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: () => {},
  };
  const mount = createJoinedSectionMount({ root, transport: backend.transport });
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  listeners.input({ target: { dataset: { sectionTitle: "" }, value: "Typed kept" } });
  listeners.change({ target: { dataset: { sectionSelect: "" }, value: "contact" } });
  assert.equal(mount.session.selectedId, "hero");
  assert.equal(mount.typedTitle, "Typed kept");
  const before = backend.posts("draft/undo").length;
  listeners.click({ target: { closest: () => ({ dataset: { sectionAction: "undo" } }) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(backend.posts("draft/undo").length, before);
  assert.equal(mount.typedTitle, "Typed kept");
});
