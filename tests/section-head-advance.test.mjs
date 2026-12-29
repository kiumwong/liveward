// Kevin (Muse) #69 head-update port — synthetic tests, 2026-12-28.
// Dedicated fencing tests for workspace-mount readCanonicalHead
// (owner/epoch/expiry/project) plus advanceCanonicalHeadFromSection
// Receipt: Apply/Undo receipts advance the canonical head and the
// canonical-adapter write base so a later whole-draft Save CASes
// against the section revision; mismatched/stale receipts, dirty
// whole-draft edits and sign-out never advance anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";

// --- minimal DOM (same shape as mounted-evidence.test.mjs) -------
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

const REF_A = "w1_" + "a".repeat(43);
const REF_B = "w1_" + "b".repeat(43);
const CP = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const CR1 = "22222222-2222-4222-8222-222222222222";
const CR2 = "33333333-3333-4333-8333-333333333333";
const CR3 = "44444444-4444-4444-8444-444444444444";
const NOW = 1_700_000_000_000;

function harness() {
  let identity = { accountRef: REF_A, epoch: 7, expiresAt: NOW + 3_600_000 };
  let html = "";
  const painted = [];
  const saveInputs = [];
  const client = {
    list: async () => ({
      status: "ok",
      projects: [{ id: CP, title: "Canonical site", inputVersion: 1, revisionId: CR1 }],
    }),
    reopen: async () => ({
      status: "ok",
      project: {
        id: CP,
        title: "Canonical site",
        revisionId: CR1,
        draftVersion: 1,
        revision: { id: "rev-" + CR1, documentContractVersion: 1, html: "<h1>Exact R1</h1>" },
      },
    }),
    history: async () => ({
      status: "ok",
      projectId: CP,
      revisionId: CR1,
      draftVersion: 1,
      revisions: [{ revisionId: CR1, createdAt: NOW }],
    }),
    save: async (input) => {
      saveInputs.push(input);
      return { status: "confirmed", revisionId: CR3, draftVersion: input.draftVersion + 1 };
    },
    check: async () => ({ status: "no_pending_operation" }),
  };
  const ports = {
    getIdentity: () => identity,
    refresh: async () => identity,
    refreshState: () => null,
    readCreationPending: async () => ({ status: "none" }),
    currentBuffer: () => null,
  };
  const doc = fakeDoc();
  const m = createStudioMount({
    document: doc,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    now: () => NOW,
    events: new El("window", doc),
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    captureClient: async () => ({
      client,
      contextIsCurrent: () => identity !== null,
      close: async () => {},
    }),
    verifiedWorkspacePorts: ports,
    getDraftHtml: () => html,
    setDraftHtml: (value, project) => {
      html = value;
      painted.push([value, project]);
    },
  });
  return {
    m,
    saveInputs,
    painted,
    getHtml: () => html,
    setHtml: (v) => {
      html = v;
    },
    setIdentity: (v) => {
      identity = v;
    },
    getIdentity: () => identity,
  };
}

async function opened() {
  const h = harness();
  assert.equal((await h.m.refreshIdentity()).accepted, true);
  assert.equal((await h.m.refreshProjects()).action, "accept");
  assert.equal((await h.m.open({ projectId: CP })).action, "opened");
  assert.equal(h.getHtml(), "<h1>Exact R1</h1>");
  return h;
}

const applyReceipt = (over = {}) => ({
  projectId: CP,
  accountRef: REF_A,
  baseRevisionId: CR1,
  baseDraftVersion: 1,
  revisionId: CR2,
  draftVersion: 2,
  html: "<h1>Exact R2</h1>",
  ...over,
});

test("readCanonicalHead fencing: owner, epoch, expiry and sign-out", async () => {
  const h = await opened();
  const head = { projectId: CP, revisionId: CR1, draftVersion: 1, accountRef: REF_A };
  assert.deepEqual(h.m.readCanonicalHead(), head);
  assert.equal(h.m.readCanonicalEditorOwner().accountRef, REF_A);
  assert.equal(h.m.readCanonicalEditorOwner().epoch, 7);

  const identity = h.getIdentity();
  for (const mutated of [
    { ...identity, accountRef: REF_B },
    { ...identity, epoch: 8 },
    { ...identity, expiresAt: identity.expiresAt + 1 },
    null,
  ]) {
    h.setIdentity(mutated);
    assert.equal(h.m.readCanonicalHead(), null, JSON.stringify(mutated));
    assert.equal(h.m.readCanonicalEditorOwner(), null);
    // The port shares the fence: no advance under a moved identity.
    assert.equal(h.m.advanceCanonicalHeadFromSectionReceipt(applyReceipt()).action, "blocked");
  }
  h.setIdentity(identity);
  assert.deepEqual(h.m.readCanonicalHead(), head);
});

test("Apply receipt advances head + write base; later Save CASes on it; Undo advances again", async () => {
  const h = await opened();
  const r = h.m.advanceCanonicalHeadFromSectionReceipt(applyReceipt());
  assert.equal(r.action, "accept");
  assert.deepEqual(h.m.readCanonicalHead(), {
    projectId: CP,
    revisionId: CR2,
    draftVersion: 2,
    accountRef: REF_A,
  });
  assert.equal(h.getHtml(), "<h1>Exact R2</h1>");
  assert.deepEqual(h.m.canonicalAdapter.head(CP), { revisionId: CR2, draftVersion: 2 });

  // Whole-draft edit + Save now dispatches against CR2/2, not CR1/1.
  h.setHtml("<h1>Exact R2 edited</h1>");
  h.m.edit();
  assert.equal((await h.m.save()).kind, "saved");
  assert.deepEqual(h.saveInputs.at(-1), {
    projectId: CP,
    baseRevisionId: CR2,
    draftVersion: 2,
    html: "<h1>Exact R2 edited</h1>",
  });
  assert.deepEqual(h.m.readCanonicalHead(), {
    projectId: CP,
    revisionId: CR3,
    draftVersion: 3,
    accountRef: REF_A,
  });

  // Undo receipt: parent revision pointer, version still base + 1.
  const undo = h.m.advanceCanonicalHeadFromSectionReceipt({
    projectId: CP,
    accountRef: REF_A,
    baseRevisionId: CR3,
    baseDraftVersion: 3,
    revisionId: CR2,
    draftVersion: 4,
    html: "<h1>Exact R2</h1>",
  });
  assert.equal(undo.action, "accept");
  assert.deepEqual(h.m.readCanonicalHead(), {
    projectId: CP,
    revisionId: CR2,
    draftVersion: 4,
    accountRef: REF_A,
  });
  assert.equal(h.getHtml(), "<h1>Exact R2</h1>");
  // Replay of the same receipt is stale and changes nothing.
  assert.equal(
    h.m.advanceCanonicalHeadFromSectionReceipt({
      projectId: CP,
      accountRef: REF_A,
      baseRevisionId: CR3,
      baseDraftVersion: 3,
      revisionId: CR2,
      draftVersion: 4,
      html: "<h1>Exact R2</h1>",
    }).action,
    "blocked",
  );
  assert.equal(h.m.readCanonicalHead().draftVersion, 4);
});

test("mismatched receipts never advance: project, account, base, version, shape", async () => {
  const h = await opened();
  const before = h.painted.length;
  for (const bad of [
    applyReceipt({ projectId: OTHER }),
    applyReceipt({ accountRef: REF_B }),
    applyReceipt({ baseRevisionId: CR2 }),
    applyReceipt({ baseDraftVersion: 2, draftVersion: 3 }),
    applyReceipt({ draftVersion: 3 }),
    applyReceipt({ revisionId: CR1 }),
    applyReceipt({ html: "" }),
    applyReceipt({ html: undefined }),
    { ...applyReceipt(), extra: true },
    null,
    "receipt",
  ]) {
    assert.equal(
      h.m.advanceCanonicalHeadFromSectionReceipt(bad).action,
      "blocked",
      JSON.stringify(bad),
    );
  }
  assert.deepEqual(h.m.readCanonicalHead(), {
    projectId: CP,
    revisionId: CR1,
    draftVersion: 1,
    accountRef: REF_A,
  });
  assert.equal(h.getHtml(), "<h1>Exact R1</h1>");
  assert.equal(h.painted.length, before);
  // Adapter-level fence agrees: stale base is refused there too.
  assert.equal(
    h.m.canonicalAdapter.advanceHeadFromSectionReceipt({
      projectId: CP,
      baseRevisionId: CR2,
      baseDraftVersion: 2,
      revisionId: CR3,
      draftVersion: 3,
    }).reason,
    "stale_head",
  );
});

test("dirty whole-draft edits block the advance (never clobbered)", async () => {
  const h = await opened();
  h.setHtml("<h1>Unsaved whole-draft edit</h1>");
  h.m.edit();
  const r = h.m.advanceCanonicalHeadFromSectionReceipt(applyReceipt());
  assert.equal(r.action, "blocked");
  assert.equal(r.reason, "unsaved_whole_draft_edits");
  assert.equal(h.m.readCanonicalHead().revisionId, CR1);
  assert.equal(h.getHtml(), "<h1>Unsaved whole-draft edit</h1>");
});

test("sign-out clears the head; a late receipt cannot advance it", async () => {
  const h = await opened();
  assert.equal(h.m.advanceCanonicalHeadFromSectionReceipt(applyReceipt()).action, "accept");
  h.setIdentity(null);
  h.m.invalidateCanonicalIdentity();
  assert.equal(h.m.readCanonicalHead(), null);
  const late = h.m.advanceCanonicalHeadFromSectionReceipt({
    projectId: CP,
    accountRef: REF_A,
    baseRevisionId: CR2,
    baseDraftVersion: 2,
    revisionId: CR3,
    draftVersion: 3,
    html: "<h1>Exact R3</h1>",
  });
  assert.equal(late.action, "blocked");
  assert.equal(h.m.readCanonicalHead(), null);
});
