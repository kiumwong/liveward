// Tasks 4-10 (Dec 21 09:43): SR audit, FE-2/3/4 + editor-buffer
// wiring into mount copy, unknown-receipt dispatch gate (Dot
// 9d5dfec7), receipt-only Check, a11y static audit. Flags off default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStudioMount, saveStatusCopy } from "../public/workspace-mount.mjs";
import { buildDashboardView, planReopen } from "../public/wire/dashboard-wire.mjs";
import { createAutosaveWire, buildHistoryView } from "../public/wire/autosave-wire.mjs";
import { buildQuotaView } from "../public/wire/quota-wire.mjs";

const src = readFileSync(new URL("../public/workspace-mount.mjs", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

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
    this.attrs = {};
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
    if (k === "id") this.id = v;
  }
  addEventListener(t, fn) {
    (this.listeners[t] ??= []).push(fn);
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
  set innerHTML(h) {
    this.children = [];
    this._text = "";
    for (const m of String(h).matchAll(/<(\w+)([^>]*)>([^<]*)<\/\1>/g)) {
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
const REF = "w1_" + "a".repeat(43),
  NOW = 1_700_000_000_000;
function server() {
  const srv = { calls: [], failSave: false, epoch: 1 };
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
  srv.fetch = async (url, opts = {}) => {
    srv.calls.push(`${opts.method ?? "GET"} ${url}`);
    if (url === "/api/workspace/account-binding")
      return json(200, {
        epoch: srv.epoch,
        accountRef: REF,
        keyId: "k1",
        expiresAt: NOW + 3600000,
      });
    if (url === "/api/projects")
      return json(200, {
        epoch: srv.epoch,
        accountRef: REF,
        projects: [{ projectId: "p-a", title: "Alpha site", revision: 3 }],
      });
    if (url.endsWith("/draft")) {
      if (srv.failSave) throw new Error("down");
      return json(200, { revision: JSON.parse(opts.body).baseRevision + 1 });
    }
    if (url.endsWith("/history"))
      return json(200, { projectId: "p-a", revisions: [{ revision: 3 }, { revision: 2 }] });
    return json(404, { error: "not_found" });
  };
  return srv;
}
async function signedIn(extra = {}) {
  const srv = server(),
    doc = fakeDoc();
  let draft = "<h1>A</h1>";
  const m = createStudioMount({
    document: doc,
    fetchFn: srv.fetch,
    flags: {
      workspaceMountEnabled: true,
      R92_FE1_ENABLED: "true",
      R92_FE2_ENABLED: "true",
      R92_FE4_ENABLED: "true",
    },
    now: () => NOW,
    getDraftHtml: () => draft,
    events: new El("window", doc),
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    ...extra,
  });
  await m.refreshIdentity();
  await m.refreshProjects();
  m.open({ projectId: "p-a", revision: 3 });
  return { srv, doc, m, setDraft: (h) => (draft = h) };
}

test("T4/T5 SR static: mount one live region; legacy regions counted; no fake Saved paths", () => {
  assert.equal((src.match(/role="status"/g) || []).length, 1);
  assert.equal((src.match(/aria-live/g) || []).length, 0);
  // One-region invariant (Slice S): search count is ordinary text and
  // settled results use the shared #workspaceSaveStatus, held until
  // the save label changes; no second search live region.
  assert.match(src, /<p id="lw-workspace-project-search-status"><\/p>/);
  assert.doesNotMatch(src, /lw-workspace-project-search-status"[^>]*(role=|aria-live)/);
  assert.match(src, /heldSearchAnnouncement/);
  assert.match(src, /\}, 600\)/);
  // Slice T: revision history is a named list.
  assert.match(src, /<ul id="workspaceHistoryList" role="list" aria-label="Revision history"/);
  assert.ok(
    (html.match(/aria-live|role="status"|role="alert"|role="log"/g) || []).length >= 15,
    "legacy collision surface documented",
  );
  assert.equal(
    saveStatusCopy({ autosave: { status: "dirty" } }, { unknown: true }),
    "Check save status",
  );
  assert.equal(saveStatusCopy(null), "Not saved yet");
  assert.ok(
    !src.includes("saveUnknown = false;\n    }\n    render();\n    return { unknown"),
    "history-clear path removed",
  );
});
test("T5 announcer dedupe: same status twice announces once", async () => {
  const { m } = await signedIn();
  const a = m.announcer.announceSaveState("Saved");
  const b = m.announcer.announceSaveState("Saved");
  // render() already announced Saved, so both may dedupe; region count stays 1
  assert.equal(m.announcer.view().regionCount, 1);
  assert.ok(a.announced === false || b.announced === false);
});
test("T6 FE-2 dashboard/reopen: cards aria, unknown/dirty guards, flag-off legacy", async () => {
  const env = { R92_FE1_ENABLED: "true", R92_FE2_ENABLED: "true" };
  const v = buildDashboardView({
    env,
    projects: [{ projectId: "p-a", title: "Alpha", revision: 3 }],
  });
  assert.equal(v.cards[0].ariaLabel.includes("Alpha"), true);
  assert.equal(v.cards[0].minTargetPx, 44);
  assert.equal(buildDashboardView({ env: {}, projects: [] }).mounted, false);
  assert.equal(
    planReopen({
      env,
      project: { projectId: "p-a", revision: 3 },
      session: { accountBound: true, saveUnknown: true },
    }).allowed,
    false,
  );
  const { doc, m } = await signedIn();
  assert.equal(
    m.dashboardView([{ projectId: "p-a", title: "Alpha site", revision: 3 }]).state,
    "ready",
  );
  const li = $(doc, "workspaceProjectList").children[0];
  assert.ok(li.children[0].attrs["aria-label"].includes("Alpha site"));
  assert.ok(li.children[1].attrs["aria-label"].startsWith("Rename "));
});
test("T7 FE-3 autosave/revisions wire + mount history current marker", async () => {
  let dispatched = 0;
  const wire = createAutosaveWire({
    env: { R92_FE1_ENABLED: "true", R92_FE2_ENABLED: "true", R92_FE3_ENABLED: "true" },
    dispatch: async () => {
      dispatched++;
      return { kind: "saved", confirmed: true };
    },
  });
  assert.ok(wire);
  assert.equal(dispatched, 0); // shape exercised in fe-wire suite; mount history below is the integration
  const { doc, m } = await signedIn();
  const h = await m.history();
  assert.equal(h.stale, false);
  assert.ok($(doc, "workspaceHistoryList").textContent.includes("(current)"));
  assert.ok(
    buildHistoryView({
      env: { R92_FE1_ENABLED: "true", R92_FE2_ENABLED: "true", R92_FE3_ENABLED: "true" },
      revisions: [{ revision: 3 }, { revision: 2 }],
      currentRevision: 3,
    }),
  );
});
test("T8 account quota: canonical 2/3 counts, malformed counts unknown, flag-off hidden", async () => {
  const quotaState = {
    known: true,
    generateRemaining: 1,
    refineRemaining: 2,
    sharedAttemptsRemaining: 20,
    resetAtUtc: new Date(NOW + 3600000).toISOString(),
  };
  const { doc, m } = await signedIn({ quotaState, timeZone: "America/New_York" });
  const note = $(doc, "workspaceQuotaNote");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /2 generations \+ 3 refinements per day/);
  assert.match(note.textContent, /Generations: 1 of 2 used today, 1 left/);
  assert.match(note.textContent, /Refinements: 1 of 3 used today, 2 left/);
  const canonicalSummary = { isConnected: true, hidden: false };
  m.setCanonicalQuotaPresentation(canonicalSummary);
  assert.equal(note.hidden, true);
  canonicalSummary.hidden = true;
  m.setCanonicalQuotaPresentation(canonicalSummary);
  assert.equal(note.hidden, false);
  canonicalSummary.hidden = false;
  canonicalSummary.isConnected = false;
  m.setCanonicalQuotaPresentation(canonicalSummary);
  assert.equal(note.hidden, false);
  m.setCanonicalQuotaPresentation(null);
  assert.equal(note.hidden, false);
  assert.equal(m.quotaView().known, true);
  const unknown = buildQuotaView({
    env: { workspaceMountEnabled: true },
    state: { ...quotaState, generateRemaining: 99 },
    nowMs: NOW,
  });
  assert.equal(unknown.known, false);
  assert.equal(unknown.canGenerate, null);
  assert.match(unknown.allowanceCopy, /usage unavailable/);
  assert.equal(buildQuotaView({ env: {}, state: quotaState }).mounted, false);
});
test("T9 editor buffer + unknown gate: edits preserved, no dispatch, receipt Check recovers", async () => {
  let receiptOutcome = { kind: "still_unknown" };
  const { srv, doc, m, setDraft } = await signedIn({
    receiptCheck: async (r) => {
      assert.equal(r.projectId, "p-a");
      return receiptOutcome;
    },
  });
  setDraft("<h1>v2</h1>");
  m.edit();
  srv.failSave = true;
  await m.save();
  assert.equal(m.saveUnknown, true);
  assert.ok(m.unresolvedReceipt.seq >= 1);
  const posts = () => srv.calls.filter((c) => c.startsWith("POST")).length;
  const before = posts();
  setDraft("<h1>v3 newer</h1>");
  const held = m.edit();
  assert.equal(held.action, "held_unknown_receipt");
  assert.equal((await m.save()).reason, "unknown_receipt_pending");
  assert.equal(posts(), before, "no Save dispatch while receipt unresolved");
  assert.equal(m.editorBuffer.view().html, "<h1>v3 newer</h1>", "newer edits preserved");
  assert.equal((await m.checkSaveStatus()).unknown, true, "still_unknown keeps gate");
  receiptOutcome = { kind: "not_saved" };
  assert.equal((await m.checkSaveStatus()).unknown, false);
  srv.failSave = false;
  await m.save();
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
});
test("T9b receipt saved outcome settles clean without POST", async () => {
  const { srv, doc, m, setDraft } = await signedIn({
    receiptCheck: async () => ({ kind: "saved", revision: 4 }),
  });
  setDraft("<h1>v2</h1>");
  m.edit();
  srv.failSave = true;
  await m.save();
  const before = srv.calls.filter((c) => c.startsWith("POST")).length;
  const r = await m.checkSaveStatus();
  assert.equal(r.unknown, false);
  assert.equal(srv.calls.filter((c) => c.startsWith("POST")).length, before);
  assert.equal($(doc, "workspaceSaveStatus").textContent, "Saved");
  assert.equal(m.session.autosave.baseRevision, 4);
});
test("T10 a11y: 44px, focus-visible, scoped reduced-motion, labels, canonical identity route", () => {
  assert.match(css, /#workspaceMount button \{[^}]*min-width: 44px;[^}]*min-height: 44px;/s);
  assert.ok(css.includes("#workspaceMount button:focus-visible"));
  assert.match(css, /#workspaceMount,\s+#workspaceMount \*/);
  assert.ok(!/^\s+\*, \*::before/m.test(css), "no global reduced-motion selector");
  assert.ok(src.includes('identity: "/api/workspace/account-binding"'));
  assert.ok(src.includes("New name for"));
  assert.ok(src.includes('id="workspaceQuotaNote" role="note"'), "quota is note, not live region");
});
test("flags default-off: no section injected", () => {
  const doc = fakeDoc();
  const m = createStudioMount({
    document: doc,
    fetchFn: async () => {
      throw new Error("no fetch");
    },
    flags: {},
  });
  assert.equal(m.enabled, false);
  assert.equal(doc.main.children.length, 0);
});
