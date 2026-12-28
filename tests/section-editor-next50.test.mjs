import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { createJoinedSelection } from "../public/joined-selection.mjs";
import { createStudioSectionHost } from "../public/studio-host-bridge.mjs";
import { createJoinedSectionMount } from "../public/joined-mount.mjs";
import {
  captureFocus,
  restoreFocus,
  sectionControlsView,
  renderSectionPanel,
} from "../public/section-view.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";

const session = (state = "browsing") => ({
  state,
  selectedId: "hero",
  draftChanges: null,
  base: {
    revisionId: "rev-1",
    manifest: {
      sections: [
        { id: "hero", fields: { title: "Hi" } }, // no label/kind
        { id: "contact", kind: "contact", fields: { title: "C" } },
      ],
    },
  },
  select(id) {
    this.selectedId = id;
  },
  cancel() {},
});

test("bridge: incomplete binding never authenticates (undefined===undefined)", () => {
  const sel = createJoinedSelection({ session: session() }); // no nonce/frame/project
  assert.equal(sel.setMode("select").mode, "select");
  const r = sel.handleBridgeMessage({ sectionId: "contact" });
  assert.deepEqual([r.rejected, r.reason], [true, "bridge-not-bound"]);
  assert.equal(sel.selectedId, "hero");
});

test("bridge: extra action fields / non-string sectionId rejected, no mutation", () => {
  const s = session();
  const sel = createJoinedSelection({
    session: s,
    projectId: "p",
    revisionId: "rev-1",
    nonce: "n",
    frameId: "f",
  });
  sel.setMode("select");
  const base = {
    nonce: "n",
    projectId: "p",
    revisionId: "rev-1",
    frameId: "f",
    sectionId: "contact",
  };
  assert.equal(sel.handleBridgeMessage({ ...base, action: "apply" }).reason, "malformed-message");
  assert.equal(sel.handleBridgeMessage({ ...base, sectionId: 7 }).reason, "malformed-message");
  assert.equal(sel.handleBridgeMessage(null).reason, "malformed-message");
  assert.equal(s.selectedId, "hero");
  assert.equal(sel.handleBridgeMessage(base).selectedId, "contact"); // exact shape works
  assert.equal(sel.rows()[0].label, "hero"); // label fallback, no kind crash
});

test("bridge: undo-refused blocks switch (no model/session desync)", () => {
  const s = session("undo-refused");
  const sel = createJoinedSelection({
    session: s,
    projectId: "p",
    revisionId: "rev-1",
    nonce: "n",
    frameId: "f",
  });
  const r = sel.selectFromList("contact");
  assert.equal(r.requiresResolve, true);
  assert.equal(sel.selectedId, "hero");
  assert.equal(s.selectedId, "hero");
  assert.equal(sel.confirmDiscardAndSelect().requiresResolve, true); // cancel can't clear it
});

test("host: select mode refused without frame binding; list still works", async () => {
  const backend = createFixtureBackend();
  const root = { innerHTML: "", addEventListener() {}, removeEventListener() {} };
  const host = createStudioSectionHost({
    enabled: true,
    root,
    transport: backend.transport,
    projectId: "p",
  });
  await host.acceptGenerated(backend.generateBody());
  await host.firstSave();
  assert.equal(host.setSelectMode(true).reason, "bridge-not-bound");
  assert.equal(host.selectFromList("contact").selectedId, "contact");
  // Dropdown-style session switch then refresh: rows follow session.
  host.session.select("hero");
  host.refresh();
  assert.equal(host.rows().find((r) => r.ariaSelected).id, "hero");
});

test("focus: caret preserved; unsupported falls back to heading, never BODY", () => {
  const input = {
    dataset: { sectionTitle: "" },
    value: "Hello world",
    selectionStart: 5,
    selectionEnd: 5,
  };
  const root1 = { ownerDocument: { activeElement: input, body: {} }, contains: () => true };
  const cap = captureFocus(root1);
  let caret = null,
    focused = null;
  const next = {
    disabled: false,
    value: "Hello world",
    focus: () => {
      focused = "title";
    },
    setSelectionRange: (a, b) => {
      caret = [a, b];
    },
  };
  restoreFocus({ querySelector: (s) => (s === "[data-section-title]" ? next : null) }, cap);
  assert.equal(focused, "title");
  assert.deepEqual(caret, [5, 5]);
  const heading = {
    disabled: false,
    focus: () => {
      focused = "heading";
    },
  };
  restoreFocus(
    { querySelector: (s) => (s === "[data-section-heading]" ? heading : null) },
    { selector: '[data-section-action="apply"]' },
  );
  assert.equal(focused, "heading");
  assert.match(
    renderSectionPanel(sectionControlsView({ state: "unsupported", base: null })),
    /data-section-heading/,
  );
});

test("undo: nothing-to-undo disables control and never re-dispatches", async () => {
  let calls = 0;
  const api = createSectionApiAdapter({
    transport: async () => {
      calls++;
      return { status: 409, body: { error: "nothing_to_undo" } };
    },
  });
  api.base = {
    revisionId: "r1",
    draftVersion: 2,
    manifest: { sections: [{ id: "hero", fields: { title: "Hi" } }] },
    html: "<h1>Hi</h1>",
  };
  api.selectedId = "hero";
  api.state = "browsing";
  assert.equal(await api.undo(), "nothing-to-undo");
  assert.equal(sectionControlsView(api).controls.undo.disabled, true);
  assert.equal(await api.undo(), "nothing-to-undo");
  assert.equal(calls, 1); // second click: zero dispatch
});

test("plain-HTML fallback: generated page kept, no dead controls, no writes", async () => {
  const backend = createFixtureBackend();
  const root = { innerHTML: "", addEventListener() {}, removeEventListener() {} };
  const mount = createJoinedSectionMount({ root, transport: backend.transport });
  await mount.acceptGenerated({ status: "completed", html: "<p>legacy page</p>" });
  assert.equal(mount.session.state, "unsupported");
  assert.equal(mount.previewHtml, "<p>legacy page</p>"); // page intact in frame
  assert.match(root.innerHTML, /keep editing the whole page/);
  assert.doesNotMatch(root.innerHTML, /data-section-action|data-joined-action/);
  assert.equal(await mount.session.undo(), "unsupported");
  assert.equal(backend.calls.length, 0);
});

test("plain-HTML project read + not_structured load clears prior site base", async () => {
  const api = createSectionApiAdapter({
    transport: async () => ({ status: 409, body: { error: "not_structured" } }),
  });
  assert.equal(
    await api.openProjectRevision({
      revisionId: "r9",
      draftVersion: 3,
      html: "<p>old</p>",
      revision: { id: "r9" },
    }),
    "unsupported",
  );
  assert.equal(api.base.html, "<p>old</p>");
  api.base = { revisionId: "other", html: "<p>other site</p>", manifest: { sections: [] } };
  assert.equal(await api.load("r9"), "unsupported");
  assert.equal(api.base, null); // never preview the previous site
});

test("settle: transient reopen failure retried once, exact html adopted", async () => {
  const backend = createFixtureBackend();
  let gets = 0;
  const transport = async (req) => {
    if (req.method === "GET" && req.path.startsWith("revisions/") && ++gets === 1)
      throw new Error("flaky");
    return backend.transport(req);
  };
  const api = createSectionApiAdapter({ transport });
  api.acceptGenerated(backend.generateBody());
  await api.firstSave();
  await api.preview({ title: "New heading" });
  assert.equal(await api.apply(), "applied");
  assert.equal(api.reopenVerified, true);
  assert.match(api.base.html, /New heading/);
});
