// #68 palette host — standalone tests (Kevin, 2026-12-28).
// Run: node --test palette-host.test.mjs   (no repo, no network)
// Fakes implement only the DOM/module surface palette-host.mjs uses;
// the real palette module is injected at fold time, never imported here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createPaletteHost,
  DIRTY_APPLY_MESSAGE,
  GATE_ON_HINT,
  PALETTE_PENDING_KEY_PREFIX,
} from "../public/join/palette-host.mjs";

class FakeElement {
  constructor(tag, ownerDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.dataset = {};
    this.hidden = false;
    this.textContent = "";
    this.className = "";
    this.tabIndex = 0;
    this.focused = false;
    this._classes = new Set();
    this._listeners = [];
    this.classList = {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      contains: (c) => this._classes.has(c),
      toggle: (c, force) => (force ? this._classes.add(c) : this._classes.delete(c)),
    };
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren() {
    this.children = [];
  }
  set innerHTML(v) {
    if (v === "") this.children = [];
  }
  get innerHTML() {
    return "";
  }
  addEventListener(type, fn, capture = false) {
    this._listeners.push({ type, fn, capture: !!capture });
  }
  removeEventListener(type, fn, capture = false) {
    this._listeners = this._listeners.filter(
      (l) => !(l.type === type && l.fn === fn && l.capture === !!capture),
    );
  }
  focus() {
    this.focused = true;
  }
}

// Minimal event path: root capture -> panel listeners -> root bubble,
// honouring stopPropagation, so the dirty-Apply guard is really tested.
async function fireClick(root, panelRoot, target) {
  const event = {
    target,
    stopped: false,
    preventDefault() {},
    stopPropagation() {
      this.stopped = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
  };
  for (const l of root._listeners.filter((x) => x.type === "click" && x.capture)) {
    l.fn(event);
    if (event.stopped) return event;
  }
  for (const l of panelRoot._listeners.filter((x) => x.type === "click")) {
    await l.fn(event);
    if (event.stopped) return event;
  }
  for (const l of root._listeners.filter((x) => x.type === "click" && !x.capture)) l.fn(event);
  return event;
}

function makeHarness({ dirty = false, storage = true, timers = null } = {}) {
  const doc = { createElement: (tag) => new FakeElement(tag, doc) };
  const root = new FakeElement("div", doc);
  root.hidden = true;
  const hint = new FakeElement("p", doc);
  hint.textContent = "Palette presets (read-only preview). Theme editing isn't available yet.";
  const client = { reopen() {}, save() {}, check() {} };
  const calls = {
    factory: [],
    mounts: [],
    frame: [],
    heads: [],
    errors: [],
    storageOps: [],
    palettePreviewStarted: 0,
  };
  const backend = storage
    ? {
        _map: new Map(),
        getItem(k) {
          calls.storageOps.push(["get", k]);
          return this._map.get(k) ?? null;
        },
        setItem(k, v) {
          calls.storageOps.push(["set", k, v]);
          this._map.set(k, v);
        },
        removeItem(k) {
          calls.storageOps.push(["remove", k]);
          this._map.delete(k);
        },
      }
    : null;
  const state = { dirty };
  const studios = [];

  const createPaletteStudio = (args) => {
    calls.factory.push(args);
    const studio = {
      args,
      viewState: { state: "closed", locked: false },
      opens: 0,
      applies: 0,
      cancels: 0,
      openGate: null, // optional promise to hold open() pending
      view() {
        return { ...this.viewState };
      },
      async open() {
        this.opens++;
        if (this.openGate) await this.openGate;
        this.viewState = { state: "current", locked: false };
        return this.view();
      },
      preview(candidate) {
        args.onPreview("<html>preview</html>");
        this.viewState = { state: "previewing", locked: false, candidate };
        return this.view();
      },
      previewPreset() {
        return this.preview({});
      },
      previewReset() {
        return this.preview({});
      },
      cancel() {
        this.cancels++;
        if (this.viewState.locked || this.viewState.state === "applying") return this.view();
        args.onPreview(null);
        this.viewState = { state: "current", locked: false };
        return this.view();
      },
      async apply() {
        this.applies++;
        args.onPreview(null);
        args.onApplied({
          revisionId: "rev-2",
          draftVersion: 2,
          html: "<html>applied</html>",
          palette: { "--bg": "#ffffff" },
        });
        this.viewState = { state: "applied", locked: false };
        return this.view();
      },
      async reload() {
        return this.open();
      },
      async checkSave() {
        return this.view();
      },
      async undoPrevious() {
        return this.view();
      },
    };
    studios.push(studio);
    return studio;
  };

  const mountPalettePanel = ({ root: panelRoot, studio }) => {
    const panel = {
      panelRoot,
      studio,
      renders: 0,
      unmounted: false,
      render() {
        this.renders++;
      },
      unmount() {
        this.unmounted = true;
        panelRoot.innerHTML = "";
      },
    };
    // Mirror the real mount's delegation for the actions under test.
    panelRoot.addEventListener("click", async (e) => {
      if (e.target?.dataset?.paletteAction === "apply") await studio.apply();
      else if (e.target?.dataset?.paletteAction === "cancel") studio.cancel();
    });
    calls.mounts.push(panel);
    return panel;
  };

  const host = createPaletteHost({
    createPaletteStudio,
    mountPalettePanel,
    client,
    root,
    hintElement: hint,
    onPreviewFrame: (html) => calls.frame.push(html),
    headUpdatePort: (head) => calls.heads.push(head),
    isDirty: () => state.dirty,
    storageBackend: backend,
    onPalettePreviewStarted: () => calls.palettePreviewStarted++,
    onError: (error, context) => calls.errors.push([String(error), context]),
    ...(timers ? { setTimer: timers.setTimer, clearTimer: timers.clearTimer } : {}),
  });
  return { host, root, hint, client, calls, backend, state, studios };
}

const applyButton = () => ({ dataset: { paletteAction: "apply" } });

test("gate-off boot touches nothing: no factory, mount, storage, hint, frame", async () => {
  const h = makeHarness();
  const result = await h.host.mount({ gateOn: false, projectId: "p1", sessionKey: "s1" });
  assert.deepEqual(result, { mounted: false, reason: "gate-off" });
  assert.equal(h.calls.factory.length, 0);
  assert.equal(h.calls.mounts.length, 0);
  assert.equal(h.calls.storageOps.length, 0);
  assert.equal(h.calls.frame.length, 0);
  assert.match(h.hint.textContent, /read-only preview/);
  assert.equal(h.root.hidden, true);
  assert.equal(h.host.getState().mounted, false);
});

test("gate-on mount: same client, storage adapter, hint swap, fresh open, render", async () => {
  const h = makeHarness();
  const result = await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  assert.equal(result.mounted, true);
  assert.equal(h.calls.factory.length, 1);
  const args = h.calls.factory[0];
  assert.equal(args.client, h.client); // identical bound save client
  assert.equal(args.projectId, "p1");
  args.storage.write(PALETTE_PENDING_KEY_PREFIX + "p1", "{}");
  assert.equal(args.storage.read(PALETTE_PENDING_KEY_PREFIX + "p1"), "{}");
  args.storage.clear(PALETTE_PENDING_KEY_PREFIX + "p1");
  assert.equal(h.backend._map.size, 0);
  assert.equal(h.hint.textContent, GATE_ON_HINT);
  assert.equal(h.root.hidden, false);
  assert.equal(h.studios[0].opens, 1);
  assert.ok(h.calls.mounts[0].renders >= 1);
  assert.equal(h.host.getState().storageEnabled, true);
});

test("remount same project+session reuses instance, no second open", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const again = await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  assert.equal(again.reused, true);
  assert.equal(h.calls.factory.length, 1);
  assert.equal(h.studios[0].opens, 1);
});

test("project switch tears down old, clears its pending key, opens new fresh", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  h.studios[0].preview({});
  h.backend._map.set(PALETTE_PENDING_KEY_PREFIX + "p1", "{}");
  await h.host.mount({ gateOn: true, projectId: "p2", sessionKey: "s1" });
  assert.equal(h.calls.mounts[0].unmounted, true);
  assert.equal(h.backend._map.has(PALETTE_PENDING_KEY_PREFIX + "p1"), false);
  assert.deepEqual(h.calls.frame, ["<html>preview</html>", null]); // preview restored
  assert.equal(h.calls.factory.length, 2);
  assert.equal(h.calls.factory[1].projectId, "p2");
  assert.equal(h.studios[1].opens, 1);
  assert.equal(h.hint.textContent, GATE_ON_HINT);
});

test("sign-out teardown restores hint, hides root, stale callbacks ignored", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const stale = h.calls.factory[0];
  h.host.teardown("sign-out");
  assert.equal(h.root.hidden, true);
  assert.match(h.hint.textContent, /read-only preview/);
  assert.equal(h.root.children.length, 0);
  stale.onPreview("<html>stale</html>");
  stale.onApplied({ revisionId: "r", draftVersion: 9, html: "x", palette: {} });
  assert.deepEqual(h.calls.frame, []);
  assert.deepEqual(h.calls.heads, []);
  assert.equal(h.host.getState().mounted, false);
});

test("dirty buffer blocks Apply in capture phase: zero saves, copy, focus", async () => {
  const h = makeHarness({ dirty: true });
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const panelRoot = h.calls.mounts[0].panelRoot;
  const dirtyHint = h.root.children[0];
  assert.equal(dirtyHint.hidden, false);
  assert.equal(dirtyHint.textContent, DIRTY_APPLY_MESSAGE);
  assert.equal(h.root.classList.contains("palette-host--dirty"), true);
  await fireClick(h.root, panelRoot, applyButton());
  assert.equal(h.studios[0].applies, 0);
  assert.equal(dirtyHint.focused, true);
  h.state.dirty = false;
  h.host.refreshDirty();
  assert.equal(dirtyHint.hidden, true);
  await fireClick(h.root, panelRoot, applyButton());
  assert.equal(h.studios[0].applies, 1);
  assert.equal(h.calls.heads.length, 1);
});

test("preview exclusivity: section preview cancels palette, restore first", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  h.studios[0].preview({});
  h.host.beforeSectionPreview();
  assert.deepEqual(h.calls.frame, ["<html>preview</html>", null]);
  assert.equal(h.host.getState().sectionPreviewActive, true);
  // A late palette restore must not clear the section preview.
  h.calls.factory[0].onPreview(null);
  assert.deepEqual(h.calls.frame, ["<html>preview</html>", null]);
  h.host.sectionPreviewEnded();
  assert.equal(h.host.getState().sectionPreviewActive, false);
});

test("palette preview takes over from section preview with notification", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  h.host.beforeSectionPreview();
  h.studios[0].preview({});
  assert.equal(h.calls.palettePreviewStarted, 1);
  assert.equal(h.host.getState().sectionPreviewActive, false);
  assert.deepEqual(h.calls.frame, ["<html>preview</html>"]);
});

test("onApplied forwards exact head shape once; malformed head refused", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const { onApplied } = h.calls.factory[0];
  assert.equal(onApplied({ revisionId: "rev-9", draftVersion: 3, html: "<h>", palette: {} }), true);
  assert.deepEqual(h.calls.heads, [
    { revisionId: "rev-9", draftVersion: 3, html: "<h>", palette: {} },
  ]);
  assert.equal(onApplied({ revisionId: "rev-9" }), false);
  assert.equal(onApplied(null), false);
  assert.equal(h.calls.heads.length, 1);
  assert.equal(h.calls.errors.length, 2);
});

test("section receipt re-opens palette fresh; locked queues until action settles", async () => {
  const h = makeHarness();
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const studio = h.studios[0];
  assert.deepEqual(await h.host.notifySectionApplied(), { refreshed: true });
  assert.equal(studio.opens, 2);
  studio.viewState = { state: "unknown", locked: true };
  assert.deepEqual(await h.host.notifySectionApplied(), {
    refreshed: false,
    reason: "queued-locked",
  });
  assert.equal(studio.opens, 2); // not clobbered while locked
  studio.viewState = { state: "previewing", locked: false };
  const panelRoot = h.calls.mounts[0].panelRoot;
  await fireClick(h.root, panelRoot, applyButton()); // wrapped apply flushes queue
  assert.equal(studio.applies, 1);
  assert.equal(studio.opens, 3);
  assert.equal(h.host.getState().pendingRefresh, false);
});

test("teardown during pending open: mount reports superseded, no render after", async () => {
  const h = makeHarness();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const mounting = (async () => {
    const p = h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
    h.studios[0].openGate = gate; // set before open's await resumes? see below
    return p;
  })();
  h.host.teardown("sign-out");
  release();
  const result = await mounting;
  // open() increments before awaiting the gate only if gate was set in
  // time; either way the mount must not claim success after teardown.
  assert.equal(result.mounted, false);
  assert.equal(h.host.getState().mounted, false);
  assert.equal(h.root.hidden, true);
});

test("storage omitted when no backend: factory gets undefined, state honest", async () => {
  const h = makeHarness({ storage: false });
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  assert.equal(h.calls.factory[0].storage, undefined);
  assert.equal(h.host.getState().storageEnabled, false);
  h.host.teardown("sign-out"); // must not throw without backend
});

test("gate-on validation: bad project/session/client throws, nothing mounted", async () => {
  const h = makeHarness();
  await assert.rejects(() => h.host.mount({ gateOn: true, projectId: "", sessionKey: "s1" }));
  await assert.rejects(() => h.host.mount({ gateOn: true, projectId: "p1" }));
  assert.equal(h.calls.factory.length, 0);
  assert.equal(h.root.hidden, true);
});

test("factory failure cleans up: root hidden, hint restored, no listener leak", async () => {
  const h = makeHarness();
  const host = createPaletteHost({
    createPaletteStudio: () => {
      throw new Error("boom");
    },
    mountPalettePanel: () => {
      throw new Error("unreachable");
    },
    client: h.client,
    root: h.root,
    hintElement: h.hint,
    onPreviewFrame: () => {},
    headUpdatePort: () => {},
    storageBackend: h.backend,
  });
  await assert.rejects(
    () => host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" }),
    /boom/,
  );
  assert.equal(h.root.hidden, true);
  assert.match(h.hint.textContent, /read-only preview/);
  assert.equal(h.root.children.length, 0);
  assert.equal(host.getState().mounted, false);
});

test("CSS artifact: V8 values, scoped selectors, sheet width, focus, dirty", () => {
  const fullCss = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const css = fullCss.slice(fullCss.indexOf("#68 palette panel"));
  for (const token of ["#1c352c", "#194f40", "#f6f8f5", "13px", "15px", "1.5"])
    assert.ok(css.includes(token), `missing V8 value ${token}`);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /#paletteStudio \.palette-panel/);
  assert.match(css, /#paletteStudio \.palette-field/);
  assert.match(css, /#paletteStudio \.palette-warnings/);
  assert.match(css, /#paletteStudio \.palette-swatch/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /palette-host--dirty/);
  // No unscoped palette selectors that could restyle legacy Studio.
  // Parse whole selectors (Prettier may wrap long ones across lines).
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const chunk of uncommented.split("{")) {
    const selector = chunk.split("}").pop().trim().replace(/\s+/g, " ");
    if (/^\.palette-/.test(selector)) assert.fail(`unscoped selector: ${selector}`);
  }
});

test("folded markup + allowlists carry the exact fold contract", () => {
  const markup = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(markup, /<div id="paletteStudio" hidden><\/div>/);
  assert.match(markup, /id="paletteHint"/);
  assert.match(markup, /id="paletteList"/);
  // palette-studio.mjs (byte-pinned module) is injected by studio-join;
  // every palette module in the static graph is allowlisted.
  for (const script of ["browser-quality.mjs", "browser-public-auth.mjs"]) {
    const allowlist = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    for (const entry of [
      '"join/palette-client-bridge.mjs",',
      '"join/palette-host.mjs",',
      '"join/palette-studio-host.mjs",',
      '"join/palette-studio.mjs",',
    ])
      assert.ok(allowlist.includes(entry), `${script} ${entry}`);
  }
});

test("dirty banner from the rolling-bind settle clears itself (Dot HOLD #347)", async () => {
  const scheduled = [];
  const timers = {
    setTimer: (fn, ms) => {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
    clearTimer: () => {},
  };
  const h = makeHarness({ dirty: true, timers });
  await h.host.mount({ gateOn: true, projectId: "p1", sessionKey: "s1" });
  const dirtyHint = h.root.children[0];
  assert.equal(dirtyHint.hidden, false);
  assert.match(dirtyHint.textContent, /Save or discard/);
  assert.equal(scheduled.length, 1);
  // Rolling bind settles clean with no palette event; the bounded
  // re-check must clear the stale banner.
  h.state.dirty = false;
  scheduled[0].fn();
  assert.equal(dirtyHint.hidden, true);
  assert.equal(h.root.classList.contains("palette-host--dirty"), false);
  // Real dirty state keeps the banner and the Apply guard.
  h.state.dirty = true;
  assert.equal(h.host.refreshDirty(), true);
  assert.equal(dirtyHint.hidden, false);
});
