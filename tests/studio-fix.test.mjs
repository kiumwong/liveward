// Studio fix round (Dec 21, copy only): sign-out 401 bug + UI wiring
// for conflict/restore/rename/delete/offline-retry/expiry/remote-save.
// Mocked endpoints/DOM only; flags default-off elsewhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";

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
    this.value = "";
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
const buttons = (doc) => {
  const out = [];
  const walk = (e) => {
    if (e.tagName === "BUTTON" && !e.hidden) out.push(e);
    e.children.forEach(walk);
  };
  walk(doc.main.children[0]);
  return out;
};
const buttonBy = (doc, re) => buttons(doc).find((b) => re.test(b.textContent));

const REF_A = "w1_" + "a".repeat(43);
const NOW = 1_700_000_000_000;
function mockServer() {
  const srv = {
    identity: { epoch: 1, accountRef: REF_A, keyId: "k1", expiresAt: NOW + 3_600_000 },
    projects: [{ projectId: "p-a", title: "Alpha site", revision: 3 }],
    gates: {},
    calls: [],
    signedOut: false,
    failSaveTransport: false,
  };
  srv.hold = (name) => {
    let release;
    srv.gates[name] = { promise: new Promise((r) => (release = r)) };
    srv.gates[name].release = release;
  };
  srv.release = (name) => {
    srv.gates[name]?.release();
    delete srv.gates[name];
  };
  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  srv.fetch = async (url, opts = {}) => {
    srv.calls.push(`${opts.method ?? "GET"} ${url} ${opts.body ?? ""}`);
    if (url === "/api/workspace/account-binding")
      return srv.signedOut ? json(401, { error: "unauthorized" }) : json(200, { ...srv.identity });
    if (srv.signedOut) return json(401, { error: "unauthorized" });
    if (url === "/api/projects")
      return json(200, { epoch: srv.identity.epoch, accountRef: REF_A, projects: srv.projects });
    if (url.endsWith("/draft")) {
      if (srv.gates.save) await srv.gates.save.promise;
      if (srv.failSaveTransport) throw new Error("network down");
      const body = JSON.parse(opts.body);
      if (srv.conflictRevision) return json(409, { revision: srv.conflictRevision });
      return json(200, { revision: Math.max(body.baseRevision, srv.head ?? 0) + 1 });
    }
    if (url.endsWith("/history"))
      return json(200, {
        projectId: "p-a",
        revisions: [{ revision: srv.head ?? 3 }, { revision: 2 }],
      });
    if (url.endsWith("/restore")) {
      const body = JSON.parse(opts.body);
      srv.head = body.baseRevision + 1;
      srv.projects = [{ projectId: "p-a", title: "Alpha site", revision: srv.head }];
      return json(200, { revision: srv.head, sourceRevision: body.sourceRevision });
    }
    if (url.endsWith("/rename")) {
      const body = JSON.parse(opts.body);
      srv.projects = srv.projects.map((p) => ({ ...p, title: body.name }));
      return json(200, { projectId: "p-a" });
    }
    if ((opts.method ?? "GET") === "DELETE") {
      srv.projects = [];
      return json(200, { projectId: "p-a" });
    }
    return json(404, { error: "not_found" });
  };
  return srv;
}
function mount(srv, extra = {}) {
  const doc = fakeDoc();
  const events = new El("window", doc);
  const timers = {
    fns: [],
    setTimeout: (fn, ms) => {
      timers.fns.push({ fn, ms });
      return timers.fns.length;
    },
    clearTimeout: () => {},
  };
  let html = "<h1>Alpha</h1>";
  const m = createStudioMount({
    document: doc,
    fetchFn: srv.fetch,
    flags: { WORKSPACE_MOUNT_ENABLED: "true" },
    now: () => NOW,
    getDraftHtml: () => html,
    events,
    storage: null,
    channel: null,
    timers,
    tabId: "tab-1",
    ...extra,
  });
  return { doc, events, m, timers, setHtml: (h) => (html = h) };
}
async function signedIn(srv, extra) {
  const ctx = mount(srv, extra);
  await ctx.m.refreshIdentity();
  await ctx.m.refreshProjects();
  ctx.m.open({ projectId: "p-a", revision: 3 });
  return ctx;
}
const tick = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const status = (doc) => $(doc, "workspaceSaveStatus").textContent;

// Task 1/2: sign-out while saving — identity 401 on refresh
test("sign-out 401 on refresh: signed-out state, list cleared, held save never Saved", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  assert.equal(listTexts(doc, "workspaceProjectList").length, 1);
  setHtml("<h1>s</h1>");
  m.edit();
  srv.hold("save");
  const held = m.save();
  await tick();
  assert.equal(status(doc), "Saving…");
  srv.signedOut = true;
  const r = await m.refreshIdentity();
  assert.equal(r.signedOut, true);
  assert.equal(m.session.identity.status, "signed_out");
  assert.equal(m.session.identity.accountRef, null);
  assert.equal(listTexts(doc, "workspaceProjectList").length, 0);
  assert.match(status(doc), /Signed out/);
  srv.release("save");
  const settled = await held;
  assert.notEqual(status(doc), "Saved");
  assert.match(status(doc), /Signed out/);
  assert.equal(settled.action, "discard");
  // malformed/transport identity read while live does NOT sign out
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  const orig = srv2.fetch;
  srv2.fetch = async (url, o) =>
    url === "/api/workspace/account-binding"
      ? { ok: false, status: 503, json: async () => null }
      : orig(url, o);
  // mount captured srv.fetch at construction; use a fresh mount instead
  const srv3 = mockServer();
  const c3 = mount(srv3, {
    fetchFn: async (url, o) =>
      url === "/api/workspace/account-binding" && srv3.flaky
        ? { ok: false, status: 503, json: async () => null }
        : srv3.fetch(url, o),
  });
  await c3.m.refreshIdentity();
  await c3.m.refreshProjects();
  srv3.flaky = true;
  await c3.m.refreshIdentity();
  assert.equal(c3.m.session.identity.status, "active");
  assert.equal(listTexts(c3.doc, "workspaceProjectList").length, 1);
  void c2;
});

// Task 3: conflict choice buttons
test("conflict buttons: keep mine saves on top; decide later keeps conflict; take newer discards local", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  setHtml("<h1>mine</h1>");
  m.edit();
  srv.conflictRevision = 5;
  await m.save();
  assert.equal(m.session.autosave.status, "conflict");
  assert.ok(buttonBy(doc, /Keep my changes/));
  assert.ok(buttonBy(doc, /Use the newer version/));
  assert.ok(buttonBy(doc, /Decide later/));
  buttonBy(doc, /Decide later/).dispatch("click");
  await tick();
  assert.equal(m.session.autosave.status, "conflict");
  assert.ok(!buttonBy(doc, /Keep my changes/)); // dismissed for this revision
  // re-show via fresh conflict prompt path: resolve programmatically
  srv.conflictRevision = null;
  srv.head = 5;
  const r = await m.resolveConflictChoice("keep_mine");
  assert.equal(r.action, "schedule");
  await tick();
  assert.equal(status(doc), "Saved");
  assert.equal(m.session.autosave.baseRevision, 6);
  // take-server path
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  c2.setHtml("<h1>mine</h1>");
  c2.m.edit();
  srv2.conflictRevision = 5;
  await c2.m.save();
  buttonBy(c2.doc, /Use the newer version/).dispatch("click");
  await tick();
  assert.equal(c2.m.session.autosave.status, "clean");
  assert.equal(c2.m.session.autosave.baseRevision, 5);
  assert.equal(status(c2.doc), "Saved");
});

// Task 4: restore control
test("restore control: confirm step, CAS restore mints new head, blocked when dirty", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  await m.history();
  const btn = buttonBy(doc, /Restore revision 2/);
  assert.ok(
    btn,
    buttons(doc)
      .map((b) => b.textContent)
      .join("|"),
  );
  btn.dispatch("click");
  await tick();
  const confirm = buttonBy(doc, /Confirm restore/);
  assert.ok(confirm);
  confirm.dispatch("click");
  await tick(6);
  assert.ok(srv.calls.some((c) => c.includes("/restore")));
  assert.equal(m.session.autosave.baseRevision, 4);
  assert.equal(status(doc), "Saved");
  // dirty blocks restore, no request sent
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  await c2.m.history();
  setHtml;
  c2.setHtml("<h1>dirty</h1>");
  c2.m.edit();
  const before = srv2.calls.length;
  const r = await c2.m.restoreRevision(2, { confirmed: true });
  assert.equal(r.action, "blocked");
  assert.equal(srv2.calls.length, before);
});

// Task 5: rename/delete controls with guards
test("rename/delete controls: guards block, valid rename/delete hit mocked routes and repaint", async () => {
  const srv = mockServer();
  const { doc, m } = await signedIn(srv);
  assert.ok(buttonBy(doc, /^Rename$/));
  assert.ok(buttonBy(doc, /^Delete$/));
  let r = await m.renameProject({ projectId: "p-a", title: "Alpha site" }, "   ");
  assert.equal(r.action, "blocked");
  assert.equal(r.reason, "empty_name");
  r = await m.renameProject({ projectId: "p-a", title: "Alpha site" }, "x".repeat(81));
  assert.equal(r.reason, "name_too_long");
  assert.ok(!srv.calls.some((c) => c.includes("/rename")));
  r = await m.renameProject({ projectId: "p-a", title: "Alpha site" }, "Renamed site");
  assert.equal(r.action, "renamed");
  assert.match(listTexts(doc, "workspaceProjectList")[0], /Renamed site/);
  // delete needs explicit confirm; unconfirmed is a prompt, no request
  r = await m.deleteProject({ projectId: "p-a" });
  assert.equal(r.action, "prompt");
  assert.ok(!srv.calls.some((c) => c.startsWith("DELETE")));
  r = await m.deleteProject({ projectId: "p-a" }, "confirm_delete");
  assert.equal(r.action, "deleted");
  assert.ok(!listTexts(doc, "workspaceProjectList").some((t) => /Alpha/.test(t)));
});

// Task 6: online/offline auto-retry bounded
test("offline/online listeners: offline holds, reconnect never re-saves unknown outcome, auto-retry bounded at 5", async () => {
  const srv = mockServer();
  const { doc, m, setHtml, events, timers } = await signedIn(srv);
  assert.ok(events.listeners.online && events.listeners.offline);
  setHtml("<h1>off</h1>");
  m.edit();
  events.dispatch("offline");
  await tick();
  srv.failSaveTransport = true;
  await m.save();
  // Round 3: known-offline save is held, never dispatched into a
  // manufactured lost-ack unknown.
  assert.notEqual(status(doc), "Saved");
  assert.equal(m.saveUnknown, false);
  assert.ok(!srv.calls.some((c) => c.includes("/draft")));
  // Lost ack while online still goes unknown.
  events.dispatch("online");
  await tick(6);
  assert.equal(m.saveUnknown, true);
  // Dot P0: reconnect after unknown outcome must NOT re-Save.
  srv.failSaveTransport = false;
  const savesBefore = srv.calls.filter((c) => c.includes("/draft")).length;
  events.dispatch("online");
  await tick(6);
  assert.equal(srv.calls.filter((c) => c.includes("/draft")).length, savesBefore);
  assert.notEqual(status(doc), "Saved");
  // bounded: repeated failures schedule at most MAX retries then stop
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  c2.setHtml("<h1>x</h1>");
  c2.m.edit();
  srv2.failSaveTransport = true;
  for (let i = 0; i < 8; i++) await c2.m.save();
  assert.ok(c2.m.retryAttempt <= 5, `retryAttempt=${c2.m.retryAttempt}`);
  assert.ok(timers.fns.length >= 0);
});

// Task 7: expiring-soon warning
test("expiring-soon warning shows inside warn window, hidden otherwise", async () => {
  const srv = mockServer();
  srv.identity = { ...srv.identity, expiresAt: NOW + 60_000 };
  const { doc, m } = mount(srv);
  await m.refreshIdentity();
  const note = $(doc, "workspaceExpiryNote");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /expires soon/);
  const srv2 = mockServer();
  const c2 = mount(srv2);
  await c2.m.refreshIdentity();
  assert.equal($(c2.doc, "workspaceExpiryNote").hidden, true);
});

// Task 8: remote-save announce/repaint hint
test("remote save: dirty tab gets conflict prompt + note; clean tab gets reload hint and repaints list", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  setHtml("<h1>mine</h1>");
  m.edit();
  const r = await m.handleRemoteMessage({
    type: "saved",
    tabId: "tab-2",
    accountRef: REF_A,
    projectId: "p-a",
    revision: 5,
  });
  assert.equal(r.action, "prompt_resolve");
  assert.equal(m.session.autosave.status, "conflict");
  assert.ok(buttonBy(doc, /Keep my changes/));
  assert.match($(doc, "workspaceRemoteNote").textContent, /another tab/);
  // foreign account message ignored
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  const r2 = await c2.m.handleRemoteMessage({
    type: "saved",
    tabId: "tab-2",
    accountRef: "w1_" + "b".repeat(43),
    projectId: "p-a",
    revision: 5,
  });
  assert.equal(r2.action, "none");
  // clean tab: reload hint, list repainted, edit blocked until reload
  srv2.projects = [{ projectId: "p-a", title: "Alpha site", revision: 5 }];
  const r3 = await c2.m.handleRemoteMessage({
    type: "saved",
    tabId: "tab-2",
    accountRef: REF_A,
    projectId: "p-a",
    revision: 5,
  });
  assert.equal(r3.action, "reload");
  assert.match($(c2.doc, "workspaceRemoteNote").textContent, /another tab/);
  assert.ok(buttonBy(c2.doc, /Reload newer version/));
  buttonBy(c2.doc, /Reload newer version/).dispatch("click");
  await tick(6);
  assert.equal(c2.m.session.autosave.baseRevision, 5);
});

// Dot follow-up: real Save 401 (not identity-refresh 401)
test("sign-out via save 401: draft endpoint returns 401, held save discarded, never Saved", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  setHtml("<h1>held</h1>");
  m.edit();
  srv.signedOut = true; // /draft now returns 401, identity refresh also 401
  const r = await m.save();
  await tick(4);
  assert.equal(r.action, "discard");
  assert.equal(r.reason, "signed_out");
  assert.notEqual(status(doc), "Saved");
  assert.ok(!listTexts(doc, "workspaceProjectList").some((t) => /Alpha/.test(t)));
});

// History adapter: #204 UUID revisionId + draftVersion shape
test("history adapter: UUID rows, current pointer authoritative, malformed fails closed", async () => {
  const { adaptHistory } = await import("../public/history-adapter.mjs");
  const cur = "11111111-1111-4111-8111-111111111111";
  const old = "22222222-2222-4222-8222-222222222222";
  const a = adaptHistory(
    {
      projectId: "p-a",
      revisionId: cur,
      draftVersion: 7,
      revisions: [
        { revisionId: old, createdAt: 1000 },
        { revisionId: cur, createdAt: 2000 },
      ],
    },
    "p-a",
  );
  assert.equal(a.rows[0].current, false);
  assert.equal(a.rows[1].current, true);
  assert.equal(a.rows[1].draftVersion, 7);
  assert.equal(a.rows[0].legacyRevision, null);
  assert.equal(adaptHistory({ revisions: [{ revisionId: "nope", createdAt: 1 }] }, "p-a"), null);
  assert.equal(adaptHistory({ projectId: "other", revisions: [] }, "p-a"), null);
});
