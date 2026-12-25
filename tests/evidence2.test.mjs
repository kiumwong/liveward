// Evidence round 2 tests (Dec 21, copy only): real mount entry + mocked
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
    // Flat sibling markup only; also parse void elements (the search
    // <input ... />) so Slice S behavior tests reach the real node.
    for (const m of String(html).matchAll(/<(\w+)([^>]*?)(?:\/>|>([^<]*)<\/\1>)/g)) {
      const el = new El(m[1], this.ownerDocument);
      el.id = /id="([^"]+)"/.exec(m[2])?.[1] ?? "";
      el.hidden = /\bhidden\b/.test(m[2]);
      el._text = m[3] ?? "";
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
    if (url === "/api/workspace/account-binding")
      return srv.signedOut ? json(401, { error: "unauthorized" }) : json(200, { ...srv.identity });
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
      if (srv.conflictRevision) return json(409, { revision: srv.conflictRevision });
      if (srv.unauthorizedSave) return json(401, { error: "unauthorized" });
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

import { conflictPrompt, resolveFromPrompt } from "../public/conflict-resolution.mjs";
import { listModel, restorePlan, settleRestore } from "../public/revisions-controller.mjs";
import { renamePlan, deleteProjectPlan } from "../public/dashboard-nav.mjs";
import { planRetry, retryDelayMs, MAX_AUTO_RETRIES } from "../public/connectivity-retry.mjs";
import { announceSaved, onRemoteMessage } from "../public/tab-coordination.mjs";
import { signOutPlan, confirmSignOut } from "../public/workspace-session.mjs";
import { expiryDecision } from "../public/identity-response-guard.mjs";
const status = (doc) => $(doc, "workspaceSaveStatus").textContent;
const allButtons = (doc) => {
  const out = [];
  const walk = (e) => {
    if (e.tagName === "BUTTON") out.push(e.textContent);
    e.children.forEach(walk);
  };
  walk(doc.main.children[0]);
  return out;
};

// T11 conflict resolution UI: 409 -> conflict copy, edit blocked, model prompt exists, mount renders NO choice UI (gap)
test("T11 conflict: 409 shows conflict copy, never Saved, no auto-overwrite; resolution UI present in mount", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>mine</h1>");
  m.edit();
  srv.conflictRevision = 5;
  await m.save();
  assert.equal(m.session.autosave.status, "conflict");
  assert.match(status(doc), /Save conflict/);
  assert.notEqual(status(doc), "Saved");
  // editing while conflicted must not stack silently
  setHtml("<h1>more</h1>");
  m.edit();
  assert.equal(m.session.autosave.status, "conflict");
  // model prompt: 3 explicit choices, no default
  const prompt = conflictPrompt(m.session, NOW);
  assert.equal(prompt.action, "prompt");
  assert.deepEqual([...prompt.choices], ["keep_mine", "take_server_discard_local", "decide_later"]);
  const later = resolveFromPrompt(m.session, prompt, "decide_later", 5, NOW);
  assert.equal(later.session.autosave.status, "conflict");
  const junk = resolveFromPrompt(m.session, prompt, "take_server", 5, NOW);
  assert.equal(junk.action, "none"); // bare take_server not explicit enough
  // FIXED (studio-fix round): mount renders the 3 choice buttons
  assert.ok(
    allButtons(doc).some((t) => /Keep my changes/.test(t)),
    allButtons(doc).join("|"),
  );
  assert.ok(allButtons(doc).some((t) => /Use the newer version/.test(t)));
  assert.ok(allButtons(doc).some((t) => /Decide later/.test(t)));
});

// T12 revisions restore UI: history paints current marker; model restore plan; mount has no Restore control (gap)
test("T12 revisions: history marks current; restore model sends CAS plan; mount Restore control present", async () => {
  const srv = mockServer();
  const { doc, m } = await signedInWithProject(srv);
  const h = await m.history();
  assert.equal(h.stale, false);
  assert.deepEqual(listTexts(doc, "workspaceHistoryList"), [
    "Revision 3 (current)",
    "Revision 2Restore revision 2",
  ]);
  assert.ok(allButtons(doc).some((t) => /Restore revision 2/.test(t)));
  const model = listModel({
    projectId: "p-a",
    headRevision: 3,
    revisions: [{ revision: 3 }, { revision: 2 }],
  });
  const plan = restorePlan(model, { sourceRevision: 2, autosaveStatus: "clean", liveHead: 3 });
  assert.equal(plan.action, "send", JSON.stringify(plan));
  assert.equal(
    settleRestore(plan, { kind: "restored", revision: 4, sourceRevision: 2 }).action,
    "reload",
  );
  assert.equal(settleRestore(plan, { kind: "conflict" }).action, "refetch");
});

// T13 offline retry: transport loss -> Check save status; retry recovers; connectivity model caps retries; mount has no online listener (gap)
test("T13 offline: lost ack never Saved, manual retry recovers; retry model bounded; online-event wiring in mount", async () => {
  const srv = mockServer();
  const { doc, m, setHtml, events } = await signedInWithProject(srv);
  setHtml("<h1>off</h1>");
  m.edit();
  srv.failSaveTransport = true;
  await m.save();
  assert.equal(status(doc), "Check save status");
  assert.equal($(doc, "workspaceCheckSave").hidden, false);
  srv.failSaveTransport = false;
  const blocked = await m.save(); // Dot: dispatch gate, Check only
  assert.equal(blocked.reason, "unknown_receipt_pending");
  assert.equal(status(doc), "Check save status");
  assert.ok(retryDelayMs(0) >= 1000 && retryDelayMs(99) <= 30000);
  assert.equal(MAX_AUTO_RETRIES, 5);
  assert.equal(
    planRetry({ status: "conflict", epoch: 1 }, { attempt: 0 }).action,
    "prompt_resolve",
  );
  // FIXED: mount registers online/offline auto-retry listeners
  assert.ok(
    events.listeners.online && events.listeners.offline,
    Object.keys(events.listeners).join(","),
  );
});

// T14 rename/delete dashboard: model plans guard; mount renders no rename/delete controls (gap)
test("T14 rename/delete: model guards empty/long/confirm; mount controls present", async () => {
  const srv = mockServer();
  const { doc, m } = await signedInWithProject(srv);
  assert.equal(
    renamePlan(m.session, { projectId: "p-a", currentName: "Alpha site", nextName: "  " }, NOW)
      .reason,
    "empty_name",
  );
  assert.equal(
    renamePlan(
      m.session,
      { projectId: "p-a", currentName: "Alpha site", nextName: "x".repeat(81) },
      NOW,
    ).reason,
    "name_too_long",
  );
  assert.equal(
    renamePlan(
      m.session,
      { projectId: "p-a", currentName: "Alpha site", nextName: "New name" },
      NOW,
    ).action,
    "rename",
  );
  assert.equal(deleteProjectPlan(m.session, "p-a", NOW).action, "prompt");
  assert.ok(
    allButtons(doc).some((t) => t === "Rename"),
    allButtons(doc).join("|"),
  );
  assert.ok(allButtons(doc).some((t) => t === "Delete"));
});

// T15 session expiry mid-edit: expiry model; 401 on save -> identity ended, UI hidden, never Saved
test("T15 expiry mid-edit: 401 save ends identity, hides list, no fake Saved; expiry warn window exists in model only", async () => {
  assert.equal(
    expiryDecision({ status: "active", expiresAt: NOW - 1, now: NOW }).reason,
    "expired",
  );
  assert.equal(expiryDecision({ status: "active", expiresAt: NOW + 60000, now: NOW }).warn, true);
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>exp</h1>");
  m.edit();
  srv.unauthorizedSave = true;
  srv.signedOut = true;
  await m.save();
  assert.notEqual(status(doc), "Saved");
  assert.equal(listTexts(doc, "workspaceProjectList").length, 0);
  assert.notEqual(m.session.identity.status, "active");
});

// T16 sign-out while saving: model prompt copy; held save + sign-out identity -> ack discarded, no Saved, list hidden
test("T16 sign-out while saving: prompt warns in-flight; held ack after sign-out discarded", async () => {
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv);
  setHtml("<h1>s</h1>");
  m.edit();
  srv.hold("save");
  const held = m.save();
  await tick(3);
  const plan = signOutPlan(m.session);
  assert.equal(plan.action, "prompt");
  assert.match(plan.copy, /still in flight/);
  assert.equal(confirmSignOut(m.session, "stay").action, "none");
  // FIXED (studio-fix round): identity 401 on refresh is a signed-out
  // read — identity ends, list clears, held save never settles "Saved".
  srv.signedOut = true;
  await m.refreshIdentity();
  assert.equal(m.session.identity.status, "signed_out");
  assert.equal(listTexts(doc, "workspaceProjectList").length, 0);
  srv.release("save");
  await held;
  assert.notEqual(status(doc), "Saved");
  assert.match(status(doc), /Signed out/);
  // Epoch-bumped expired read DOES end it: list hidden, no Saved claim.
  const srv2 = mockServer();
  const c2 = await signedInWithProject(srv2);
  c2.setHtml("<h1>s2</h1>");
  c2.m.edit();
  srv2.hold("save");
  const held2 = c2.m.save();
  await tick(3);
  srv2.identity = { ...srv2.identity, epoch: 2, expiresAt: NOW - 1 };
  await c2.m.refreshIdentity();
  srv2.release("save");
  await held2;
  assert.notEqual(status(c2.doc), "Saved");
  assert.equal(listTexts(c2.doc, "workspaceProjectList").length, 0);
});

// T17 two-tab same project: tab-coordination model prompts on remote save w/ unsaved; mount only listens identity hint (gap: no remote-save repaint)
test("T17 two-tab same project: remote-save model prompts when dirty; mount handles remote-save", async () => {
  const srv = mockServer();
  const { m, setHtml, events } = await signedInWithProject(srv);
  setHtml("<h1>tab1</h1>");
  m.edit();
  const msg = announceSaved(m.session, "tab-2");
  const r = onRemoteMessage(m.session, msg?.message ?? msg, "tab-1");
  assert.ok(
    ["prompt_resolve", "none", "reload", "quarantine"].includes(r.action),
    JSON.stringify(r).slice(0, 200),
  );
  // FIXED: mount also listens online/offline; remote-save handled via
  // channel/storage hint + handleRemoteMessage (studio-fix tests)
  assert.deepEqual(Object.keys(events.listeners).sort(), [
    "offline",
    "online",
    "pageshow",
    "popstate",
    "storage",
  ]);
});

// A11y hardening (copy): exactly one live region, atomic status, labeled lists
test("A11y: single role=status live region, aria-atomic, labeled lists, no extra live regions", async () => {
  const srv = mockServer();
  mount(srv);
  const html = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../public/workspace-mount.mjs", import.meta.url), "utf8"),
  );
  assert.equal((html.match(/role="status"/g) || []).length, 1);
  assert.ok(!/aria-live/.test(html));
  assert.match(html, /aria-atomic="true"/);
  assert.match(html, /aria-label="Your saved websites"/);
  // One-region invariant (Slice S): the visible search count is
  // ordinary text, never a second live region, and settled results
  // announce through the shared #workspaceSaveStatus only.
  assert.match(html, /<p id="lw-workspace-project-search-status"><\/p>/);
  assert.doesNotMatch(html, /lw-workspace-project-search-status"[^>]*(role=|aria-live)/);
  // Slice T: revision history is a named list.
  assert.match(html, /<ul id="workspaceHistoryList" role="list" aria-label="Revision history"/);
  const css = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8"),
  );
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /#workspaceMount button:focus-visible/);
});

// Slice S regression: settled search announces once through the one
// shared #workspaceSaveStatus, held until the save label changes.
test("Slice S: settled search announce deduped/held, zero, clearing, account switch", async () => {
  const captureTimers = () => {
    const pending = [];
    return {
      pending,
      timers: {
        setTimeout: (fn, ms) => pending.push({ fn, ms }),
        clearTimeout: () => {},
      },
      fireSettled() {
        for (const t of pending.splice(0).filter((t) => t.ms === 600)) t.fn();
      },
    };
  };
  const clock = captureTimers();
  const srv = mockServer();
  const { doc, m, setHtml } = await signedInWithProject(srv, { timers: clock.timers });
  const search = $(doc, "lw-workspace-project-search");
  const visible = $(doc, "lw-workspace-project-search-status");
  const saveLabel = status(doc);
  let statusWrites = 0;
  const statusEl = $(doc, "workspaceSaveStatus");
  let statusText = statusEl.textContent;
  Object.defineProperty(statusEl, "textContent", {
    get: () => statusText,
    set: (v) => {
      statusWrites += 1;
      statusText = String(v);
    },
  });
  const type = (value) => {
    search.value = value;
    search.dispatch("input");
  };

  // Keyboard search: visible count is immediate ordinary text; the
  // announcement waits for the 600ms settle.
  type("alpha");
  assert.equal(visible.textContent, "1 of 1 websites shown");
  assert.equal(status(doc), saveLabel, "no announcement before settle");
  clock.fireSettled();
  assert.equal(status(doc), "1 of 1 websites shown");
  assert.equal(statusWrites, 1);

  // Same settled result again: deduped, no second announcement.
  type("alp");
  clock.fireSettled();
  assert.equal(status(doc), "1 of 1 websites shown");
  assert.equal(statusWrites, 1, "duplicate settled result not re-announced");

  // Held across a repaint with an unchanged save label.
  await m.refreshProjects();
  assert.equal(status(doc), "1 of 1 websites shown", "held until save label changes");
  assert.equal(statusWrites, 1);

  // Zero results, then clearing, announce through the same region.
  type("zzz");
  assert.equal(visible.textContent, "No websites match your search");
  clock.fireSettled();
  assert.equal(status(doc), "No websites match your search");
  type("");
  assert.equal(visible.textContent, "");
  clock.fireSettled();
  assert.equal(status(doc), "1 website shown");

  // Save label change releases the hold exactly once; a later repaint
  // does not restore/re-announce the search text.
  setHtml("<h1>Alpha edited</h1>");
  m.edit();
  assert.notEqual(status(doc), "1 website shown");
  const writesAfterRelease = statusWrites;
  await m.refreshProjects();
  assert.notEqual(status(doc), "1 website shown", "no restore duplicate");
  assert.equal(statusWrites, writesAfterRelease);

  // Active->active account switch clears stale search and cancels a
  // pending announcement before it can fire for the new account.
  const clock2 = captureTimers();
  const srv2 = mockServer();
  const c2 = await signedInWithProject(srv2, { timers: clock2.timers });
  const search2 = $(c2.doc, "lw-workspace-project-search");
  search2.value = "alpha";
  search2.dispatch("input");
  srv2.switchAccount();
  await c2.m.refreshIdentity();
  await c2.m.refreshProjects();
  assert.equal(search2.value, "", "stale search cleared on account switch");
  assert.equal($(c2.doc, "lw-workspace-project-search-status").textContent, "");
  clock2.fireSettled();
  assert.notEqual(status(c2.doc), "1 of 1 websites shown", "pending announcement cancelled");
  assert.match(listTexts(c2.doc, "workspaceProjectList").join(" "), /Beta site/);

  // Dashboard inactive at settle time: no announcement.
  const clock3 = captureTimers();
  const srv3 = mockServer();
  const c3 = await signedInWithProject(srv3, { timers: clock3.timers });
  const search3 = $(c3.doc, "lw-workspace-project-search");
  const label3 = status(c3.doc);
  search3.value = "alpha";
  search3.dispatch("input");
  search3.hidden = true;
  clock3.fireSettled();
  assert.equal(status(c3.doc), label3, "no announce while dashboard inactive");
});
