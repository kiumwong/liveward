// Kevin lane 2 next-100 — #69/#180/editor shell delta tests (local only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";
import { createJoinedSectionMount } from "../public/joined-mount.mjs";
import { createStudioSectionHost, createSectionTransport } from "../public/studio-host-bridge.mjs";
import { createSectionSelection } from "../public/section-selection.mjs";
import {
  sectionControlsView,
  renderSectionPanel,
  renderSectionList,
  renderSelectModeToggle,
} from "../public/section-view.mjs";

async function saved(transport, opts) {
  const backend = createFixtureBackend();
  const api = createSectionApiAdapter({ transport: transport ?? backend.transport, ...opts });
  api.acceptGenerated(backend.generateBody());
  await api.firstSave();
  return { backend, api };
}
const tick = () => new Promise((r) => setImmediate(r));
function fakeRoot() {
  const listeners = {};
  return {
    listeners,
    root: {
      innerHTML: "",
      addEventListener: (t, f) => {
        listeners[t] = f;
      },
      removeEventListener: (t) => {
        delete listeners[t];
      },
    },
  };
}

test("apply is single-flight and load/accept cannot race it", async () => {
  let release;
  const backend = createFixtureBackend();
  const transport = (r) =>
    r.path === "draft/section"
      ? new Promise((res) => {
          release = () => res(backend.transport(r));
        })
      : backend.transport(r);
  const { api } = await saved(transport);
  await api.preview({ title: "New" });
  const p = api.apply();
  await tick();
  assert.equal(api.state, "applying");
  assert.equal(await api.apply(), "applying");
  assert.equal(await api.load(api.base.revisionId, { draftVersion: 1 }), "applying");
  assert.equal(api.acceptGenerated(backend.generateBody()), "applying");
  assert.equal(api.cancel(), "applying"); // epoch untouched
  release();
  assert.equal(await p, "applied");
  assert.equal(backend.posts("draft/section").length, 1);
});

test("load clears stale pending/candidate/draft; receipt only if same revision", async () => {
  const { backend, api } = await saved();
  await api.preview({ title: "New" });
  api.pending = { kind: "apply", operationId: "stale", baseRevisionId: "x", baseDraftVersion: 1 };
  await api.load(api.base.revisionId, { draftVersion: 1 });
  assert.equal(api.pending, null);
  assert.equal(api.candidate, null);
  assert.equal(api.draftChanges, null);
  assert.ok(api.receipt); // same revision
  backend.externalAdvance();
  await api.load(backend.revisionId, { draftVersion: backend.draftVersion });
  assert.equal(api.receipt, null); // never label another revision Saved
});

test("failed write is recoverable: re-preview and cancel, typed text kept", async () => {
  const backend = createFixtureBackend();
  let fail = true;
  const transport = async (r) =>
    fail && r.path === "draft/section"
      ? { status: 503, body: { error: "capacity_unavailable" } }
      : backend.transport(r);
  const { api } = await saved(transport);
  await api.preview({ title: "Mine" });
  assert.equal(await api.apply(), "failed");
  const view = sectionControlsView(api);
  assert.equal(view.controls.title.disabled, false);
  assert.equal(view.controls.preview.disabled, false);
  assert.equal(view.controls.cancel.disabled, false);
  assert.equal(view.controls.reload.disabled, false);
  fail = false;
  assert.equal(await api.preview({ title: "Mine" }), "previewing");
  assert.equal(await api.apply(), "applied");
});

test("empty heading and mismatched candidate never dispatch/adopt", async () => {
  const { backend, api } = await saved();
  assert.equal(await api.preview({ title: "  " }), "invalid");
  assert.equal(api.errorCode, "empty_field");
  assert.equal(backend.posts("draft/section-preview").length, 0);
  const bad = createSectionApiAdapter({
    transport: async (r) =>
      r.path === "draft/section-preview"
        ? {
            status: 200,
            body: {
              revision: { sections: [{ id: "hero", fields: { title: "Other" } }] },
              html: "<p>x</p>",
            },
          }
        : backend.transport(r),
  });
  bad.base = api.base;
  bad.selectedId = "hero";
  bad.state = "editing";
  assert.equal(await bad.preview({ title: "Mine" }), "editing");
  assert.equal(bad.candidate, null);
  assert.equal(bad.errorCode, "bad_preview_response");
});

test("broken operation-id factory fails closed pre-dispatch", async () => {
  const { backend, api } = await saved(undefined, { idFactory: () => "op-1" });
  // firstSave already used it? saved() firstSave must have refused:
  assert.equal(backend.posts("draft").length, 0);
  assert.equal(api.base.revisionId, "draft");
  const s2 = await saved();
  s2.api._mintOperationId = () => null;
  await s2.api.preview({ title: "New" });
  assert.equal(await s2.api.apply(), "previewing");
  assert.equal(s2.backend.posts("draft/section").length, 0);
});

test("transport local refusal is definitive, not outcome-unknown", async () => {
  const REF = "w1_" + "A".repeat(43);
  let ref = REF;
  const backend = createFixtureBackend();
  const fetchFn = async (url, init) => {
    const path = url.split("/").slice(4).join("/");
    const res = await backend.transport({
      method: init.method,
      path,
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    return { status: res.status, redirected: false, text: async () => JSON.stringify(res.body) };
  };
  const transport = createSectionTransport({ fetchFn, projectId: "p1", getAccountRef: () => ref });
  const api = createSectionApiAdapter({ transport });
  api.acceptGenerated(backend.generateBody());
  await api.firstSave();
  await api.preview({ title: "New" });
  ref = null; // signed out before Apply: zero dispatch
  assert.equal(await api.apply(), "previewing");
  assert.match(api.message, /Nothing was sent/);
  assert.equal(backend.posts("draft/section").length, 0);
  ref = REF;
  assert.equal(await api.apply(), "applied"); // same operationId retry
});

test("malformed transport result on write stays outcome-unknown", async () => {
  const backend = createFixtureBackend();
  const transport = async (r) =>
    r.path === "draft/section" ? { status: "200" } : backend.transport(r);
  const { api } = await saved(transport);
  await api.preview({ title: "New" });
  assert.equal(await api.apply(), "outcome-unknown");
});

test("resolveUnknown lookup auth failure explains, stays unknown", async () => {
  const backend = createFixtureBackend();
  const transport = async (r) => {
    if (r.path === "draft/section") throw new Error("network");
    if (r.path.startsWith("draft/operations/"))
      return { status: 401, body: { error: "session_ended" } };
    return backend.transport(r);
  };
  const { api } = await saved(transport);
  await api.preview({ title: "New" });
  assert.equal(await api.apply(), "outcome-unknown");
  assert.equal(await api.resolveUnknown(), "outcome-unknown");
  assert.match(api.message, /sign-in changed/i);
});

test("reloadAndReview single-flight, no-advance loop refused, section-removed honest", async () => {
  const { backend, api } = await saved();
  await api.preview({ title: "Mine" });
  backend.externalAdvance();
  assert.equal(await api.apply(), "conflict");
  const [a, b] = await Promise.all([api.reloadAndReview(), api.reloadAndReview()]);
  assert.ok([a, b].includes("reviewing"));
  assert.equal(backend.calls.filter((c) => c.path === "history").length, 1);
  // section removed in latest
  const s2 = await saved();
  await s2.api.preview({ title: "Mine" });
  s2.backend.externalAdvance();
  // rewrite latest sections without hero via direct history/load doubles
  const orig = s2.backend.transport;
  s2.api.state = "conflict";
  s2.api.conflictInfo = { currentRevisionId: "r2", currentDraftVersion: 2 };
  const api2 = s2.api;
  const transport2 = async (r) =>
    r.path === "revisions/r2"
      ? {
          status: 200,
          body: {
            revisionId: "r2",
            html: "<p>x</p>",
            revision: { sections: [{ id: "contact", fields: { title: "Contact" } }] },
          },
        }
      : orig(r);
  // swap transport by rebuilding session state is complex; instead test
  // via a fresh adapter wired to transport2 with conflict preset:
  const fresh = createSectionApiAdapter({ transport: transport2 });
  fresh.base = {
    revisionId: "r1",
    draftVersion: 1,
    html: "<p>o</p>",
    structured: true,
    manifest: { sections: [{ id: "hero", fields: { title: "Old" } }] },
  };
  fresh.selectedId = "hero";
  fresh.draftChanges = { title: "Mine" };
  fresh.state = "conflict";
  fresh.conflictInfo = { currentRevisionId: "r2", currentDraftVersion: 2 };
  assert.equal(await fresh.reloadAndReview(), "reviewing");
  assert.match(fresh.message, /isn't in the latest/);
  assert.equal(fresh.draftChanges.title, "Mine"); // shown, not dropped
  assert.equal(fresh.select("contact"), "reviewing"); // blocked until discard
  assert.equal(fresh.cancel(), "editing");
  assert.equal(fresh.select("contact"), "editing");
  assert.equal(api2.state, "conflict");
});

test("settle reopen mismatch/invalid manifest: saved receipt, honest message, reload offered", async () => {
  const backend = createFixtureBackend();
  const transport = async (r) => {
    const res = await backend.transport(r);
    if (r.method === "GET" && r.path.startsWith("revisions/") && backend.draftVersion === 2)
      return {
        status: 200,
        body: {
          revisionId: backend.revisionId,
          html: "<p>other</p>",
          revision: {
            sections: [
              { id: "hero", fields: { title: "Other" } },
              { id: "contact", fields: { title: "Contact" } },
            ],
          },
        },
      };
    return res;
  };
  const { api } = await saved(transport);
  await api.preview({ title: "Mine" });
  assert.equal(await api.apply(), "applied");
  assert.equal(api.reopenVerified, false);
  assert.match(api.message, /doesn't show that change/);
  assert.equal(sectionControlsView(api).canReload, true);
});

test("normalize hardening + contract version gate keep plain page unsupported", async () => {
  const api = createSectionApiAdapter({
    transport: async () => ({
      status: 200,
      body: {
        revisionId: "r1",
        draftVersion: -3,
        html: 42,
        revision: { sections: [{ id: "hero", fields: { title: "Hi" } }] },
      },
    }),
  });
  await api.load("r1");
  assert.equal(api.base.draftVersion, null);
  assert.equal(api.base.html, null);
  const api2 = createSectionApiAdapter({
    transport: async () => {
      throw new Error("x");
    },
  });
  assert.equal(
    api2.acceptGenerated({
      status: "completed",
      html: "<p>page</p>",
      revision: {
        id: "draft",
        sectionContractVersion: 99,
        sections: [{ id: "hero", fields: { title: "Hi" } }],
      },
    }),
    "unsupported",
  );
  assert.equal(api2.base.html, "<p>page</p>"); // exact page kept, no controls
});

test("view: busy, unsaved, duplicate labels, aria-invalid/describedby", () => {
  const session = {
    state: "invalid",
    selectedId: "a",
    draftChanges: { title: "X" },
    message: "Bad <field>",
    receipt: null,
    base: {
      revisionId: "r1",
      manifest: {
        sections: [
          { id: "a", label: "Hero", fields: { title: "Old" } },
          { id: "b", label: "Hero", fields: { title: "Old" } },
        ],
      },
    },
  };
  const view = sectionControlsView(session);
  assert.deepEqual(
    view.sections.map((s) => s.label),
    ["Hero (1)", "Hero (2)"],
  );
  assert.equal(view.unsavedChanges, true);
  const html = renderSectionPanel(view, { panel: "p" });
  assert.match(html, /Unsaved changes/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /aria-describedby="p-msg"/);
  assert.doesNotMatch(html, /Bad <field>/);
  const busy = renderSectionPanel(
    sectionControlsView({ ...session, state: "applying", draftChanges: null }),
    { panel: "p" },
  );
  assert.match(busy, /aria-busy="true"/);
  assert.match(busy, /Applying and saving/);
});

test("shell renders: toggle aria-pressed/disabled + listbox rows escaped", () => {
  assert.match(renderSelectModeToggle({ mode: "select", available: true }), /aria-pressed="true"/);
  assert.match(renderSelectModeToggle({ mode: "preview", available: false }), /disabled/);
  assert.match(
    renderSelectModeToggle({ mode: "preview", available: false }),
    /isn't available yet/,
  );
  const html = renderSectionList([
    { id: 'x"', label: "<Hero>", selected: true, tabIndex: 0, minHeightPx: 44 },
  ]);
  assert.match(html, /role="listbox"/);
  assert.match(html, /&lt;Hero&gt;/);
  assert.doesNotMatch(html, /data-shell-section="x""/);
});

test("selection: PageUp/Down, typeahead, non-object/kind hardening", () => {
  const sections = Array.from({ length: 8 }, (_, i) => ({
    id: `s${i}`,
    label: i === 6 ? "Contact" : `Sec ${i}`,
  }));
  const m = createSectionSelection({ sections, selectedId: "s0" });
  assert.equal(m.key("PageDown").focusedId, "s5");
  assert.equal(m.key("PageUp").focusedId, "s0");
  assert.equal(m.key("c").focusedId, "s6");
  const bad = createSectionSelection({ sections: [null, { id: "a", label: 7 }], selectedId: "a" });
  assert.equal(bad.enabled, false);
  assert.equal(bad.rows()[1].label, "a");
});

test("joined mount: preview dedupe, unsaved note, leaveGuard, dispose, unique ids", async () => {
  const backend = createFixtureBackend();
  const { listeners, root } = fakeRoot();
  const frames = [];
  const mount = createJoinedSectionMount({
    root,
    transport: backend.transport,
    onPreviewHtml: (h, m) => frames.push([h, m.unsaved]),
  });
  await mount.acceptGenerated(backend.generateBody());
  assert.equal(mount.leaveGuard().reason, "unsaved-website");
  await mount.firstSave();
  const n = frames.length;
  mount.render();
  mount.render();
  assert.equal(frames.length, n); // no gratuitous frame reload
  listeners.input({ target: { dataset: { sectionTitle: "" }, value: "Typed" } });
  assert.match(root.innerHTML, /Unsaved changes/);
  assert.equal(mount.leaveGuard().blocked, true);
  assert.match(root.innerHTML, /id="section-panel-\d+-title"/);
  mount.unmount();
  mount.unmount();
  assert.equal(root.innerHTML, "");
  mount.render();
  assert.equal(root.innerHTML, ""); // disposed: no resurrection
  assert.equal(await mount.load("rev-1"), mount.session.state);
});

test("joined mount keyboard: Escape cancels preview, Ctrl+Enter previews/applies", async () => {
  const backend = createFixtureBackend();
  const { listeners, root } = fakeRoot();
  const mount = createJoinedSectionMount({ root, transport: backend.transport });
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  listeners.input({ target: { dataset: { sectionTitle: "" }, value: "Keys" } });
  listeners.keydown({ key: "Enter", ctrlKey: true });
  await tick();
  await tick();
  assert.equal(mount.session.state, "previewing");
  listeners.keydown({ key: "Escape" });
  await tick();
  assert.equal(mount.session.state, "editing");
  assert.equal(mount.session.candidate, null);
});

test("host shellHtml/shellAction, leaveGuard, dispose rejects", async () => {
  const backend = createFixtureBackend();
  const { root } = fakeRoot();
  const host = createStudioSectionHost({
    enabled: true,
    root,
    previewFrame: { srcdoc: "" },
    transport: backend.transport,
    projectId: "p1",
    nonce: "n",
    frameId: "f",
  });
  await host.acceptGenerated(backend.generateBody());
  await host.firstSave();
  assert.match(host.shellHtml(), /Tap a section to edit/);
  assert.match(host.shellHtml(), /role="listbox"/);
  const { shellAction } = host; // destructured: no this-binding trap
  assert.equal(shellAction("toggle-select").mode, "select");
  assert.equal(shellAction("select-section", "contact").selectedId, "contact");
  assert.equal(host.leaveGuard().blocked, false);
  host.unmount();
  assert.equal(host.shellHtml(), "");
  assert.equal(host.selectFromList("hero").reason, "disposed");
  assert.deepEqual(host.rows(), []);
});

test("host announces pending switch cleared by site change; blocked switch announces", async () => {
  const backend = createFixtureBackend();
  const { root } = fakeRoot();
  const notes = [];
  const host = createStudioSectionHost({
    enabled: true,
    root,
    previewFrame: { srcdoc: "" },
    transport: backend.transport,
    projectId: "p1",
    nonce: "n",
    frameId: "f",
    onAnnouncement: (m) => notes.push(m),
  });
  await host.acceptGenerated(backend.generateBody());
  await host.firstSave();
  host.mount.session.draftChanges = { title: "Typed" };
  host.mount.session.state = "invalid";
  const blocked = host.selectFromList("contact");
  assert.equal(blocked.requiresResolve, true);
  assert.match(blocked.announcement, /discard/);
  backend.externalAdvance();
  await host.load(backend.revisionId, { draftVersion: backend.draftVersion });
  host.refresh();
  assert.ok(notes.some((m) => /pending section switch was cleared/.test(m)));
});
