// #68 palette Studio mount — joined host tests (Kevin, 2026-12-29).
// Real palette-studio + palette-host + palette-studio-host + client
// bridge over a fake canonical adapter (same shapes canonical-adapter
// returns). No network/inference/spend; mounted browser journey and
// screen-reader pass remain owed before any switch-on.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPaletteStudio, mountPalettePanel } from "../public/join/palette-studio.mjs";
import { createPaletteClientBridge } from "../public/join/palette-client-bridge.mjs";
import { createPaletteStudioHost } from "../public/join/palette-studio-host.mjs";
import { createCanonicalAdapter } from "../public/canonical-adapter.mjs";

const ACCOUNT = `w1_${"a".repeat(43)}`;
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOKENS =
  ":root{--bg:#f6f0e4;--surface:#efe7d8;--ink:#344b34;--muted:#5c6b5c;--accent:#71865d;--accent-ink:#ffffff;--line:#d8cfba}";
const docHtml = (body = "<h1>Café</h1>") =>
  `<!doctype html><html><head><style>${TOKENS}</style></head><body>${body}</body></html>`;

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
    this._html = "";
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
    this._html = v;
    if (v === "") this.children = [];
  }
  get innerHTML() {
    return this._html;
  }
  addEventListener(type, fn, capture = false) {
    this._listeners.push({ type, fn, capture: !!capture });
  }
  removeEventListener(type, fn, capture = false) {
    this._listeners = this._listeners.filter(
      (l) => !(l.type === type && l.fn === fn && l.capture === !!capture),
    );
  }
  querySelectorAll() {
    return [];
  }
  focus() {}
}

async function fireClick(root, target) {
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
    if (event.stopped) return;
  }
  const panelRoot = root.children.find((c) => c.className === "palette-host-panel");
  for (const l of panelRoot?._listeners.filter((x) => x.type === "click") ?? []) {
    await l.fn(event);
    if (event.stopped) return;
  }
}

function makeHarness({ signal = true, structured = false, dirty = false, onOpen = null } = {}) {
  const byId = {};
  const document = {
    activeElement: null,
    createElement: (tag) => new FakeElement(tag, document),
    getElementById: (id) => byId[id] ?? null,
  };
  const root = new FakeElement("div", document);
  root.hidden = true;
  const hint = new FakeElement("p", document);
  hint.textContent = "Palette presets (read-only preview). Theme editing isn't available yet.";
  byId.paletteStudio = root;
  byId.paletteHint = hint;

  let seq = 0;
  const server = { revisionId: `rev-${++seq}`, draftVersion: 1, html: docHtml() };
  const calls = { open: 0, save: 0, check: 0, frame: [], heads: [] };
  const adapter = {
    selectionToken: (projectId) => ({ projectId }),
    async open(projectId, { paint } = {}) {
      calls.open++;
      onOpen?.();
      assert.equal(projectId, PROJECT);
      assert.equal(paint, false);
      if (structured)
        return {
          action: "blocked",
          reason: "unsupported_revision",
          project: { projectId, revisionId: server.revisionId, draftVersion: 1, html: null },
        };
      return {
        action: "accept",
        reason: "ok",
        project: { projectId, ...server },
      };
    },
    async save(projectId, html, ctx) {
      calls.save++;
      if (ctx.baseRevisionId !== server.revisionId || ctx.draftVersion !== server.draftVersion)
        return { action: "conflict", reason: "conflict", kind: "conflict", unknown: false };
      server.revisionId = `rev-${++seq}`;
      server.draftVersion += 1;
      server.html = html;
      return {
        action: "accept",
        kind: "saved",
        revisionId: server.revisionId,
        draftVersion: server.draftVersion,
        unknown: false,
      };
    },
    async check() {
      calls.check++;
      return { action: "none", reason: "no_pending_operation", kind: "no_pending_operation" };
    },
  };
  const state = {
    dirty,
    head: {
      projectId: PROJECT,
      revisionId: server.revisionId,
      draftVersion: 1,
      accountRef: ACCOUNT,
    },
    accountRef: ACCOUNT,
  };
  const storageMap = new Map();
  const host = createPaletteStudioHost({
    document,
    fetchFn: async () => {
      throw new Error("loadFlag injected; fetch must not run");
    },
    loadFlag: async () => signal,
    getHead: () => state.head,
    getAccountRef: () => state.accountRef,
    createPaletteStudio,
    mountPalettePanel,
    client: createPaletteClientBridge({ adapter }),
    onPreviewFrame: (html) => calls.frame.push(html),
    headUpdatePort: (applied) => {
      calls.heads.push(applied);
      state.head = {
        projectId: PROJECT,
        revisionId: applied.revisionId,
        draftVersion: applied.draftVersion,
        accountRef: ACCOUNT,
      };
      return { action: "accept", reason: "palette_receipt" };
    },
    isDirty: () => state.dirty,
    storageBackend: {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, v),
      removeItem: (k) => storageMap.delete(k),
    },
  });
  return { host, root, hint, calls, server, state, storageMap };
}

test("signal off: nothing constructed, no adapter call, legacy panel untouched", async () => {
  const h = makeHarness({ signal: false });
  const r = await h.host.sync();
  assert.deepEqual(r, { mounted: false, reason: "section-editing-off" });
  assert.equal(h.host.host, null);
  assert.equal(h.calls.open + h.calls.save + h.calls.check, 0);
  assert.equal(h.root.hidden, true);
  assert.equal(h.root.children.length, 0);
  assert.match(h.hint.textContent, /read-only preview/);
});

test("signal on + legacy token HTML: mounts, preview paints frame only, apply advances head once", async () => {
  const h = makeHarness();
  const r = await h.host.sync();
  assert.equal(r.mounted, true);
  assert.equal(r.view.state, "current");
  assert.equal(h.root.hidden, false);
  assert.match(h.hint.textContent, /Preview colours freely/);
  const panelRoot = h.root.children.find((c) => c.className === "palette-host-panel");
  assert.match(panelRoot.innerHTML, /Apply colours/);

  await fireClick(h.root, { dataset: { palettePreset: "Ocean" } });
  assert.match(h.calls.frame.at(-1), /--bg:#eff5f7/);
  assert.equal(h.calls.save, 0);
  assert.equal(h.server.html, docHtml());

  await fireClick(h.root, { dataset: { paletteAction: "apply" } });
  assert.equal(h.calls.save, 1);
  assert.equal(h.calls.heads.length, 1);
  assert.equal(h.calls.heads[0].draftVersion, 2);
  assert.match(h.server.html, /--bg:#eff5f7/);
  assert.equal(h.host.host.getState().view.state, "applied");

  const opens = h.calls.open;
  const again = await h.host.sync();
  assert.equal(again.mounted, true);
  assert.equal(h.calls.open, opens, "own apply must not trigger a refresh reopen");
});

test("structured site: truthful gate in panel, zero saves", async () => {
  const h = makeHarness({ structured: true });
  const r = await h.host.sync();
  assert.equal(r.mounted, true);
  assert.equal(r.view.state, "unsupported");
  assert.match(r.view.message, /isn't available for this site yet/);
  const panelRoot = h.root.children.find((c) => c.className === "palette-host-panel");
  assert.match(panelRoot.innerHTML, /isn&#39;t available for this site yet/);
  assert.doesNotMatch(panelRoot.innerHTML, /Apply colours/);
  assert.equal(h.calls.save, 0);
});

test("dirty editor blocks palette Apply with zero saves", async () => {
  const h = makeHarness({ dirty: true });
  await h.host.sync();
  await fireClick(h.root, { dataset: { palettePreset: "Ocean" } });
  await fireClick(h.root, { dataset: { paletteAction: "apply" } });
  assert.equal(h.calls.save, 0);
  assert.equal(h.root.classList.contains("palette-host--dirty"), true);
});

test("external head move refreshes palette on sync; sign-out tears down and restores hint", async () => {
  const h = makeHarness();
  await h.host.sync();
  const opens = h.calls.open;
  // Section Apply / other writer moved the shared head.
  h.server.revisionId = "rev-external";
  h.server.draftVersion = 2;
  h.server.html = docHtml("<h1>Other writer</h1>");
  h.state.head = {
    projectId: PROJECT,
    revisionId: "rev-external",
    draftVersion: 2,
    accountRef: ACCOUNT,
  };
  const r = await h.host.sync();
  assert.equal(r.mounted, true);
  assert.ok(h.calls.open > opens, "palette re-opened against the moved head");
  assert.equal(r.view.state, "current");

  h.storageMap.set(`liveward:palette-pending:${PROJECT}`, "{}");
  h.state.head = null;
  h.state.accountRef = null;
  const out = await h.host.sync();
  assert.equal(out.mounted, false);
  assert.equal(h.root.hidden, true);
  assert.match(h.hint.textContent, /read-only preview/);
  assert.equal(h.storageMap.has(`liveward:palette-pending:${PROJECT}`), false);
});

test("bridge maps adapter results onto palette statuses, never inventing success", async () => {
  const bridge = (adapter) => createPaletteClientBridge({ adapter });
  const base = {
    open: async () => ({ action: "accept", reason: "empty", project: {} }),
    save: async () => ({ reason: "stale_head" }),
    check: async () => ({ kind: "still_unknown", unknown: true }),
  };
  assert.deepEqual(await bridge(base).reopen(PROJECT), { status: "empty" });
  assert.deepEqual(
    await bridge(base).save({
      projectId: PROJECT,
      baseRevisionId: "r",
      draftVersion: 1,
      html: "x",
    }),
    { status: "conflict" },
  );
  assert.deepEqual(await bridge(base).check(PROJECT), { status: "outcome_unconfirmed" });
  const signedOut = {
    ...base,
    open: async () => ({ action: "discard", reason: "signed_out", project: null }),
  };
  assert.deepEqual(await bridge(signedOut).reopen(PROJECT), { status: "session_ended" });
  assert.throws(() => createPaletteClientBridge({ adapter: null }), TypeError);
});

test("studio-join injects the real palette module on the section signal", () => {
  const join = readFileSync(new URL("../public/join/studio-join.mjs", import.meta.url), "utf8");
  assert.match(
    join,
    /import \{ createPaletteStudio, mountPalettePanel \} from "\.\/palette-studio\.mjs";/,
  );
  assert.match(join, /createPaletteStudioHost\(\{/);
  assert.match(join, /createPaletteClientBridge\(\{\s*adapter: sharedAdapter,/);
  assert.match(join, /advanceCanonicalHeadFromPaletteReceipt/);
  assert.match(
    join,
    /onSectionPreviewPaint: \(\) => paletteStudioHost\?\.beforeSectionPreview\(\)/,
  );
  const mount = readFileSync(new URL("../public/workspace-mount.mjs", import.meta.url), "utf8");
  assert.match(mount, /advanceCanonicalHeadFromPaletteReceipt/);
  assert.match(mount, /readCanonicalDirty/);
});

test("head closed while flag check pending: nothing opens, next valid sync mounts", async () => {
  let resolveSignal;
  const signal = new Promise((r) => {
    resolveSignal = r;
  });
  const h = makeHarness({ signal });
  const pending = h.host.sync();
  h.state.head = null; // closed within same account during flag await
  resolveSignal(true);
  const r = await pending;
  assert.deepEqual(r, { mounted: false, reason: "head-changed" });
  assert.equal(h.calls.open, 0);
  assert.equal(h.root.hidden, true);
  // Next valid sync works (signal now cached on for this account).
  h.state.head = {
    projectId: PROJECT,
    revisionId: h.server.revisionId,
    draftVersion: 1,
    accountRef: ACCOUNT,
  };
  const next = await h.host.sync();
  assert.equal(next.mounted, true);
  assert.equal(h.calls.open, 1);
});

test("project switched while flag check pending: stale project never opens", async () => {
  let resolveSignal;
  const signal = new Promise((r) => {
    resolveSignal = r;
  });
  const h = makeHarness({ signal });
  const pending = h.host.sync();
  h.state.head = { ...h.state.head, projectId: "22222222-2222-4222-8222-222222222222" };
  resolveSignal(true);
  const r = await pending;
  assert.deepEqual(r, { mounted: false, reason: "head-changed" });
  assert.equal(h.calls.open, 0);
  assert.equal(h.root.hidden, true);
});

test("head closed during mount/reopen: stale mount is torn down, not kept", async () => {
  let h;
  h = makeHarness({
    onOpen: () => {
      h.state.head = null;
    },
  });
  const r = await h.host.sync();
  assert.deepEqual(r, { mounted: false, reason: "head-changed" });
  assert.equal(h.root.hidden, true);
  assert.equal(h.host.mounted, false);
  assert.match(h.hint.textContent, /read-only preview/);
});

test("project switched during mount/reopen: stale mount is torn down, next sync mounts new head", async () => {
  let h;
  let switched = false;
  h = makeHarness({
    onOpen: () => {
      if (!switched) {
        switched = true;
        h.state.head = { ...h.state.head, revisionId: "rev-switched", draftVersion: 2 };
        h.server.revisionId = "rev-switched";
        h.server.draftVersion = 2;
      }
    },
  });
  const r = await h.host.sync();
  assert.deepEqual(r, { mounted: false, reason: "head-changed" });
  assert.equal(h.root.hidden, true);
  const next = await h.host.sync();
  assert.equal(next.mounted, true);
  assert.equal(h.root.hidden, false);
});

test("bridge reopen waits out the rolling-bind lock after first Save (Dot HOLD #347)", async () => {
  // Structured site: first open is refused save_in_flight while the
  // rolling working-draft read settles, then the truthful unsupported
  // state must surface instead of a generic load failure.
  let opens = 0;
  const structured = {
    selectionToken: (projectId) => ({ projectId }),
    open: async () => {
      opens++;
      return opens < 3
        ? { action: "blocked", reason: "save_in_flight", project: null }
        : { action: "blocked", reason: "unsupported_revision", project: null };
    },
    save: async () => ({}),
    check: async () => ({}),
  };
  const bridge = createPaletteClientBridge({
    adapter: structured,
    sleep: async () => {},
  });
  assert.deepEqual(await bridge.reopen(PROJECT), { status: "unsupported_revision" });
  assert.equal(opens, 3);

  // Eligible token page behind the same transient lock loads its values.
  let eligibleOpens = 0;
  const eligible = {
    selectionToken: (projectId) => ({ projectId }),
    open: async () => {
      eligibleOpens++;
      return eligibleOpens < 2
        ? { action: "blocked", reason: "save_in_flight", project: null }
        : {
            action: "accept",
            reason: "ok",
            project: { revisionId: "r1", draftVersion: 1, html: docHtml() },
          };
    },
    save: async () => ({}),
    check: async () => ({}),
  };
  const loaded = await createPaletteClientBridge({
    adapter: eligible,
    sleep: async () => {},
  }).reopen(PROJECT);
  assert.equal(loaded.status, "ok");
  assert.match(loaded.project.revision.html, /#f6f0e4/);

  // A lock that never settles stays bounded and fail-closed.
  let stuckOpens = 0;
  const stuck = {
    selectionToken: (projectId) => ({ projectId }),
    open: async () => {
      stuckOpens++;
      return { action: "blocked", reason: "save_in_flight", project: null };
    },
    save: async () => ({}),
    check: async () => ({}),
  };
  const refused = await createPaletteClientBridge({
    adapter: stuck,
    reopenAttempts: 2,
    sleep: async () => {},
  }).reopen(PROJECT);
  assert.deepEqual(refused, { status: "save_in_flight" });
  assert.equal(stuckOpens, 3);
});

test("held rolling read A-to-B: palette retry never reselects A (Dot second HOLD #347)", async () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const RA = "33333333-3333-4333-8333-333333333333";
  const RB = "44444444-4444-4444-8444-444444444444";
  const RB2 = "55555555-5555-4555-8555-555555555555";
  let finishRead;
  let reading = false;
  const reopened = [];
  const client = {
    reopen: async (projectId) => {
      reopened.push(projectId);
      const isA = projectId === A;
      return {
        status: "ok",
        project: {
          id: projectId,
          title: isA ? "A" : "B",
          draftVersion: 1,
          revisionId: isA ? RA : RB,
          revision: {
            id: "rev-" + (isA ? RA : RB),
            documentContractVersion: 1,
            html: docHtml(),
          },
        },
      };
    },
    readRolling: async () => {
      reading = true;
      return new Promise((resolve) => {
        finishRead = resolve;
      });
    },
    save: async () => ({
      status: "confirmed",
      revisionId: RB2,
      draftVersion: 2,
      contentHash: "a".repeat(64),
    }),
    check: async () => ({ status: "no_pending_operation" }),
  };
  const adapter = createCanonicalAdapter({
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => ({
      client,
      contextIsCurrent: () => true,
      close: async () => {},
    }),
    rollingAutosave: true,
  });
  assert.equal((await adapter.open(A, { paint: false })).reason, "ok");
  const heldRead = adapter.readRolling(A);
  while (!reading) await new Promise((r) => setTimeout(r, 1));
  // Palette reopen of A hits save_in_flight and sleeps before retrying.
  let releaseSleep;
  const bridge = createPaletteClientBridge({
    adapter,
    sleep: () =>
      new Promise((resolve) => {
        releaseSleep = resolve;
      }),
  });
  const reopening = bridge.reopen(A);
  while (!releaseSleep) await new Promise((r) => setTimeout(r, 1));
  // User moves to B while the retry sleeps; held A read then settles.
  assert.equal((await adapter.open(B, { paint: false })).reason, "ok");
  finishRead({ status: "ok", rolling: null });
  assert.deepEqual(await heldRead, { status: "session_changed" });
  releaseSleep();
  assert.deepEqual(await reopening, { status: "stale_selection" });
  // A was never reopened after the move, so B is still selected and
  // its next save is not refused wrong_editor; no write was lost.
  assert.deepEqual(reopened, [A, B]);
  const saved = await adapter.save(B, docHtml(), { baseRevisionId: RB, draftVersion: 1 });
  assert.equal(saved.kind, "saved");
});

test("bridge Apply routes through mount-owned intent, never direct adapter save", async () => {
  let directSaves = 0;
  const calls = [];
  const bridge = createPaletteClientBridge({
    adapter: {
      selectionToken: (projectId) => ({ projectId }),
      open: async () => ({ action: "blocked", reason: "unsupported_revision", project: null }),
      save: async () => {
        directSaves++;
        return { reason: "local_only" };
      },
      check: async () => ({ kind: "still_unknown", unknown: true }),
    },
    saveCandidate: async (candidate) => {
      calls.push(["save", candidate]);
      return { kind: "saved", revisionId: "rev-2", draftVersion: 2 };
    },
    checkCandidate: async (projectId) => {
      calls.push(["check", projectId]);
      return { kind: "saved", revisionId: "rev-2", draftVersion: 2 };
    },
  });
  assert.deepEqual(
    await bridge.save({
      projectId: PROJECT,
      baseRevisionId: "rev-1",
      draftVersion: 1,
      html: "<p>x</p>",
    }),
    { status: "confirmed", revisionId: "rev-2", draftVersion: 2 },
  );
  assert.deepEqual(await bridge.check(PROJECT), {
    status: "confirmed",
    revisionId: "rev-2",
    draftVersion: 2,
  });
  assert.equal(directSaves, 0);
  assert.equal(calls.length, 2);
  // Mount intent refusals map truthfully, never as success.
  const refused = createPaletteClientBridge({
    adapter: {
      selectionToken: (projectId) => ({ projectId }),
      open: async () => ({}),
      save: async () => ({}),
      check: async () => ({}),
    },
    saveCandidate: async () => ({ action: "blocked", reason: "unsaved_whole_draft_edits" }),
  });
  assert.deepEqual(
    await refused.save({ projectId: PROJECT, baseRevisionId: "r", draftVersion: 1, html: "x" }),
    { status: "conflict" },
  );
});
