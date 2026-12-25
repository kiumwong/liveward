// Evidence round 3 (Dec 21, copy only): tasks 11-20 deeper journeys for
// rename/delete/restore/conflict/offline/expiry/sign-out/two-tab/keyboard.
// Mocked endpoints/DOM only; flags default-off elsewhere. $0, no writes.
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
    this.attrs = {};
    this._text = "";
    this.hidden = false;
    this.id = "";
    this.type = "";
    this.value = "";
    this.parent = null;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === "id") this.id = v;
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  addEventListener(t, fn) {
    (this.listeners[t] ??= []).push(fn);
  }
  dispatch(t, e = {}) {
    for (const fn of this.listeners[t] ?? []) fn(e);
  }
  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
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
      for (const a of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) el.attrs[a[1]] = a[2];
      el._text = m[3];
      this.appendChild(el);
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
const walkAll = (doc) => {
  const out = [];
  const walk = (e) => {
    out.push(e);
    e.children.forEach(walk);
  };
  walk(doc.main.children[0]);
  return out;
};
const buttons = (doc) => walkAll(doc).filter((e) => e.tagName === "BUTTON" && !e.hidden);
const buttonBy = (doc, re) =>
  buttons(doc).find((b) => re.test(b.getAttribute("aria-label") ?? "") || re.test(b.textContent));
const inputs = (doc) => walkAll(doc).filter((e) => e.tagName === "INPUT");
const listTexts = (doc, id) => $(doc, id).children.map((c) => c.textContent);
const status = (doc) => $(doc, "workspaceSaveStatus").textContent;
const note = (doc) => $(doc, "workspaceActionNote").textContent;
const tick = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

const REF_A = "w1_" + "a".repeat(43);
const NOW = 1_700_000_000_000;
function mockServer() {
  const srv = {
    identity: { epoch: 1, accountRef: REF_A, keyId: "k1", expiresAt: NOW + 3_600_000 },
    projects: [
      { projectId: "p-a", title: "Alpha site", revision: 3 },
      { projectId: "p-b", title: "Beta site", revision: 1 },
    ],
    head: 3,
    calls: [],
    gates: {},
    signedOut: false,
    fail: {}, // route suffix -> "transport" | {status, body}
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
    const route = ["/rename", "/restore", "/draft", "/history"].find((s) => url.endsWith(s));
    const gateName = route?.slice(1) ?? ((opts.method ?? "GET") === "DELETE" ? "delete" : null);
    if (gateName && srv.gates[gateName]) await srv.gates[gateName].promise;
    const failKey = route ?? ((opts.method ?? "GET") === "DELETE" ? "/delete" : null);
    if (failKey && srv.fail[failKey]) {
      const f = srv.fail[failKey];
      if (f === "transport") throw new Error("network down");
      return json(f.status, f.body);
    }
    if (url === "/api/projects")
      return json(200, { epoch: srv.identity.epoch, accountRef: REF_A, projects: srv.projects });
    if (url.endsWith("/draft")) {
      const body = JSON.parse(opts.body);
      if (srv.conflictRevision) return json(409, { revision: srv.conflictRevision });
      srv.head = Math.max(body.baseRevision, srv.head) + 1;
      srv.projects = srv.projects.map((p) =>
        p.projectId === "p-a" ? { ...p, revision: srv.head } : p,
      );
      return json(200, { revision: srv.head });
    }
    if (url.endsWith("/history"))
      return json(200, {
        projectId: "p-a",
        revisions: [{ revision: srv.head }, { revision: 2 }, { revision: 1 }],
      });
    if (url.endsWith("/restore")) {
      const body = JSON.parse(opts.body);
      if (body.baseRevision !== srv.head) return json(409, { error: "conflict" });
      srv.head += 1;
      return json(200, { revision: srv.head, sourceRevision: body.sourceRevision });
    }
    if (url.endsWith("/rename")) {
      const body = JSON.parse(opts.body);
      const pid = decodeURIComponent(url.split("/").at(-2));
      if (!srv.projects.some((p) => p.projectId === pid)) return json(404, { error: "not_found" });
      srv.projects = srv.projects.map((p) =>
        p.projectId === pid ? { ...p, title: body.name } : p,
      );
      return json(200, { projectId: pid });
    }
    if ((opts.method ?? "GET") === "DELETE") {
      const pid = decodeURIComponent(url.split("/").at(-1));
      if (!srv.projects.some((p) => p.projectId === pid)) return json(404, { error: "not_found" });
      srv.projects = srv.projects.filter((p) => p.projectId !== pid);
      return json(200, { projectId: pid });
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
      timers.fns.push({ fn, ms, id: timers.fns.length + 1 });
      return timers.fns.length;
    },
    clearTimeout: () => {},
  };
  let html = "<h1>Alpha</h1>";
  let nowMs = NOW;
  const sent = [];
  const channel = {
    listeners: [],
    addEventListener: (t, fn) => channel.listeners.push(fn),
    postMessage: (msg) => sent.push(msg),
  };
  const m = createStudioMount({
    document: doc,
    fetchFn: srv.fetch,
    flags: { workspaceMountEnabled: true },
    now: () => nowMs,
    getDraftHtml: () => html,
    events,
    storage: null,
    channel,
    timers,
    tabId: "tab-1",
    ...extra,
  });
  return {
    doc,
    events,
    m,
    timers,
    sent,
    channel,
    setHtml: (h) => (html = h),
    setNow: (v) => (nowMs = v),
  };
}
async function signedIn(srv, extra) {
  const ctx = mount(srv, extra);
  await ctx.m.refreshIdentity();
  await ctx.m.refreshProjects();
  ctx.m.open({ projectId: "p-a", revision: 3 });
  return ctx;
}

// 11 rename journey
test("11 rename: distinct names, single editor, Enter/Escape, guards keep editor, conflict+404 stale copy", async () => {
  const srv = mockServer();
  const { doc, m } = await signedIn(srv);
  assert.ok(buttonBy(doc, /Rename Alpha site/), "rename button names its project");
  assert.ok(buttonBy(doc, /Delete Beta site/), "delete button names its project");
  buttonBy(doc, /Rename Alpha site/).dispatch("click");
  buttonBy(doc, /Rename Alpha site/).dispatch("click"); // double-click: one editor only
  assert.equal(inputs(doc).length, 1);
  const input = inputs(doc)[0];
  assert.equal(doc.activeElement, input);
  input.value = "   ";
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  await tick();
  assert.match(note(doc), /Enter a name/);
  assert.equal(inputs(doc).length, 1, "guard failure keeps editor open");
  assert.ok(!srv.calls.some((c) => c.includes("/rename")));
  input.value = "Bad\u202ename";
  buttonBy(doc, /^Save name$/).dispatch("click");
  await tick();
  assert.match(note(doc), /characters/);
  input.value = "Alpha site"; // unchanged
  buttonBy(doc, /^Save name$/).dispatch("click");
  await tick();
  assert.match(note(doc), /already the name/);
  assert.ok(!srv.calls.some((c) => c.includes("/rename")));
  input.dispatch("keydown", { key: "Escape", preventDefault() {} });
  await tick();
  assert.equal(inputs(doc).length, 0, "Escape cancels");
  assert.match(doc.activeElement?.getAttribute?.("aria-label") ?? "", /Rename Alpha site/);
  // success via Enter, focus lands back in list, other tab announced
  const ctx2srv = srv;
  buttonBy(doc, /Rename Alpha site/).dispatch("click");
  const input2 = inputs(doc)[0];
  input2.value = "Renamed site";
  input2.dispatch("keydown", { key: "Enter", preventDefault() {} });
  await tick(6);
  assert.match(listTexts(doc, "workspaceProjectList")[0], /Renamed site/);
  assert.match(note(doc), /Renamed to "Renamed site"/);
  assert.ok(doc.activeElement && doc.activeElement.tagName === "BUTTON", "focus not lost to body");
  void ctx2srv;
  // server conflict (renamed elsewhere): stale copy + list repaint, no fake success
  srv.fail["/rename"] = { status: 409, body: { error: "conflict" } };
  let r = await m.renameProject({ projectId: "p-a", title: "Renamed site" }, "Again");
  assert.equal(r.action, "blocked");
  assert.match(note(doc), /changed somewhere else/);
  assert.ok(!/Renamed to "Again"/.test(note(doc)));
  // already deleted elsewhere: 404 -> stale copy + repaint
  srv.fail["/rename"] = null;
  srv.projects = srv.projects.filter((p) => p.projectId !== "p-b");
  r = await m.renameProject({ projectId: "p-b", title: "Beta site" }, "Beta 2");
  assert.equal(r.action, "blocked");
  assert.match(note(doc), /no longer|already/);
  assert.ok(!listTexts(doc, "workspaceProjectList").some((t) => /Beta/.test(t)));
});

// 12 delete journey
test("12 delete: single confirm, Escape/cancel refocus, last site allowed with empty state, 404 stale", async () => {
  const srv = mockServer();
  const { doc, m } = await signedIn(srv);
  buttonBy(doc, /Delete Beta site/).dispatch("click");
  await tick();
  buttonBy(doc, /Delete Beta site/)?.dispatch("click");
  await tick();
  assert.equal(buttons(doc).filter((b) => b.textContent === "Confirm delete").length, 1);
  assert.equal(doc.activeElement?.textContent, "Confirm delete");
  doc.activeElement.dispatch("keydown", { key: "Escape", preventDefault() {} });
  await tick();
  assert.equal(buttons(doc).filter((b) => b.textContent === "Confirm delete").length, 0);
  assert.match(doc.activeElement?.getAttribute?.("aria-label") ?? "", /Delete Beta site/);
  assert.ok(!srv.calls.some((c) => c.startsWith("DELETE")));
  // cancel path
  buttonBy(doc, /Delete Beta site/).dispatch("click");
  await tick();
  buttonBy(doc, /^Cancel$/).dispatch("click");
  await tick();
  assert.ok(!srv.calls.some((c) => c.startsWith("DELETE")));
  assert.match(note(doc), /^$/);
  // delete the open, only-remaining site: no last-site guard blocks it
  let r = await m.deleteProject({ projectId: "p-b" }, "confirm_delete");
  assert.equal(r.action, "deleted");
  r = await m.deleteProject({ projectId: "p-a" }, "confirm_delete");
  assert.equal(r.action, "deleted");
  assert.match(listTexts(doc, "workspaceProjectList")[0], /No websites yet/);
  assert.equal(m.session.autosave, null);
  assert.notEqual(status(doc), "Saved");
  // already gone elsewhere
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  srv2.projects = srv2.projects.filter((p) => p.projectId !== "p-b");
  r = await c2.m.deleteProject({ projectId: "p-b" }, "confirm_delete");
  assert.equal(r.action, "blocked");
  assert.match(note(c2.doc), /already|no longer/);
  assert.ok(!listTexts(c2.doc, "workspaceProjectList").some((t) => /Beta/.test(t)));
});

// 13 restore journey
test("13 restore: safe cancel focus, cancel, stale history blocked, conflict/unknown refetch history", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  await m.history();
  buttonBy(doc, /Restore revision 2/).dispatch("click");
  await tick();
  assert.equal(
    doc.activeElement?.id,
    "workspaceRestoreCancel",
    "safe cancel receives focus, never destructive confirm",
  );
  buttonBy(doc, /Cancel restore/).dispatch("click");
  await tick();
  assert.ok(!srv.calls.some((c) => c.includes("/restore")));
  assert.equal(buttonBy(doc, /Confirm restore/), undefined);
  // stale: save moves head past fetched history, restore must block + refetch prompt
  setHtml("<h1>newer</h1>");
  m.edit();
  await m.save(); // head 4
  const before = srv.calls.filter((c) => c.includes("/restore")).length;
  let r = await m.restoreRevision(2, { confirmed: true });
  assert.equal(r.action, "blocked");
  assert.equal(srv.calls.filter((c) => c.includes("/restore")).length, before);
  assert.match(note(doc), /reload history|changed/);
  // fresh history, server head moved elsewhere -> 409 conflict: refetch, no fake restored
  await m.history();
  srv.head = 9;
  const histBefore = srv.calls.filter((c) => c.includes("/history")).length;
  r = await m.restoreRevision(2, { confirmed: true });
  assert.notEqual(r.action, "restored");
  assert.ok(
    srv.calls.filter((c) => c.includes("/history")).length > histBefore,
    "history refetched",
  );
  assert.ok(!/Restored revision/.test(note(doc)));
  // unknown outcome (transport): refetch history, never claim restored
  const srv2 = mockServer();
  const c2 = await signedIn(srv2);
  await c2.m.history();
  srv2.fail["/restore"] = "transport";
  const h2 = srv2.calls.filter((c) => c.includes("/history")).length;
  r = await c2.m.restoreRevision(2, { confirmed: true });
  assert.notEqual(r.action, "restored");
  assert.match(note(c2.doc), /unknown|check history/i);
  assert.ok(srv2.calls.filter((c) => c.includes("/history")).length > h2);
});

// 14 conflict journeys
test("14 conflict: decide later re-shows on newer revision; keep mine re-conflict; use newer copy", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedIn(srv);
  setHtml("<h1>mine</h1>");
  m.edit();
  srv.conflictRevision = 5;
  await m.save();
  assert.ok(buttonBy(doc, /Keep my changes/));
  buttonBy(doc, /Decide later/).dispatch("click");
  await tick();
  assert.equal(buttonBy(doc, /Keep my changes/), undefined);
  // editing stays blocked while deferred
  setHtml("<h1>more</h1>");
  const er = m.edit();
  assert.notEqual(er.action, "schedule");
  // a still-newer revision re-shows the prompt
  await m.handleRemoteMessage({
    type: "saved",
    tabId: "tab-2",
    accountRef: REF_A,
    projectId: "p-a",
    revision: 6,
  });
  assert.ok(buttonBy(doc, /Keep my changes/), "prompt re-shows for revision 6");
  // keep mine but server moved again -> fresh conflict, prompt stays, never Saved
  srv.conflictRevision = 7;
  buttonBy(doc, /Keep my changes/).dispatch("click");
  await tick(6);
  assert.equal(m.session.autosave.status, "conflict");
  assert.ok(buttonBy(doc, /Keep my changes/));
  assert.notEqual(status(doc), "Saved");
  // use newer: discards local explicitly with copy
  buttonBy(doc, /Use the newer version/).dispatch("click");
  await tick(6);
  assert.equal(m.session.autosave.status, "clean");
  assert.match(note(doc), /discarded/);
});

// 15 offline -> online retry
test("15 offline: save held while offline (no dispatch), online dispatches once; unknown never re-saves; bounded retry", async () => {
  const srv = mockServer();
  const { doc, m, setHtml, events } = await signedIn(srv);
  setHtml("<h1>off</h1>");
  m.edit();
  events.dispatch("offline");
  await tick();
  const drafts = () => srv.calls.filter((c) => c.includes("/draft")).length;
  const before = drafts();
  await m.save(); // explicit save while offline must hold, not dispatch+unknown
  assert.equal(drafts(), before, "no draft dispatch while offline");
  assert.equal(m.saveUnknown, false);
  assert.notEqual(status(doc), "Saved");
  events.dispatch("online");
  events.dispatch("online"); // duplicate online: one dispatch
  await tick(6);
  assert.equal(drafts(), before + 1);
  assert.equal(status(doc), "Saved");
  // lost ack: unknown, reconnect + retry timers never blind re-save
  setHtml("<h1>lost</h1>");
  m.edit();
  srv.fail["/draft"] = "transport";
  await m.save();
  assert.equal(m.saveUnknown, true);
  srv.fail["/draft"] = null;
  const b2 = drafts();
  events.dispatch("offline");
  events.dispatch("online");
  await tick(6);
  assert.equal(drafts(), b2, "no blind re-save on reconnect after lost ack");
  assert.match(status(doc), /Check save status/);
});

// 16 expiry warning journey
test("16 expiry: warning appears as warn window arrives (timer), expired session copy + hidden list", async () => {
  const srv = mockServer();
  srv.identity = { ...srv.identity, expiresAt: NOW + 10 * 60_000 };
  const { doc, m, timers, setNow } = mount(srv);
  await m.refreshIdentity();
  await m.refreshProjects();
  m.open({ projectId: "p-a", revision: 3 });
  assert.equal($(doc, "workspaceExpiryNote").hidden, true);
  assert.ok(timers.fns.length > 0, "expiry timer scheduled");
  // advance into warn window and fire due timers
  setNow(NOW + 6 * 60_000);
  for (const t of [...timers.fns]) t.fn();
  await tick(6);
  assert.equal($(doc, "workspaceExpiryNote").hidden, false);
  assert.match($(doc, "workspaceExpiryNote").textContent, /expires soon/);
  // advance past expiry; server now 401s: signed-out/expired copy, list hidden
  setNow(NOW + 11 * 60_000);
  srv.signedOut = true;
  for (const t of [...timers.fns]) t.fn();
  await tick(6);
  assert.match(status(doc), /Signed out|expired/i);
  assert.equal(listTexts(doc, "workspaceProjectList").length, 0);
  assert.notEqual(status(doc), "Saved");
});

// 17 sign-out during rename/delete/restore
test("17 sign-out during held rename/delete/restore: never fake success, notes stay signed-out", async () => {
  for (const kind of ["rename", "delete", "restore"]) {
    const srv = mockServer();
    const { doc, m } = await signedIn(srv);
    if (kind === "restore") await m.history();
    srv.hold(kind);
    const held =
      kind === "rename"
        ? m.renameProject({ projectId: "p-a", title: "Alpha site" }, "New name")
        : kind === "delete"
          ? m.deleteProject({ projectId: "p-a" }, "confirm_delete")
          : m.restoreRevision(2, { confirmed: true });
    await tick();
    srv.signedOut = true;
    await m.refreshIdentity();
    assert.match(status(doc), /Signed out/, kind);
    srv.release(kind);
    const r = await held;
    await tick();
    assert.notEqual(r.action, "renamed", kind);
    assert.notEqual(r.action, "deleted", kind);
    assert.notEqual(r.action, "restored", kind);
    assert.match(status(doc), /Signed out/, kind);
    assert.ok(!/Renamed to|Website deleted|Restored revision/.test(note(doc)), kind);
    assert.equal(listTexts(doc, "workspaceProjectList").length, 0, kind);
    assert.equal(buttonBy(doc, /Confirm restore/), undefined, kind);
  }
  // remote sign-out while restore confirm pending: confirm disappears
  const srv = mockServer();
  const { doc, m } = await signedIn(srv);
  await m.history();
  await m.restoreRevision(2);
  assert.ok(buttonBy(doc, /Confirm restore/));
  await m.handleRemoteMessage({ type: "signed_out", tabId: "tab-2", accountRef: REF_A });
  assert.equal(buttonBy(doc, /Confirm restore/), undefined);
  assert.equal(listTexts(doc, "workspaceProjectList").length, 0);
});

// 18 two-tab rename/delete stale handling
test("18 two-tab: rename/delete announced; receiver repaints; deleted open site not fake-Saved", async () => {
  const srv = mockServer();
  const a = await signedIn(srv);
  await a.m.renameProject({ projectId: "p-b", title: "Beta site" }, "Beta renamed");
  assert.ok(
    a.sent.some((msg) => msg.type === "projects_changed" && msg.projectId === "p-b"),
    "rename announced to other tabs",
  );
  await a.m.deleteProject({ projectId: "p-b" }, "confirm_delete");
  assert.ok(
    a.sent.some(
      (msg) =>
        msg.type === "projects_changed" && msg.action === "deleted" && msg.projectId === "p-b",
    ),
    "delete announced to other tabs",
  );
  // receiver tab: stale list repaints from server on projects_changed
  const srv2 = mockServer();
  const b = await signedIn(srv2);
  srv2.projects = [{ projectId: "p-a", title: "Alpha renamed elsewhere", revision: 3 }];
  await b.m.handleRemoteMessage({
    type: "projects_changed",
    action: "renamed",
    tabId: "tab-2",
    accountRef: REF_A,
    projectId: "p-a",
  });
  assert.match(listTexts(b.doc, "workspaceProjectList")[0], /Alpha renamed elsewhere/);
  // open site deleted elsewhere (clean): editor closes, never Saved
  srv2.projects = [];
  await b.m.handleRemoteMessage({
    type: "projects_changed",
    action: "deleted",
    tabId: "tab-2",
    accountRef: REF_A,
    projectId: "p-a",
  });
  assert.notEqual(status(b.doc), "Saved");
  assert.match($(b.doc, "workspaceRemoteNote").textContent + note(b.doc), /deleted/);
  // foreign account projects_changed ignored
  const srv3 = mockServer();
  const c = await signedIn(srv3);
  const before = srv3.calls.length;
  await c.m.handleRemoteMessage({
    type: "projects_changed",
    action: "deleted",
    tabId: "tab-2",
    accountRef: "w1_" + "b".repeat(43),
    projectId: "p-a",
  });
  assert.equal(srv3.calls.length, before);
  assert.equal(status(c.doc), "Saved");
});

// 19 keyboard structure (Chrome drives real Tab in chrome-evidence3)
test("19 keyboard structure: every control reachable-labelled, confirm focus, single live region", async () => {
  const srv = mockServer();
  const { doc, m } = await signedIn(srv);
  await m.history();
  const names = buttons(doc).map((b) => b.getAttribute("aria-label") ?? b.textContent);
  assert.equal(new Set(names).size, names.length, `duplicate control names: ${names}`);
  const live = walkAll(doc).filter((e) => e.getAttribute("role") === "status");
  assert.equal(live.length, 1);
  assert.ok(!walkAll(doc).some((e) => e.getAttribute("aria-live")));
  // One-region invariant (Slice S): visible search count is ordinary
  // text; the shared save-status region is the only announcer.
  assert.equal(live[0].id, "workspaceSaveStatus");
  const searchStatus = $(doc, "lw-workspace-project-search-status");
  assert.equal(searchStatus.getAttribute("role"), null);
  assert.equal(searchStatus.getAttribute("aria-live"), null);
  // Slice T: revision history is a named list.
  const historyList = $(doc, "workspaceHistoryList");
  assert.equal(historyList.getAttribute("role"), "list");
  assert.equal(historyList.getAttribute("aria-label"), "Revision history");
});

// 20 CSS structure (Chrome measures in chrome-evidence3)
test("20 css: rename input 44px/16px, mount buttons wrap within viewport, reduced motion", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(css, /#workspaceMount input[^}]*min-height:\s*44px/);
  assert.match(css, /#workspaceMount input[^}]*font-size:\s*16px/);
  assert.match(css, /#workspaceMount button[^}]*max-width:\s*100%/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});
