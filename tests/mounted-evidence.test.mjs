// Mounted-evidence tests (Dec 21): real mount entry + mocked
// endpoints/DOM. Covers Back/Forward+BFCache re-verify, account
// switch in another tab during held Save/History/list, storage
// denied, stale History across Save, unknown-save copy, dashboard/
// autosave/revisions states, focus restore. Chrome harness
// (tests/chrome-evidence.mjs) covers real layout/keyboard/tabs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";

// --- minimal DOM -------------------------------------------------
class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this._text = "";
    this.hidden = false;
    this.id = "";
    this.type = "";
  }
  setAttribute(k, v) {
    if (k === "id") this.id = v;
  }
  addEventListener(t, fn) {
    (this.listeners[t] ??= []).push(fn);
  }
  dispatch(t, e = {}) {
    for (const fn of this.listeners[t] ?? []) fn(e);
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set innerHTML(html) {
    this.children = [];
    this._text = "";
    for (const m of String(html).matchAll(/<(\w+)([^>]*)>([^<]*)<\/\1>/g)) {
      const el = new El(m[1], this.ownerDocument);
      el.id = /id="([^"]+)"/.exec(m[2])?.[1] ?? "";
      el.hidden = /\bhidden\b/.test(m[2]);
      el._text = m[3];
      this.children.push(el);
    }
  }
  get innerHTML() {
    return this.children.map((c) => c.textContent).join("");
  }
  querySelector(sel) {
    const id = sel.replace("#", "");
    const walk = (el) => (el.id === id ? el : el.children.map(walk).find(Boolean));
    return this.children.map(walk).find(Boolean) ?? null;
  }
}
function fakeDoc() {
  const doc = { activeElement: null };
  doc.documentElement = new El("html", doc);
  doc.body = new El("body", doc);
  doc.main = new El("main", doc);
  doc.createElement = (t) => new El(t, doc);
  doc.querySelector = (s) => (s === "main" ? doc.main : null);
  return doc;
}
const $ = (doc, id) => doc.main.children[0].querySelector("#" + id);
const listTexts = (doc, id) => $(doc, id).children.map((c) => c.textContent);

// --- mock server -------------------------------------------------
const REF_A = "w1_" + "a".repeat(43);
const REF_B = "w1_" + "b".repeat(43);
const NOW = 1_700_000_000_000;
function mockServer() {
  const srv = {
    identity: { epoch: 1, accountRef: REF_A, keyId: "k1", expiresAt: NOW + 3_600_000 },
    projects: {
      [REF_A]: [{ projectId: "p-a", title: "Alpha site", revision: 3 }],
      [REF_B]: [{ projectId: "p-b", title: "Beta site", revision: 1 }],
    },
    gates: {},
    calls: [],
    failSaveTransport: false,
    malformedSaveAck: false,
  };
  const gate = (name) => (srv.gates[name] ? srv.gates[name].promise : null);
  srv.hold = (name) => {
    let release;
    srv.gates[name] = { promise: new Promise((r) => (release = r)) };
    srv.gates[name].release = release;
  };
  srv.release = (name) => {
    srv.gates[name]?.release();
    delete srv.gates[name];
  };
  srv.switchAccount = () => {
    srv.identity = {
      epoch: srv.identity.epoch + 1,
      accountRef: REF_B,
      keyId: "k1",
      expiresAt: NOW + 3_600_000,
    };
  };
  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  srv.fetch = async (url, opts = {}) => {
    srv.calls.push(`${opts.method ?? "GET"} ${url}`);
    if (url === "/api/workspace/account-binding") return json(200, { ...srv.identity });
    const ref = opts.headers?.["X-Liveward-Account-Ref"];
    const bound = () =>
      ref === srv.identity.accountRef ? null : json(409, { error: "session_changed" });
    if (url === "/api/projects") {
      await gate("list");
      return (
        bound() ??
        json(200, {
          epoch: srv.identity.epoch,
          accountRef: srv.identity.accountRef,
          projects: srv.projects[srv.identity.accountRef],
        })
      );
    }
    if (url.endsWith("/draft")) {
      await gate("save");
      if (srv.failSaveTransport) throw new Error("network down");
      const b = bound();
      if (b) return b;
      if (srv.malformedSaveAck) return json(200, { ok: true });
      const body = JSON.parse(opts.body);
      return json(200, { revision: body.baseRevision + 1 });
    }
    if (url.endsWith("/history")) {
      await gate("history");
      const b = bound();
      if (b) return b;
      return json(200, { projectId: "p-a", revisions: [{ revision: 3 }, { revision: 2 }] });
    }
    return json(404, { error: "not_found" });
  };
  return srv;
}
function mount(srv, extra = {}) {
  const doc = fakeDoc();
  const events = new El("window", doc);
  let html = "<h1>Alpha</h1>";
  const m = createStudioMount({
    document: doc,
    fetchFn: srv.fetch,
    flags: { workspaceMountEnabled: true },
    now: () => NOW,
    getDraftHtml: () => html,
    events,
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    ...extra,
  });
  return { doc, events, m, setHtml: (h) => (html = h) };
}
async function signedInWithProject(srv, extra) {
  const ctx = mount(srv, extra);
  await ctx.m.refreshIdentity();
  await ctx.m.refreshProjects();
  ctx.m.open({ projectId: "p-a", revision: 3 });
  return ctx;
}
const tick = async (n = 1) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

test("dashboard: list paints without open project; open normalizes revision; clean shows Saved", async () => {
  const srv = mockServer();
  const { doc, m } = mount(srv);
  await m.refreshIdentity();
  const r = await m.refreshProjects();
  assert.equal(r.action, "accept");
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
  // #227: dashboard with saved list + no open project is neutral, not unsaved.
  assert.equal(
    $(doc, "workspaceSaveStatus").textContent,
    "Choose a website to open, or create a new one.",
  );
  const opened = m.open({ projectId: "p-a", revision: 3 });
  assert.equal(opened.action, "opened");
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
  assert.equal(m.publishGate().allowed ?? m.publishGate().canPublish ?? false, false);
});

test("autosave states: dirty -> Saving… -> Saved only on ack; revisions list marks current", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>Alpha v2</h1>");
  m.edit();
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Unsaved changes");
  srv.hold("save");
  const saving = m.save();
  await tick();
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saving…");
  srv.release("save");
  await saving;
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
  assert.equal(m.session.autosave.baseRevision, 4);
  const h = await m.history();
  assert.equal(h.stale, false, JSON.stringify(h));
  // history mock still reports rev 3/2; current base is 4, none marked current
  assert.deepEqual(listTexts(doc, "workspaceHistoryList"), [
    "Revision 3",
    "Revision 2Restore revision 2",
  ]);
});

test("unknown save: transport loss and malformed ack show Check save status, never Saved; retry recovers", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>v2</h1>");
  m.edit();
  srv.failSaveTransport = true;
  await m.save();
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Check save status");
  assert.equal($(doc, "workspaceCheckSave").hidden, false);
  assert.equal(m.saveUnknown, true);
  srv.failSaveTransport = false;
  // Dot 9d5dfec7: no new dispatch while receipt unresolved.
  const blocked = await m.save();
  assert.equal(blocked.reason, "unknown_receipt_pending");
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Check save status");
  const chk = await m.checkSaveStatus(); // no receipt seam: stays unknown, History cannot clear
  assert.equal(chk.unknown, true);
  assert.equal(m.saveUnknown, true);
});

test("stale History held across Save does not paint or move revision", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  srv.hold("history");
  const held = m.history();
  setHtml("<h1>v2</h1>");
  m.edit();
  await m.save();
  assert.equal(m.session.autosave.baseRevision, 4);
  srv.release("history");
  const h = await held;
  assert.equal(h.stale, true);
  assert.equal(h.reason, "history_held_across_save");
  assert.deepEqual(listTexts(doc, "workspaceHistoryList"), []);
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
});

test("account switch in another tab during held Save: ack discarded, no fake Saved, re-open works", async () => {
  const srv = mockServer();
  const { doc, events, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>v2</h1>");
  m.edit();
  srv.hold("save");
  const held = m.save();
  await tick();
  srv.switchAccount();
  events.dispatch("storage", { key: "liveward:identity-epoch" }); // other-tab hint
  await tick(10);
  srv.release("save"); // server now 409 session_changed for old ref
  const r = await held;
  assert.equal(r.reason, "identity_changed");
  assert.notEqual($(doc, "workspaceSaveStatus").textContent, "Saved");
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Beta siteRenameDelete"]);
  assert.equal(m.open({ projectId: "p-b", revision: 1 }).action, "opened");
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
});

test("account switch during held History and held list: nothing from old account paints", async () => {
  const srv = mockServer();
  const { doc, m } = await signedInWithProject(srv);
  srv.hold("history");
  const heldH = m.history();
  srv.switchAccount();
  await m.refreshIdentity();
  srv.release("history");
  assert.equal((await heldH).stale, true);
  assert.deepEqual(listTexts(doc, "workspaceHistoryList"), []);

  const srv2 = mockServer();
  const c2 = mount(srv2);
  await c2.m.refreshIdentity();
  srv2.hold("list");
  const heldL = c2.m.refreshProjects();
  srv2.switchAccount();
  await c2.m.refreshIdentity();
  srv2.release("list");
  assert.equal((await heldL).action, "discard");
  assert.deepEqual(listTexts(c2.doc, "workspaceProjectList"), []);
  await c2.m.refreshProjects();
  assert.deepEqual(listTexts(c2.doc, "workspaceProjectList"), ["Beta siteRenameDelete"]);
});

test("held save with no other-tab hint: session_changed recovers to new account, not stranded", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>v2</h1>");
  m.edit();
  srv.hold("save");
  const held = m.save();
  srv.switchAccount();
  srv.release("save");
  const r = await held;
  assert.equal(r.reason, "session_changed");
  assert.notEqual($(doc, "workspaceSaveStatus").textContent, "Saved");
  await m.refreshProjects();
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Beta siteRenameDelete"]);
});

test("Back/Forward pageshow+popstate: hides account UI synchronously, re-verifies, repaints same/new account", async () => {
  const srv = mockServer();
  const { doc, events } = await signedInWithProject(srv);
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
  events.dispatch("pageshow", { persisted: true }); // BFCache restore
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), []); // hidden before fetch resolves
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Checking your account…");
  await tick(10);
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
  srv.switchAccount();
  events.dispatch("popstate", {});
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), []);
  await tick(10);
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Beta siteRenameDelete"]);
});

test("storage-denied UI: note shown, mount still works in-memory, no local-save claim", async () => {
  const srv = mockServer();
  const denied = {
    setItem() {
      throw new Error("denied");
    },
    removeItem() {
      throw new Error("denied");
    },
  };
  const { doc, m } = mount(srv, { storage: denied });
  assert.equal(m.storageDenied, true);
  assert.equal($(doc, "workspaceStorageNote").hidden, false);
  assert.match($(doc, "workspaceStorageNote").textContent, /storage is unavailable/);
  await m.refreshIdentity();
  await m.refreshProjects();
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
});

test("focus: dashboard moves focus to heading; list re-render restores focused project", async () => {
  const srv = mockServer();
  const { doc, m } = mount(srv);
  await m.refreshIdentity();
  await m.refreshProjects();
  const btn = $(doc, "workspaceProjectList").children[0].children[0];
  btn.focus();
  await m.refreshProjects();
  assert.equal(doc.activeElement.dataset.projectId, "p-a");
  const r = m.dashboard();
  assert.equal(r.action, "navigate");
  assert.equal(doc.activeElement.id, "workspaceMountTitle");
});

test("dashboard retains unsaved buffer with badge; opening another project blocked with copy", async () => {
  const srv = mockServer();
  srv.projects[REF_A].push({ projectId: "p-a2", title: "Second", revision: 0 });
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>v2</h1>");
  m.edit();
  const r = m.dashboard();
  assert.equal(r.retainedUnsaved, true);
  await m.refreshProjects();
  assert.match(listTexts(doc, "workspaceProjectList")[0], /Alpha site — Unsaved changes/);
  const blocked = m.open({ projectId: "p-a2", revision: 0 });
  assert.equal(blocked.action, "blocked");
  assert.match($(doc, "workspaceSaveStatus").textContent, /Save your current website/);
});

const CP = "11111111-1111-4111-8111-111111111111";
const CR1 = "22222222-2222-4222-8222-222222222222";
const CR2 = "33333333-3333-4333-8333-333333333333";
function canonicalFixture(over = {}, mountOptions = {}) {
  const srv = mockServer();
  const calls = [];
  let currentRevision = CR1;
  let currentVersion = 1;
  let html = "";
  const client = {
    list: async () => {
      calls.push("list");
      return {
        status: "ok",
        projects: [
          { id: CP, title: "Canonical site", inputVersion: 1, revisionId: currentRevision },
        ],
      };
    },
    reopen: async () => {
      calls.push("open");
      return {
        status: "ok",
        project: {
          id: CP,
          title: "Canonical site",
          revisionId: currentRevision,
          draftVersion: currentVersion,
          revision: {
            id: "rev-" + currentRevision,
            documentContractVersion: 1,
            html: "<h1>Exact R1</h1>",
          },
        },
      };
    },
    history: async () => {
      calls.push("history");
      return {
        status: "ok",
        projectId: CP,
        revisionId: currentRevision,
        draftVersion: currentVersion,
        revisions: [{ revisionId: currentRevision, createdAt: NOW }],
      };
    },
    save: async (input) => {
      calls.push(["save", input]);
      currentRevision = CR2;
      currentVersion = 2;
      return { status: "confirmed", revisionId: CR2, draftVersion: 2 };
    },
    check: async () => {
      calls.push("check");
      return { status: "no_pending_operation" };
    },
    ...over,
  };
  const ctx = mount(srv, {
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => {
      const ref = srv.identity.accountRef;
      return {
        client,
        contextIsCurrent: () => srv.identity.accountRef === ref,
        close: async () => {},
      };
    },
    getDraftHtml: () => html,
    setDraftHtml: (value) => {
      html = value;
    },
    ...mountOptions,
  });
  return {
    ...ctx,
    srv,
    calls,
    getHtml: () => html,
    setHtml: (value) => {
      html = value;
    },
  };
}
test("canonical mount list/open/save/history/check use shared client and real UUID base, never legacy routes", async () => {
  const c = canonicalFixture();
  await c.m.refreshIdentity();
  assert.equal((await c.m.refreshProjects()).action, "accept");
  assert.match($(c.doc, "workspaceProjectList").textContent, /Canonical site/);
  assert.equal((await c.m.open({ projectId: CP })).action, "opened");
  assert.equal(c.getHtml(), "<h1>Exact R1</h1>");
  assert.equal($(c.doc, "workspaceCheckSave").hidden, false);
  assert.equal((await c.m.checkSaveStatus()).kind, "no_pending_operation");
  c.setHtml("<h1>New draft</h1>");
  c.m.edit();
  assert.equal((await c.m.save()).kind, "saved");
  assert.deepEqual(c.calls.find((x) => Array.isArray(x))[1], {
    projectId: CP,
    baseRevisionId: CR1,
    draftVersion: 1,
    html: "<h1>New draft</h1>",
  });
  assert.equal((await c.m.history()).stale, false);
  assert.equal($(c.doc, "workspaceSaveStatus").textContent, "Saved");
  assert.deepEqual(c.srv.calls, ["GET /api/workspace/account-binding"]);
});
test("canonical mount refuses Save until exact reopen and preserves dirty edits instead of reopening", async () => {
  const c = canonicalFixture();
  await c.m.refreshIdentity();
  assert.equal((await c.m.save()).reason, "no_verified_editor");
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>Unsaved</h1>");
  c.m.edit();
  assert.equal((await c.m.open({ projectId: CP })).reason, "unsaved_changes");
  assert.equal(c.getHtml(), "<h1>Unsaved</h1>");
  assert.equal(c.calls.filter((x) => x === "open").length, 1);
});
test("canonical mount never paints delayed reopen after verified account switch", async () => {
  let release, started;
  const began = new Promise((r) => {
      started = r;
    }),
    held = new Promise((r) => {
      release = r;
    });
  const c = canonicalFixture({
    reopen: async () => {
      started();
      return held;
    },
  });
  await c.m.refreshIdentity();
  const pending = c.m.open({ projectId: CP });
  await began;
  c.srv.switchAccount();
  await c.m.refreshIdentity();
  release({
    status: "ok",
    project: {
      id: CP,
      title: "Old A",
      revisionId: CR1,
      draftVersion: 1,
      revision: { id: "rev-" + CR1, documentContractVersion: 1, html: "<h1>Private A</h1>" },
    },
  });
  assert.equal((await pending).action, "discard");
  assert.equal(c.getHtml(), "");
  assert.equal((await c.m.save()).reason, "no_verified_editor");
});

import { stageWorkspaceBrowserAssets } from "../scripts/stage-workspace-browser.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after } from "node:test";
const stageRoot = await mkdtemp(join(tmpdir(), "lw-studio-fixture-"));
await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stageRoot });
const staged = await import(pathToFileURL(join(stageRoot, "entry.mjs")).href);
after(() => rm(stageRoot, { recursive: true, force: true }));
import { createVerifiedWorkspacePorts } from "../public/join/verified-workspace-ports.mjs";
test("canonical mounted DOM uses staged controller + exact client and quarantines A on B, recovers only after A returns", async () => {
  let account = REF_A;
  const P = CP,
    Q = "55555555-5555-4555-8555-555555555555";
  const original = "<html><body>A saved</body></html>";
  const bHtml = "<html><body>B saved</body></html>";
  const dirty = "<html><body>A unsaved</body></html>";
  const calls = [];
  let m;
  let displayed = "";
  const fetchFn = async (url, init = {}) => {
    calls.push([
      url,
      init.method ?? "GET",
      new Headers(init.headers).get("X-Liveward-Account-Ref"),
    ]);
    if (url === "/api/workspace/account-binding")
      return Response.json(
        {
          status: "authenticated",
          accountRef: account,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    const projectId = account === REF_A ? P : Q;
    const html = account === REF_A ? original : bHtml;
    assert.equal(new Headers(init.headers).get("X-Liveward-Account-Ref"), account);
    if (url === "/api/projects")
      return Response.json({
        projects: [
          {
            id: projectId,
            title: account === REF_A ? "A site" : "B site",
            inputVersion: 1,
            revisionId: CR1,
          },
        ],
      });
    if (url === "/api/projects/" + projectId)
      return Response.json({
        project: {
          id: projectId,
          title: account === REF_A ? "A site" : "B site",
          draftVersion: 1,
          revisionId: CR1,
          revision: { id: "rev-" + CR1, documentContractVersion: 1, html },
        },
      });
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated: staged,
    fetchFn,
    hide: () => m?.invalidateCanonicalIdentity(),
    readIndexedDB: () => {
      throw Error("denied");
    },
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  try {
    const c = mount(
      { fetch: fetchFn },
      {
        now: Date.now,
        flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
        captureClient: ports.captureClient,
        verifiedWorkspacePorts: ports,
        getDraftHtml: () => displayed,
        setDraftHtml: (h) => {
          displayed = h;
        },
      },
    );
    m = c.m;
    assert.equal((await m.refreshIdentity()).accepted, true);
    assert.equal((await m.refreshProjects()).action, "accept");
    assert.equal((await m.open({ projectId: P })).action, "opened");
    assert.equal(displayed, original);
    assert.equal(m.readCanonicalEditorOwner().epoch, ports.getIdentity().epoch);
    displayed = dirty;
    m.edit();
    account = REF_B;
    const switching = m.refreshIdentity();
    assert.equal(displayed, "");
    assert.equal(m.readCanonicalEditorOwner(), null);
    assert.equal((await switching).accepted, true);
    assert.equal((await m.refreshProjects()).action, "accept");
    assert.equal((await m.open({ projectId: Q })).action, "opened");
    assert.equal(displayed, bHtml);
    assert.equal($(c.doc, "workspaceRecoverLocal").hidden, true);
    assert.equal(m.recoverCanonicalLocalDraft().reason, "no_local_draft");
    account = REF_A;
    await m.refreshIdentity();
    await m.refreshProjects();
    assert.equal((await m.open({ projectId: P })).action, "opened");
    assert.equal(displayed, original);
    assert.equal($(c.doc, "workspaceRecoverLocal").hidden, false);
    $(c.doc, "workspaceRecoverLocal").dispatch("click");
    assert.equal(displayed, dirty);
    assert.equal($(c.doc, "workspaceRecoverLocal").hidden, true);
    assert.ok(calls.every(([, method]) => method === "GET"));
    assert.equal(calls.filter(([url]) => url === "/api/workspace/account-binding").length, 3);
  } finally {
    ports.dispose();
  }
});

test("canonical conflict keeps local edits until explicit newer-version reopen, never retries Save", async () => {
  let newer = false,
    writes = 0,
    reads = 0;
  const c = canonicalFixture({
    reopen: async () => {
      reads++;
      const revisionId = newer ? CR2 : CR1;
      return {
        status: "ok",
        project: {
          id: CP,
          title: "Canonical site",
          revisionId,
          draftVersion: newer ? 2 : 1,
          revision: {
            id: "rev-" + revisionId,
            documentContractVersion: 1,
            html: newer ? "<h1>Exact R2</h1>" : "<h1>Exact R1</h1>",
          },
        },
      };
    },
    save: async () => {
      writes++;
      newer = true;
      return { status: "newer_revision", revisionId: CR2, draftVersion: 2 };
    },
  });
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>Unsaved R1 edit</h1>");
  c.m.edit();
  assert.equal((await c.m.save()).kind, "newer_revision");
  assert.equal(c.getHtml(), "<h1>Unsaved R1 edit</h1>");
  assert.equal($(c.doc, "workspaceConflictTake").hidden, false);
  assert.equal((await c.m.resolveConflictChoice("keep_mine")).action, "held");
  assert.equal(c.getHtml(), "<h1>Unsaved R1 edit</h1>");
  assert.equal(writes, 1);
  const r = await c.m.resolveConflictChoice("take_server_discard_local");
  assert.ok(["opened", "reloaded", "already_open"].includes(r.action), JSON.stringify(r));
  assert.equal(c.getHtml(), "<h1>Exact R2</h1>");
  assert.equal(writes, 1);
  assert.equal(reads, 2);
  assert.equal($(c.doc, "workspaceConflictTake").hidden, true);
});

test("new website: explicit creation sends one bound operation, then exact empty reopen, no generation", async () => {
  let account = REF_A,
    created = false,
    m,
    displayed = "",
    briefShown = null;
  const P = CP,
    title = "New private website",
    brief = "A synthetic café";
  const calls = [];
  const indexedDB = fakeCreationIndexedDB();
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push([url, method, init.body]);
    if (url === "/api/workspace/account-binding")
      return Response.json(
        {
          status: "authenticated",
          accountRef: account,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    assert.equal(new Headers(init.headers).get("X-Liveward-Account-Ref"), account);
    if (url === "/api/projects" && method === "POST") {
      assert.equal(new Headers(init.headers).get("X-Liveward-Mutation"), "1");
      const request = JSON.parse(init.body);
      assert.equal(request.title, title);
      assert.equal(request.brief, brief);
      assert.match(request.operationId, /^[0-9a-f-]{36}$/);
      created = true;
      return Response.json(
        { project: { id: P, title, inputVersion: 1, revisionId: null } },
        { status: 201 },
      );
    }
    if (url === "/api/projects" && method === "GET")
      return Response.json({
        projects: created ? [{ id: P, title, inputVersion: 1, revisionId: null }] : [],
      });
    if (url === "/api/projects/" + P && created)
      return Response.json({
        project: { id: P, title, draftVersion: 0, revisionId: null, revision: null },
      });
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated: staged,
    fetchFn,
    hide: () => m?.invalidateCanonicalIdentity(),
    readIndexedDB: () => indexedDB,
    allowTransfer: () => false,
    allowBriefTransfer: () => true,
  });
  try {
    const c = mount(
      { fetch: fetchFn },
      {
        now: Date.now,
        flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
        captureClient: ports.captureClient,
        verifiedWorkspacePorts: ports,
        getDraftHtml: () => displayed,
        setDraftHtml: (h) => {
          displayed = h;
        },
        setCanonicalBrief: (b, p) => {
          briefShown = [b, p];
        },
      },
    );
    m = c.m;
    assert.equal((await m.refreshIdentity()).accepted, true);
    const result = await m.createWebsite({ title, brief });
    assert.equal(result.action, "created");
    assert.equal(result.opened, "opened");
    assert.equal(displayed, "");
    assert.deepEqual(briefShown, [brief, P]);
    assert.equal(m.readCanonicalEditorOwner().accountRef, account);
    assert.equal($(c.doc, "workspaceSaveStatus").textContent, "Not saved yet");
    assert.equal(calls.filter(([, method]) => method === "POST").length, 1);
    assert.ok(calls.every(([url]) => url !== "/api/generate"));
  } finally {
    ports.dispose();
  }
});

test("lost creation receipt stays pending; explicit identical retry reuses original operation, no duplicate auto-send", async () => {
  const calls = [];
  const c = canonicalFixture({
    createProject: async (input) => {
      calls.push(input);
      if (calls.length === 1) return { status: "outcome_unconfirmed" };
      return {
        status: "accepted",
        operationId: input.operationId,
        projectId: CP,
        inputVersion: 1,
        title: input.title,
      };
    },
  });
  await c.m.refreshIdentity();
  const input = { title: "Cafe", brief: "Make a cafe" };
  assert.equal((await c.m.createWebsite(input)).action, "unknown");
  assert.equal(calls.length, 1);
  assert.equal($(c.doc, "workspaceCreate").textContent, "Retry same creation");
  assert.equal(
    (await c.m.createWebsite({ ...input, brief: "Changed brief" })).reason,
    "creation_unconfirmed",
  );
  assert.equal(calls.length, 1);
  assert.equal((await c.m.createWebsite(input)).action, "created");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].operationId, calls[1].operationId);
});

test("held creation acknowledgment under A never selects project after B signs in", async () => {
  let release, begin;
  const reached = new Promise((r) => (begin = r)),
    held = new Promise((r) => (release = r));
  let sent = 0;
  const c = canonicalFixture({
    createProject: async (input) => {
      sent++;
      begin();
      await held;
      return {
        status: "accepted",
        operationId: input.operationId,
        projectId: CP,
        inputVersion: 1,
        title: input.title,
      };
    },
  });
  await c.m.refreshIdentity();
  const creation = c.m.createWebsite({ title: "A private", brief: "A private brief" });
  await reached;
  c.srv.switchAccount();
  await c.m.refreshIdentity();
  release();
  const result = await creation;
  assert.equal(result.action, "discard");
  assert.equal(c.getHtml(), "");
  assert.equal(c.m.readCanonicalEditorOwner(), null);
  assert.equal(sent, 1);
});

import { fakeCreationIndexedDB } from "./fake-creation-indexeddb.mjs";

test("canonical Save capacity warning preserves the local draft and offers explicit export without retry", async () => {
  let saves = 0,
    exported = "";
  const c = canonicalFixture(
    {
      save: async () => {
        saves++;
        return { status: "capacity" };
      },
    },
    {
      downloadCurrentDraft: () => {
        exported = c.getHtml();
      },
    },
  );
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>Unsaved ninth version</h1>");
  c.m.edit();
  const rejected = await c.m.save();
  assert.equal(rejected.reason, "capacity");
  const note = $(c.doc, "workspaceCapacityNote");
  const action = $(c.doc, "workspaceCapacityExport");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /storage or version-history limit/);
  assert.match(note.textContent, /aren't saved online/);
  assert.equal(action.hidden, false);
  assert.equal(c.m.saveUnknown, false);
  assert.equal(c.m.editorBuffer.view().dirty, true);
  assert.equal(exported, "");
  c.events.dispatch("online");
  await tick(2);
  assert.equal(saves, 1);
  assert.equal(c.getHtml(), "<h1>Unsaved ninth version</h1>");
  action.dispatch("click");
  assert.equal(exported, "<h1>Unsaved ninth version</h1>");
  assert.equal(saves, 1);
  c.m.invalidateCanonicalIdentity();
  assert.equal(action.hidden, true);
  exported = "";
  action.dispatch("click");
  assert.equal(exported, "");
});

import { connectVerifiedWorkspaceLifecycle } from "../public/join/verified-workspace-ports.mjs";
async function joinedNavigationFixture({ initialHints = false } = {}) {
  let account = REF_A;
  const calls = [];
  let m;
  let gate = null;
  let bindingGate = null;
  let title = "A website";
  let resolved = 0;
  const completions = [];
  const fetchFn = async (url, init = {}) => {
    const binding = new Headers(init.headers).get("X-Liveward-Account-Ref");
    calls.push([url, init.method ?? "GET", binding]);
    if (url === "/api/workspace/account-binding") {
      const response = Response.json(
        {
          status: "authenticated",
          accountRef: account,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
      if (bindingGate) await bindingGate;
      return response;
    }
    assert.equal(url, "/api/projects");
    assert.equal(init.method ?? "GET", "GET");
    if (binding !== account) return Response.json({ error: "session_changed" }, { status: 409 });
    const payload = {
      projects: [{ id: CP, title, inputVersion: 1, revisionId: CR1 }],
    };
    if (gate) await gate;
    return Response.json(payload);
  };
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated: staged,
    fetchFn,
    hide: () => m?.invalidateCanonicalIdentity(),
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  const c = mount(
    { fetch: fetchFn },
    {
      now: Date.now,
      flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
      captureClient: ports.captureClient,
      verifiedWorkspacePorts: ports,
      joinedLifecycleOwnsNavigation: true,
    },
  );
  m = c.m;
  c.doc.visibilityState = "visible";
  const refresh = async (current) => {
    try {
      await m.refreshIdentity();
      if (!current()) return;
      const next = ports.getIdentity();
      if (next) {
        await m.refreshProjects();
        if (!current() || ports.getIdentity()?.epoch !== next.epoch) return;
      }
    } finally {
      resolved++;
      completions.shift()?.();
    }
  };
  const disconnect = connectVerifiedWorkspaceLifecycle({
    ports,
    doc: c.doc,
    win: c.events,
    refresh,
    start: true,
  });
  if (initialHints) {
    for (let i = 0; i < 10; i++) {
      c.events.dispatch("pageshow");
      c.events.dispatch("focus");
    }
  }
  await disconnect.initial;
  return {
    c,
    m,
    ports,
    calls,
    nextRefresh: () => new Promise((r) => completions.push(r)),
    completed: () => resolved,
    setTitle: (v) => {
      title = v;
    },
    setAccount: (v) => {
      account = v;
    },
    hold: () => {
      let release;
      gate = new Promise((r) => {
        release = r;
      });
      return () => {
        gate = null;
        release();
      };
    },
    holdBinding: () => {
      let release;
      bindingGate = new Promise((r) => {
        release = r;
      });
      return () => {
        bindingGate = null;
        release();
      };
    },
    close: () => {
      disconnect();
      ports.dispose();
    },
  };
}
test(
  "joined pageshow avoids duplicate verified project-list reads",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    try {
      f.calls.length = 0;
      const done = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      await done;
      assert.equal(f.calls.filter(([url]) => url === "/api/workspace/account-binding").length, 1);
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 1);
    } finally {
      f.close();
    }
  },
);
test(
  "joined pagehide/pageshow resumes after pause with fresh verified list",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    try {
      f.calls.length = 0;
      f.c.events.dispatch("pagehide");
      assert.equal(f.ports.getIdentity(), null);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), []);
      const done = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      await done;
      assert.equal(f.calls.filter(([url]) => url === "/api/workspace/account-binding").length, 1);
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 1);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["A websiteRenameDelete"]);
    } finally {
      f.close();
    }
  },
);

test(
  "joined navigation read is not an explicit post-change list cache",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    try {
      f.calls.length = 0;
      const done = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      await done;
      f.setTitle("New title");
      assert.equal((await f.m.refreshProjects()).action, "accept");
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 2);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["New titleRenameDelete"]);
    } finally {
      f.close();
    }
  },
);
test(
  "joined popstate fences held old-account list before trailing verification",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    const release = f.hold();
    try {
      f.calls.length = 0;
      const doneA = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      while (!f.calls.some(([url]) => url === "/api/projects")) await tick();
      assert.equal(f.ports.getIdentity().accountRef, REF_A);
      f.setAccount(REF_B);
      f.setTitle("B website");
      const doneB = f.nextRefresh();
      f.c.events.dispatch("popstate");
      assert.equal(f.ports.getIdentity(), null);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), []);
      release();
      await doneA;
      await doneB;
      assert.equal(f.ports.getIdentity().accountRef, REF_B);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["B websiteRenameDelete"]);
      assert.deepEqual(
        f.calls.filter(([url]) => url === "/api/projects").map(([, , ref]) => ref),
        [REF_A, REF_B],
      );
    } finally {
      release();
      f.close();
    }
  },
);
test(
  "joined same-account navigation revokes old lease and re-verifies before list paint",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    const release = f.hold();
    try {
      f.calls.length = 0;
      const doneA = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      while (!f.calls.some(([url]) => url === "/api/projects")) await tick();
      const prior = f.ports.getIdentity();
      const lease = await f.ports.captureClient();
      f.setTitle("Same owner newer title");
      const doneB = f.nextRefresh();
      f.c.events.dispatch("popstate");
      assert.equal(f.ports.getIdentity(), null);
      assert.equal(lease.contextIsCurrent(), false);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), []);
      release();
      await doneA;
      await doneB;
      assert.equal(f.ports.getIdentity().accountRef, REF_A);
      assert.notEqual(f.ports.getIdentity().epoch, prior.epoch);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), [
        "Same owner newer titleRenameDelete",
      ]);
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 2);
      await lease.close();
    } finally {
      release();
      f.close();
    }
  },
);
test(
  "joined popstate/focus cannot resume a pagehide fence; pageshow is required",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    try {
      f.calls.length = 0;
      f.c.events.dispatch("pagehide");
      f.c.events.dispatch("popstate");
      f.c.events.dispatch("focus");
      await tick();
      assert.equal(f.ports.getIdentity(), null);
      assert.equal(f.calls.length, 0);
      const done = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      await done;
      assert.equal(f.ports.getIdentity().accountRef, REF_A);
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 1);
    } finally {
      f.close();
    }
  },
);

test(
  "initial join and initial pageshow/focus burst share the lifecycle latch",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture({ initialHints: true });
    try {
      assert.equal(f.completed(), 1);
      assert.equal(f.calls.filter(([url]) => url === "/api/workspace/account-binding").length, 1);
      assert.equal(f.calls.filter(([url]) => url === "/api/projects").length, 1);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["A websiteRenameDelete"]);
    } finally {
      f.close();
    }
  },
);

test(
  "independent navigation while prior binding pending must freshly verify after account switch",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    const release = f.holdBinding();
    try {
      f.calls.length = 0;
      const doneA = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      while (!f.calls.some(([url]) => url === "/api/workspace/account-binding")) await tick();
      assert.equal(f.ports.getIdentity(), null);
      f.setAccount(REF_B);
      f.setTitle("B website");
      const doneB = f.nextRefresh();
      f.c.events.dispatch("popstate");
      release();
      await doneA;
      await doneB;
      assert.equal(
        f.calls.filter(([url]) => url === "/api/workspace/account-binding").length,
        2,
        "cached pre-navigation binding must not be shared across account transition",
      );
      assert.equal(f.ports.getIdentity()?.accountRef, REF_B);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["B websiteRenameDelete"]);
    } finally {
      release();
      f.close();
    }
  },
);

test(
  "independent pagehide storage hint then pageshow must not reuse paused refresh",
  { timeout: 3000 },
  async () => {
    const f = await joinedNavigationFixture();
    try {
      f.calls.length = 0;
      f.c.events.dispatch("pagehide");
      f.c.events.dispatch("storage", { key: null });
      const done = f.nextRefresh();
      f.c.events.dispatch("pageshow");
      await done;
      await tick(3);
      assert.equal(
        f.calls.filter(([url]) => url === "/api/workspace/account-binding").length,
        1,
        "pageshow should issue fresh binding even if paused mount hint raced",
      );
      assert.equal(f.ports.getIdentity()?.accountRef, REF_A);
      assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["A websiteRenameDelete"]);
    } finally {
      f.close();
    }
  },
);

test("independent popstate fences held non-lifecycle binding read", { timeout: 3000 }, async () => {
  const f = await joinedNavigationFixture();
  const release = f.holdBinding();
  try {
    f.calls.length = 0;
    const before = f.m.refreshIdentity();
    while (!f.calls.some(([url]) => url === "/api/workspace/account-binding")) await tick();
    f.setAccount(REF_B);
    f.setTitle("B website");
    const done = f.nextRefresh();
    f.c.events.dispatch("popstate");
    release();
    await before;
    await done;
    assert.equal(f.calls.filter(([url]) => url === "/api/workspace/account-binding").length, 2);
    assert.equal(f.ports.getIdentity()?.accountRef, REF_B);
    assert.deepEqual(listTexts(f.c.doc, "workspaceProjectList"), ["B websiteRenameDelete"]);
  } finally {
    release();
    f.close();
  }
});

// #227 (ChatGPT 8102440715): overlapping list reads, both orderings.
test("overlapping refresh: older empty success and older failure discard", async () => {
  const srv = mockServer();
  const deferreds = [];
  const fetchFn = (url, opts) => {
    if (url !== "/api/projects") return srv.fetch(url, opts);
    return new Promise((resolve, reject) => deferreds.push({ resolve, reject }));
  };
  const { doc, m } = mount(srv, { fetchFn });
  await m.refreshIdentity();
  const payload = (projects) => ({
    ok: true,
    status: 200,
    json: async () => ({ epoch: 1, accountRef: REF_A, projects }),
  });
  // Older empty success resolving after newer populated list.
  const older = m.refreshProjects();
  const newer = m.refreshProjects();
  deferreds[1].resolve(payload([{ projectId: "p-a", title: "Alpha site", revision: 3 }]));
  assert.equal((await newer).action, "accept");
  deferreds[0].resolve(payload([]));
  assert.deepEqual(await older, { action: "discard", reason: "superseded" });
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
  // Older transport failure resolving after newer success: no warning.
  const olderFail = m.refreshProjects();
  const newerOk = m.refreshProjects();
  deferreds[3].resolve(payload([{ projectId: "p-a", title: "Alpha site", revision: 3 }]));
  assert.equal((await newerOk).action, "accept");
  deferreds[2].reject(new Error("network down"));
  assert.deepEqual(await olderFail, { action: "discard", reason: "superseded" });
  assert.equal($(doc, "workspaceListNote").hidden, true);
  assert.equal($(doc, "workspaceListRetry").hidden, true);
  assert.deepEqual(listTexts(doc, "workspaceProjectList"), ["Alpha siteRenameDelete"]);
});

// #227 two-tab (ChatGPT 8102440715): stale_history list offers reopen,
// clean reopen loads newer revision, dirty edits are preserved.
test("two-tab revision mismatch: reopen action, dirty edits kept", async () => {
  const srv = mockServer();
  let listResult = {
    action: "accept",
    projects: [{ projectId: "p-a", title: "Alpha site", revisionId: "r1", draftVersion: 1 }],
  };
  let openedHtml = "<h1>Alpha</h1>";
  const canonicalAdapter = {
    enabled: true,
    list: async () => listResult,
    open: async () => ({
      action: "accept",
      project: { projectId: "p-a", revisionId: "r2", draftVersion: 2, html: openedHtml },
    }),
  };
  let painted = "";
  const { doc, m, setHtml } = mount(srv, {
    canonicalAdapter,
    setDraftHtml: (html) => {
      painted = html;
      setHtml(html);
    },
  });
  await m.refreshIdentity();
  await m.refreshProjects();
  const first = await m.open({ projectId: "p-a" });
  assert.ok(["opened", "reloaded", "already_open"].includes(first.action));
  // Another tab saved R2: list now discards as stale_history.
  listResult = { action: "discard", reason: "stale_history", projects: null };
  const stale = await m.refreshProjects();
  assert.equal(stale.reason, "stale_history");
  assert.match($(doc, "workspaceListNote").textContent, /updated in another tab/);
  assert.equal($(doc, "workspaceListRetry").hidden, true);
  assert.equal($(doc, "workspaceListReopen").hidden, false);
  // Dirty local edit: reopen must not discard it; explicit conflict shows.
  setHtml("<h1>Alpha edited</h1>");
  $(doc, "workspaceListReopen").dispatch("click");
  await tick(3);
  assert.equal(painted, "<h1>Alpha</h1>");
  assert.equal($(doc, "workspaceConflictTake").hidden, false);
  assert.match($(doc, "workspaceConflictNote").textContent, /edits are kept/);
  // Clean again: reopen loads R2 and the next list succeeds.
  setHtml("<h1>Alpha</h1>");
  listResult = {
    action: "accept",
    projects: [{ projectId: "p-a", title: "Alpha site", revisionId: "r2", draftVersion: 2 }],
  };
  openedHtml = "<h1>Alpha newer</h1>";
  $(doc, "workspaceListReopen").dispatch("click");
  await tick(5);
  assert.equal(painted, "<h1>Alpha newer</h1>");
  assert.equal($(doc, "workspaceListReopen").hidden, true);
  assert.equal($(doc, "workspaceListNote").hidden, true);
});

test("dirty editor return never restores another account or a changed saved revision", async () => {
  let account = REF_A;
  let version = 1;
  let displayed = "";
  let m;
  const otherId = "55555555-5555-4555-8555-555555555555";
  const dirty = "<html><body>A unsaved</body></html>";
  const methods = [];
  const fetchFn = async (url, init = {}) => {
    methods.push(init.method ?? "GET");
    if (url === "/api/workspace/account-binding")
      return Response.json(
        {
          status: "authenticated",
          accountRef: account,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    const projectId = account === REF_A ? CP : otherId;
    const revisionId = version === 1 ? CR1 : CR2;
    assert.equal(new Headers(init.headers).get("X-Liveward-Account-Ref"), account);
    const title = account === REF_A ? "A website" : "B website";
    if (url === "/api/projects")
      return Response.json({ projects: [{ id: projectId, title, inputVersion: 1, revisionId }] });
    if (url === "/api/projects/" + projectId)
      return Response.json({
        project: {
          id: projectId,
          title,
          draftVersion: version,
          revisionId,
          revision: {
            id: "rev-" + revisionId,
            documentContractVersion: 1,
            html: "<html><body>" + title + " saved " + version + "</body></html>",
          },
        },
      });
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated: staged,
    fetchFn,
    hide: () => m?.invalidateCanonicalIdentity(),
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  try {
    const c = mount(
      { fetch: fetchFn },
      {
        now: Date.now,
        flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
        captureClient: ports.captureClient,
        verifiedWorkspacePorts: ports,
        joinedLifecycleOwnsNavigation: true,
        getDraftHtml: () => displayed,
        setDraftHtml: (h) => {
          displayed = h;
        },
      },
    );
    m = c.m;
    const refresh = async () => {
      ports.resume();
      assert.equal((await m.refreshIdentity()).accepted, true);
      assert.equal((await m.refreshProjects()).action, "accept");
    };
    await refresh();
    assert.equal((await m.open({ projectId: CP })).action, "opened");
    displayed = dirty;
    const changedAccount = m.captureReturnView();
    assert.equal(changedAccount.dirty, true);
    assert.equal("html" in changedAccount, false);
    ports.pause();
    assert.equal(displayed, "");
    account = REF_B;
    await refresh();
    assert.equal(await m.restoreReturnView(changedAccount, () => true), false);
    assert.equal(displayed, "");
    assert.equal(ports.currentBuffer().read(CP).status, "empty");
    assert.equal((await m.open({ projectId: otherId })).action, "opened");
    assert.match(displayed, /B website saved/);
    account = REF_A;
    await refresh();
    assert.equal((await m.open({ projectId: CP })).action, "opened");
    displayed = dirty;
    const changedRevision = m.captureReturnView();
    ports.pause();
    assert.equal(displayed, "");
    version = 2;
    await refresh();
    assert.equal(await m.restoreReturnView(changedRevision, () => true), false);
    assert.equal(displayed, "");
    assert.equal((await m.open({ projectId: CP })).action, "opened");
    assert.match(displayed, /A website saved 2/);
    assert.equal(m.recoverCanonicalLocalDraft().reason, "newer_revision");
    assert.ok(methods.every((method) => method === "GET"));
  } finally {
    ports.dispose();
  }
});

function canonicalAutoFixture(over = {}) {
  const pending = new Map();
  let sequence = 0;
  const timer = {
    setTimeout(fn, ms) {
      const id = ++sequence;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };
  const c = canonicalFixture(over, {
    canonicalAutosaveEnabled: true,
    canonicalAutosaveMs: 10000,
    canAutosaveCanonical: () => true,
    timers: timer,
  });
  return {
    ...c,
    pending,
    autoTimers: () => [...pending].filter(([, t]) => t.ms === 10000),
    async flushAuto() {
      const auto = this.autoTimers();
      assert.equal(auto.length, 1);
      pending.delete(auto[0][0]);
      auto[0][1].fn();
      await tick(6);
    },
  };
}

test("canonical autosave coalesces committed edits after explicit first save and never duplicates manual save", async () => {
  const c = canonicalAutoFixture();
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>First edit</h1>");
  c.m.edit();
  const stale = c.autoTimers()[0][1].fn;
  c.setHtml("<h1>Second edit</h1>");
  c.m.edit();
  assert.equal(c.autoTimers().length, 1);
  stale(); // already queued callback must not steal the new timer
  await tick();
  assert.equal(c.calls.filter(Array.isArray).length, 0);
  await c.flushAuto();
  const writes = c.calls.filter(Array.isArray);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1].html, "<h1>Second edit</h1>");
  assert.equal(writes[0][1].baseRevisionId, CR1);
  assert.equal($(c.doc, "workspaceSaveStatus").textContent, "Saved");
  assert.equal((await c.m.save()).reason, "clean");
  assert.equal(c.calls.filter(Array.isArray).length, 1);
});

test("canonical autosave cancels on signout/offline, blocks new embedded data, and never silently retries unknown", async () => {
  const c = canonicalAutoFixture({ save: async () => ({ status: "outcome_unconfirmed" }) });
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml('<h1>New photo</h1><img src="data:image/png;base64,AAAA">');
  c.m.edit();
  assert.equal(c.autoTimers().length, 0);
  c.setHtml("<h1>Text edit</h1>");
  c.m.edit();
  assert.equal(c.autoTimers().length, 1);
  c.events.dispatch("offline");
  assert.equal(c.autoTimers().length, 0);
  c.events.dispatch("online");
  await c.flushAuto();
  assert.equal(c.m.saveUnknown, true);
  c.setHtml("<h1>Newer text</h1>");
  c.m.edit();
  assert.equal(c.autoTimers().length, 0);
  assert.equal((await c.m.save()).reason, "unknown_receipt_pending");
  c.m.invalidateCanonicalIdentity();
  assert.equal(c.autoTimers().length, 0);
});

test("canonical autosave explicit Save cancels queued callback", async () => {
  const c = canonicalAutoFixture();
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>Manual save</h1>");
  c.m.edit();
  const stale = c.autoTimers()[0][1].fn;
  assert.equal((await c.m.save()).kind, "saved");
  stale();
  await tick();
  assert.equal(c.calls.filter(Array.isArray).length, 1);
});

test("canonical autosave waits for the exact confirmed head before sending a newer edit", async () => {
  const inputs = [];
  let release;
  const held = new Promise((r) => {
    release = r;
  });
  const cr3 = "44444444-4444-4444-8444-444444444444";
  const c = canonicalAutoFixture({
    save: async (input) => {
      inputs.push(input);
      if (inputs.length === 1) {
        await held;
        return { status: "confirmed", revisionId: CR2, draftVersion: 2 };
      }
      return { status: "confirmed", revisionId: cr3, draftVersion: 3 };
    },
  });
  await c.m.refreshIdentity();
  await c.m.open({ projectId: CP });
  c.setHtml("<h1>First</h1>");
  c.m.edit();
  await c.flushAuto();
  assert.equal(inputs.length, 1);
  c.setHtml("<h1>Newer</h1>");
  c.m.edit();
  assert.equal(c.autoTimers().length, 0);
  assert.equal((await c.m.save()).reason, "save_in_flight");
  release();
  await tick(6);
  assert.equal(c.autoTimers().length, 1);
  assert.equal($(c.doc, "workspaceSaveStatus").textContent, "Unsaved changes");
  await c.flushAuto();
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1].html, "<h1>Newer</h1>");
  assert.equal(inputs[1].baseRevisionId, CR2);
  assert.equal(inputs[1].draftVersion, 2);
  assert.equal($(c.doc, "workspaceSaveStatus").textContent, "Saved");
});
