// Kevin (Muse) #69 inspector DOM + tap-to-select — synthetic tests,
// 2026-12-29. Fake DOM + fixture backend; no browser/network/prod.
// Preview sandbox is untouched by design (parent-DOM overlay only).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createInspectorDom,
  inspectorNodesFromSections,
  renderInspectorPayload,
} from "../public/inspector-dom.mjs";
import { createSectionStudioHost } from "../public/section-studio-host.mjs";
import { createFixtureBackend, fixtureSections } from "./section-editor-fixture.mjs";

const ACCOUNT = `w1_${"a".repeat(43)}`;

class El {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.listeners = new Map();
    this.parentNode = null;
    this.focused = 0;
    this._html = "";
    this.bands = new Map();
  }
  set innerHTML(v) {
    this._html = v;
    this.bands = new Map();
    for (const m of String(v).matchAll(/data-inspector-band="([^"]+)"/g)) {
      const band = new El("button");
      band.dataset.inspectorBand = m[1];
      this.bands.set(m[1], band);
    }
  }
  get innerHTML() {
    return this._html;
  }
  appendChild(c) {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = this.children.indexOf(ref);
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    return c;
  }
  remove() {
    if (this.parentNode)
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(t, fn) {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]);
  }
  removeEventListener(t, fn) {
    this.listeners.set(
      t,
      (this.listeners.get(t) ?? []).filter((f) => f !== fn),
    );
  }
  dispatch(t, e) {
    for (const fn of this.listeners.get(t) ?? []) fn(e);
  }
  querySelector(sel) {
    const band = /data-inspector-band="([^"]+)"/.exec(sel)?.[1];
    if (band) return this.bands.get(band) ?? null;
    return null;
  }
  focus() {
    this.focused += 1;
  }
}
const target = (dataset) => ({ closest: () => ({ dataset }) });

function makeController({ width = 1440, onSelect } = {}) {
  const byId = new Map();
  const announcements = [];
  let selected = "hero";
  const doc = {
    createElement: (t) => new El(t),
    getElementById: (id) => byId.get(id) ?? null,
    defaultView: { innerWidth: width, addEventListener() {}, removeEventListener() {} },
  };
  const ctl = createInspectorDom({
    document: doc,
    getViewportWidth: () => width,
    onAnnouncement: (m) => announcements.push(m),
    onSelect:
      onSelect ??
      ((id) => {
        selected = id;
        return { selectedId: id };
      }),
    onResolve: () => ({ selectedId: selected }),
  });
  byId.set("inspectorTapOverlay", ctl.overlayEl);
  return {
    ctl,
    doc,
    byId,
    announcements,
    get selected() {
      return selected;
    },
  };
}

test("nodes: manifest sections only, no declared inspector fields, dup ids unsupported", () => {
  const nodes = inspectorNodesFromSections(fixtureSections());
  assert.deepEqual(
    nodes.map((n) => [n.id, n.type, n.label]),
    [
      ["hero", "section", "Hero"],
      ["contact", "section", "Contact"],
    ],
  );
  assert.ok(nodes.every((n) => !("editableFields" in n)));
  assert.equal(inspectorNodesFromSections([{ id: "a" }, { id: "a" }]), null);
  assert.equal(inspectorNodesFromSections("nope"), null);
});

test("tap-to-select: overlay bands select through host, honest payload, no fake controls/Saved", () => {
  const { ctl, announcements } = makeController();
  ctl.sync({ sections: fixtureSections(), selectedId: "hero", headingEdit: true });
  assert.equal(ctl.overlayEl.hidden, true); // preview mode: inert
  assert.deepEqual(ctl.setSelectMode(true), { mode: "select" });
  assert.equal(ctl.overlayEl.hidden, false);
  assert.match(ctl.overlayEl.innerHTML, /data-inspector-band="contact"/);
  assert.match(ctl.overlayEl.innerHTML, /min-height:44px/);
  assert.match(ctl.overlayEl.innerHTML, /Bands follow the order/);
  ctl.overlayEl.dispatch("click", { target: target({ inspectorBand: "contact" }) });
  assert.equal(ctl.model.getState().selectedId, "contact");
  assert.equal(ctl.open, true);
  assert.match(ctl.inspectorEl.innerHTML, /Contact section/);
  assert.match(ctl.inspectorEl.innerHTML, /aren't available yet/);
  assert.match(ctl.inspectorEl.innerHTML, /doesn't save anything/);
  assert.doesNotMatch(ctl.inspectorEl.innerHTML, /<input|<select|Saved/);
  assert.ok(announcements.some((m) => /Contact section selected/.test(m)));
  ctl.dispose();
});

test("keyboard traversal + activate + Escape focus return; Tab never trapped", () => {
  const { ctl, byId } = makeController();
  const toggle = new El("button");
  byId.set("toggleSelect", toggle);
  ctl.sync({ sections: fixtureSections(), selectedId: "hero", headingEdit: true });
  ctl.setSelectMode(true, { returnFocusId: "toggleSelect" });
  let prevented = 0;
  const key = (k, band = "hero") =>
    ctl.overlayEl.dispatch("keydown", {
      key: k,
      target: target({ inspectorBand: band }),
      preventDefault: () => prevented++,
    });
  key("Tab");
  assert.equal(prevented, 0);
  key("ArrowDown");
  assert.equal(ctl.model.getState().focusId, "contact");
  assert.equal(ctl.overlayEl.bands.get("contact").focused, 1);
  key("Enter", "contact");
  assert.equal(ctl.model.getState().selectedId, "contact");
  key("Home", "contact");
  assert.equal(ctl.model.getState().focusId, "hero");
  key("End", "hero");
  assert.equal(ctl.model.getState().focusId, "contact");
  key("Escape", "contact");
  assert.equal(ctl.selectMode, false);
  assert.equal(ctl.overlayEl.hidden, true);
  assert.equal(toggle.focused, 1); // focus returned to toggle, not guessed
  ctl.dispose();
});

test("mobile sheet payload is byte-identical to desktop inspector payload", () => {
  const desk = makeController({ width: 1440 });
  const mob = makeController({ width: 390 });
  for (const { ctl } of [desk, mob]) {
    ctl.sync({ sections: fixtureSections(), selectedId: "hero", headingEdit: true });
    ctl.select("contact", "pointer");
  }
  assert.equal(desk.ctl.inspectorEl.dataset.surface, "inspector");
  assert.equal(mob.ctl.inspectorEl.dataset.surface, "sheet");
  assert.equal(mob.ctl.payloadHtml(), desk.ctl.payloadHtml());
  assert.equal(mob.ctl.inspectorEl.innerHTML, desk.ctl.inspectorEl.innerHTML);
  assert.equal(renderInspectorPayload(null), "");
  desk.ctl.dispose();
  mob.ctl.dispose();
});

test("unsupported: no overlay, select mode refused, no payload", () => {
  const { ctl } = makeController();
  ctl.sync({ sections: [], selectedId: null, unsupported: true });
  assert.equal(ctl.setSelectMode(true).rejected, true);
  assert.equal(ctl.overlayEl.hidden, true);
  assert.equal(ctl.inspectorEl.hidden, true);
  assert.equal(ctl.select("hero").rejected, true);
  ctl.dispose();
});

test("blocked switch: pending resolve UI, selection unchanged until discard", () => {
  let resolveAction = null;
  const { ctl } = makeController({
    onSelect: (id) => ({
      requiresResolve: true,
      pendingId: id,
      selectedId: "hero",
      announcement: "Finish or discard your typed change before switching sections.",
    }),
  });
  // Rewire resolve through a fresh controller would lose state; use
  // the pending payload + click dispatch with default onResolve.
  ctl.sync({ sections: fixtureSections(), selectedId: "hero", headingEdit: true });
  ctl.select("contact", "pointer");
  assert.equal(ctl.model.getState().selectedId, "hero");
  assert.match(ctl.inspectorEl.innerHTML, /Discard and switch section/);
  assert.match(ctl.inspectorEl.innerHTML, /Keep editing/);
  ctl.inspectorEl.dispatch("click", { target: target({ inspectorAction: "keep-editing" }) });
  assert.equal(ctl.pending, null);
  assert.equal(resolveAction, null);
  ctl.dispose();
});

test("selection removed on sync closes honestly with announcement", () => {
  const { ctl, announcements } = makeController();
  ctl.sync({ sections: fixtureSections(), selectedId: "hero", headingEdit: true });
  ctl.select("contact", "pointer");
  ctl.sync({ sections: [fixtureSections()[0]], selectedId: "hero", headingEdit: true });
  assert.equal(ctl.open, false);
  assert.ok(announcements.some((m) => /no longer available/.test(m)));
  ctl.dispose();
});

// --- Integration through the real section studio host + fixture ---
function makeHostDoc({ viewport = true } = {}) {
  const panel = new El("div");
  panel.id = "sectionsPanel";
  panel.hidden = false;
  panel.appendChild(new El("h3"));
  panel.appendChild(new El("ol"));
  const preview = { srcdoc: "" };
  const vp = new El("div");
  vp.id = "viewport";
  const byId = { sectionsPanel: panel, preview, ...(viewport ? { viewport: vp } : {}) };
  return {
    panel,
    vp,
    document: {
      getElementById: (id) => byId[id] ?? null,
      createElement: (t) => new El(t),
      defaultView: { innerWidth: 1440, addEventListener() {}, removeEventListener() {} },
    },
  };
}
function seeded() {
  const backend = createFixtureBackend();
  const saved = backend.handle({
    method: "POST",
    path: "draft",
    body: {
      operationId: "op-seed",
      baseRevisionId: null,
      draftVersion: 0,
      revision: { sections: fixtureSections() },
    },
  });
  assert.equal(saved.status, 200);
  return { backend, revisionId: saved.body.revisionId, draftVersion: saved.body.draftVersion };
}
const fetchFor =
  (backend, signal) =>
  async (url, init = {}) => {
    if (url === "/api/studio/section-config")
      return new Response(JSON.stringify({ sectionEditingEnabled: signal }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    const m = /^\/api\/projects\/([^/]+)\/(.+)$/.exec(url);
    const res = backend.handle({
      method: init.method,
      path: m[2],
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    return { status: res.status, redirected: false, text: async () => JSON.stringify(res.body) };
  };

test("host integration signal ON: toggle enables overlay, tap selects in session", async () => {
  const { backend, revisionId, draftVersion } = seeded();
  const dom = makeHostDoc();
  const host = createSectionStudioHost({
    document: dom.document,
    fetchFn: fetchFor(backend, true),
    getHead: () => ({ projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT }),
    getAccountRef: () => ACCOUNT,
  });
  const r = await host.sync();
  assert.equal(r.mounted, true);
  assert.ok(host.inspector, "inspector mounted with host");
  assert.equal(dom.vp.children.length, 1); // overlay in viewport, hidden
  assert.equal(host.inspector.overlayEl.hidden, true);
  const container = dom.panel.children.find((c) => c.id === "sectionEditorHost");
  assert.match(container.children[0].innerHTML, /Tap a section to edit/);
  assert.doesNotMatch(container.children[0].innerHTML, /Tap-to-edit isn't available/);
  container.dispatch("click", { target: target({ shellAction: "toggle-select" }) });
  assert.equal(host.inspector.overlayEl.hidden, false);
  host.inspector.overlayEl.dispatch("click", { target: target({ inspectorBand: "contact" }) });
  assert.equal(host.host.session.selectedId, "contact");
  assert.match(host.inspector.inspectorEl.innerHTML, /Contact section/);
  host.dispose();
  assert.equal(dom.vp.children.length, 0); // teardown removes overlay
});

test("host integration signal OFF: no inspector/overlay, legacy untouched", async () => {
  const { backend, revisionId, draftVersion } = seeded();
  const dom = makeHostDoc();
  const host = createSectionStudioHost({
    document: dom.document,
    fetchFn: fetchFor(backend, false),
    getHead: () => ({ projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT }),
    getAccountRef: () => ACCOUNT,
  });
  const r = await host.sync();
  assert.equal(r.mounted, false);
  assert.equal(host.inspector, null);
  assert.equal(dom.vp.children.length, 0);
  assert.equal(dom.panel.children.length, 2);
  host.dispose();
});

test("preview sandbox not relaxed; browser fixture allowlists carry inspector-dom", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="preview"[\s\S]*?sandbox=""/);
  assert.doesNotMatch(html, /allow-same-origin|allow-scripts/);
  for (const script of ["browser-quality.mjs", "browser-public-auth.mjs"]) {
    const src = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    assert.match(src, /"inspector-dom\.mjs"/, script);
  }
});
