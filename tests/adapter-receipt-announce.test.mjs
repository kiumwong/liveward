// Adapter fold-in + receipt-rebase + announce-loop regressions (Dec 21).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";
import { receiptRebase } from "../public/workspace-session.mjs";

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

const REF_A = "w1_" + "a".repeat(43);
const NOW = 1_700_000_000_000;
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });

test("receiptRebase: dirty newer edits + older dispatch epoch rebases, stays dirty", () => {
  const session = {
    identity: {
      epoch: 5,
      accountRef: REF_A,
      keyId: "k1",
      expiresAt: NOW + 3600e3,
      status: "active",
    },
    autosave: {
      projectId: "p-a",
      baseRevision: 4,
      epoch: 5,
      status: "dirty",
      seq: 2,
      inFlight: null,
      pending: { snapshot: "draft:new" },
      conflictRevision: null,
      lastError: null,
    },
  };
  const r = receiptRebase(
    session,
    { projectId: "p-a", seq: 2, epoch: 3, revision: 5, hasNewerEdits: true, accountRef: REF_A },
    NOW,
  );
  assert.equal(r.action, "rebased");
  assert.equal(r.session.autosave.baseRevision, 5);
  assert.equal(r.session.autosave.status, "dirty");
  // Wrong account / future epoch / dirty without newer edits: blocked.
  assert.equal(
    receiptRebase(
      session,
      {
        projectId: "p-a",
        seq: 2,
        epoch: 3,
        revision: 5,
        hasNewerEdits: true,
        accountRef: "w1_" + "b".repeat(43),
      },
      NOW,
    ).action,
    "blocked",
  );
  assert.equal(
    receiptRebase(
      session,
      { projectId: "p-a", seq: 2, epoch: 9, revision: 5, hasNewerEdits: true, accountRef: REF_A },
      NOW,
    ).action,
    "blocked",
  );
  assert.equal(
    receiptRebase(
      session,
      { projectId: "p-a", seq: 2, epoch: 3, revision: 5, hasNewerEdits: false, accountRef: REF_A },
      NOW,
    ).action,
    "blocked",
  );
});

test("announce loop guard: duplicate hints cause no identity reads; announce once per epoch", async () => {
  let identityReads = 0;
  const identity = { epoch: 1, accountRef: REF_A, keyId: "k1", expiresAt: NOW + 3600e3 };
  const fetchFn = async (url) => {
    if (url === "/api/workspace/account-binding") {
      identityReads++;
      return json(200, { ...identity });
    }
    return json(200, { epoch: 1, accountRef: REF_A, projects: [] });
  };
  const posts = [];
  const chan = {
    postMessage: (m) => posts.push(m),
    addEventListener: (t, fn) => {
      chan.onmsg = fn;
    },
  };
  const evListeners = {};
  const events = {
    addEventListener: (t, fn) => {
      evListeners[t] = fn;
    },
  };
  const storeData = {};
  const storage = {
    getItem: (k) => storeData[k] ?? null,
    setItem: (k, v) => {
      storeData[k] = v;
    },
    removeItem: (k) => delete storeData[k],
  };
  const m = createStudioMount({
    document: fakeDoc(),
    fetchFn,
    events,
    storage,
    channel: chan,
    flags: { WORKSPACE_MOUNT_ENABLED: "true" },
    now: () => NOW,
    autosaveMs: 60000,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  await m.refreshIdentity();
  await m.refreshIdentity(); // same epoch: no second announce
  assert.equal(posts.filter((p) => p.type === "identity").length, 1);
  const readsBefore = identityReads;
  for (let i = 0; i < 50; i++) {
    chan.onmsg({ data: { type: "identity", epoch: 1 } });
    evListeners.storage({ key: "liveward:identity-epoch", newValue: "1" });
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(identityReads, readsBefore); // bounded: zero extra reads
  // Concurrent refreshes coalesce to one read.
  await Promise.all([m.refreshIdentity(), m.refreshIdentity(), m.refreshIdentity()]);
  assert.equal(identityReads, readsBefore + 1);
});

test("canonical adapter exposed, default-off; enabled rename fails closed sending nothing", async () => {
  let fetches = 0;
  const fetchFn = async () => {
    fetches++;
    return json(200, {});
  };
  const off = createStudioMount({
    document: fakeDoc(),
    fetchFn,
    storage: null,
    channel: null,
    flags: { WORKSPACE_MOUNT_ENABLED: "true" },
    now: () => NOW,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  assert.equal(off.canonicalAdapter.enabled, false);
  const on = createStudioMount({
    document: fakeDoc(),
    fetchFn,
    storage: null,
    channel: null,
    flags: { WORKSPACE_MOUNT_ENABLED: "true", CANONICAL_CLIENT_ENABLED: "true" },
    now: () => NOW,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  assert.equal(on.canonicalAdapter.enabled, true);
  const before = fetches;
  assert.equal(
    (await on.renameProject({ projectId: "p-a", title: "A" }, "B")).reason,
    "unsupported_rename",
  );
  assert.equal((await on.deleteProject({ projectId: "p-a" })).reason, "unsupported_delete");
  assert.equal((await on.restoreRevision(1, { confirmed: true })).reason, "unsupported_restore");
  assert.equal(fetches, before);
});

import { localizedResetCopy } from "../public/wire/quota-wire.mjs";

test("quota reset copy: midnight-UTC label only when true, date included", () => {
  assert.match(localizedResetCopy("2026-12-22T00:00:00Z", "America/New_York"), /\(midnight UTC\)/);
  const nonMidnight = localizedResetCopy("2026-12-22T16:04:00Z", "America/New_York");
  assert.doesNotMatch(nonMidnight, /midnight UTC/);
  assert.match(nonMidnight, /Dec 22/);
});

test("expiry loop guard: expired identity does not queue unbounded re-reads", async () => {
  let identityReads = 0;
  let epoch = 0;
  const fetchFn = async (url) => {
    if (url === "/api/workspace/account-binding") {
      identityReads++;
      epoch++;
      return json(200, { epoch, accountRef: REF_A, keyId: "k1", expiresAt: NOW - 1000 });
    }
    return json(200, { epoch, accountRef: REF_A, projects: [] });
  };
  const timers = [];
  const m = createStudioMount({
    document: fakeDoc(),
    fetchFn,
    storage: null,
    channel: null,
    flags: { WORKSPACE_MOUNT_ENABLED: "true" },
    now: () => NOW,
    timers: {
      setTimeout: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimeout: () => {},
    },
  });
  await m.refreshIdentity();
  const readsAfterFirst = identityReads;
  // Repeated renders/refreshes at the same instant must not queue
  // more than the single backoff-gated expiry re-read.
  for (let i = 0; i < 20; i++) m.dashboard();
  assert.ok(timers.filter((t) => t.ms === 0).length <= 1);
  assert.equal(identityReads, readsAfterFirst);
});
