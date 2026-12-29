// Kevin (Muse) #69 Studio host wiring — synthetic tests, 2026-12-28.
// Fake DOM + fake HTTP implementing the #244 section routes (fixture
// backend) and the section-config signal. No real browser, network,
// inference or production data; Job's mounted 1440/390 journey is
// still owed before any switch-on.
import test from "node:test";
import assert from "node:assert/strict";
import { createSectionStudioHost } from "../public/section-studio-host.mjs";
import { loadSectionEditingFlag } from "../public/studio-section-config-client.mjs";
import { createFixtureBackend, fixtureSections } from "./section-editor-fixture.mjs";

const ACCOUNT = `w1_${"a".repeat(43)}`;
const ACCOUNT2 = `w1_${"b".repeat(43)}`;

class El {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.hidden = false;
    this._html = "";
    this.listeners = new Map();
    this.parentNode = null;
  }
  set innerHTML(v) {
    this._html = v;
  }
  get innerHTML() {
    return this._html;
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (this.parentNode)
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type, fn) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn),
    );
  }
  dispatch(type, event) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  querySelector() {
    return null;
  }
  focus() {}
}

function makeDoc() {
  const panel = new El("div");
  panel.id = "sectionsPanel";
  panel.hidden = true;
  const legacyH = new El("h3");
  const legacyOl = new El("ol");
  panel.appendChild(legacyH);
  panel.appendChild(legacyOl);
  const preview = { srcdoc: "" };
  const byId = { sectionsPanel: panel, preview };
  return {
    panel,
    legacyH,
    legacyOl,
    preview,
    document: {
      getElementById: (id) => byId[id] ?? null,
      createElement: (tag) => new El(tag),
    },
  };
}

function seededBackend() {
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

function makeFetch({ backend, signal = true }) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === "/api/studio/section-config") {
      if (signal === "404") return new Response("nope", { status: 404 });
      return new Response(JSON.stringify({ sectionEditingEnabled: signal }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    const m = /^\/api\/projects\/([^/]+)\/(.+)$/.exec(url);
    assert.ok(m, `unexpected url ${url}`);
    const res = backend.handle({
      method: init.method,
      path: m[2],
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    return {
      status: res.status,
      redirected: false,
      text: async () => JSON.stringify(res.body),
    };
  };
  return { fetchFn, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("signal off / absent: legacy outline untouched, zero section calls", async () => {
  for (const signal of [false, "404"]) {
    const { backend, revisionId, draftVersion } = seededBackend();
    const dom = makeDoc();
    const { fetchFn, calls } = makeFetch({ backend, signal });
    const host = createSectionStudioHost({
      document: dom.document,
      fetchFn,
      getHead: () => ({ projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT }),
      getAccountRef: () => ACCOUNT,
    });
    const r = await host.sync();
    assert.equal(r.mounted, false);
    assert.equal(dom.legacyH.hidden, false);
    assert.equal(dom.panel.children.length, 2);
    assert.equal(calls.filter((c) => c.url.startsWith("/api/projects/")).length, 0);
    host.dispose();
  }
});

test("signal on + verified head: mounts in #sectionsPanel, loads revision, preview routes", async () => {
  const { backend, revisionId, draftVersion } = seededBackend();
  const dom = makeDoc();
  dom.panel.hidden = false; // Sections tab visible
  const { fetchFn, calls } = makeFetch({ backend, signal: true });
  let head = { projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT };
  const advances = [];
  const host = createSectionStudioHost({
    document: dom.document,
    fetchFn,
    getHead: () => head,
    getAccountRef: () => ACCOUNT,
    onHeadAdvance: (receipt) => {
      advances.push(receipt);
      head = {
        projectId: receipt.projectId,
        revisionId: receipt.revisionId,
        draftVersion: receipt.draftVersion,
        accountRef: receipt.accountRef,
      };
      return { action: "accept" };
    },
  });
  const r = await host.sync();
  assert.equal(r.mounted, true);
  assert.equal(r.state, "browsing");
  assert.equal(dom.legacyH.hidden, true);
  assert.equal(dom.legacyOl.hidden, true);
  const container = dom.panel.children.find((c) => c.id === "sectionEditorHost");
  assert.ok(container);
  const [shell, panelRoot] = container.children;
  assert.match(shell.innerHTML, /Tap-to-edit isn't available yet/);
  assert.match(shell.innerHTML, /role="listbox"/);
  assert.match(panelRoot.innerHTML, /Edit a section/);
  assert.match(panelRoot.innerHTML, /Old heading/);
  assert.match(dom.preview.srcdoc, /Old heading/);
  const load = calls.find((c) => c.url.includes("/revisions/"));
  assert.equal(load.init.headers["X-Liveward-Account-Ref"], ACCOUNT);
  assert.equal(load.init.headers["X-Liveward-Mutation"], undefined);

  // Type a new heading, Preview (candidate, unsaved), Apply (saved).
  panelRoot.dispatch("input", {
    target: { dataset: { sectionTitle: "" }, value: "New heading" },
  });
  const click = (action) =>
    panelRoot.dispatch("click", {
      target: {
        closest: (sel) =>
          sel === "[data-section-action]" ? { dataset: { sectionAction: action } } : null,
      },
    });
  click("preview");
  await tick();
  await tick();
  assert.equal(host.host.session.state, "previewing");
  assert.match(dom.preview.srcdoc, /New heading/);
  assert.match(panelRoot.innerHTML, /not saved yet/);
  assert.equal(advances.length, 0); // Preview never advances the head
  click("cancel");
  await tick();
  await tick();
  assert.equal(advances.length, 0); // Cancel never advances the head
  // Cancel cleared the typed edit; type and preview again, then Apply.
  panelRoot.dispatch("input", {
    target: { dataset: { sectionTitle: "" }, value: "New heading" },
  });
  click("preview");
  await tick();
  await tick();
  assert.equal(host.host.session.state, "previewing");
  click("apply");
  await tick();
  await tick();
  assert.equal(host.host.session.state, "applied");
  assert.match(panelRoot.innerHTML, /Saved · version 2/);
  const apply = calls.find((c) => c.url.endsWith("/draft/section"));
  assert.equal(apply.init.headers["X-Liveward-Mutation"], "1");
  assert.equal(apply.init.headers["X-Liveward-Account-Ref"], ACCOUNT);
  // Apply receipt forwarded exactly once, bound to the loaded head.
  assert.equal(advances.length, 1);
  assert.equal(advances[0].projectId, "p1");
  assert.equal(advances[0].accountRef, ACCOUNT);
  assert.equal(advances[0].baseRevisionId, revisionId);
  assert.equal(advances[0].baseDraftVersion, draftVersion);
  assert.equal(advances[0].draftVersion, draftVersion + 1);
  assert.notEqual(advances[0].revisionId, revisionId);
  assert.match(advances[0].html, /New heading/);
  // Sync against the advanced head does not reload the revision.
  const revisionReads = calls.filter((c) => c.url.includes("/revisions/")).length;
  assert.equal((await host.sync()).mounted, true);
  assert.equal(calls.filter((c) => c.url.includes("/revisions/")).length, revisionReads);
  // Undo forwards its receipt against the advanced base.
  click("undo");
  await tick();
  await tick();
  assert.equal(host.host.session.state, "undone");
  assert.equal(advances.length, 2);
  assert.equal(advances[1].baseRevisionId, advances[0].revisionId);
  assert.equal(advances[1].baseDraftVersion, draftVersion + 1);
  assert.equal(advances[1].revisionId, revisionId);
  assert.equal(advances[1].draftVersion, draftVersion + 2);
  assert.match(advances[1].html, /Old heading/);
  host.dispose();
  assert.equal(dom.legacyH.hidden, false);
  assert.equal(dom.panel.children.length, 2);
});

test("head port rejection leaves head stale with reopen guidance; sign-out forwards nothing", async () => {
  const { backend, revisionId, draftVersion } = seededBackend();
  const dom = makeDoc();
  dom.panel.hidden = false;
  const { fetchFn, calls } = makeFetch({ backend, signal: true });
  let head = { projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT };
  let account = ACCOUNT;
  const advances = [];
  const announcements = [];
  const host = createSectionStudioHost({
    document: dom.document,
    fetchFn,
    getHead: () => head,
    getAccountRef: () => account,
    onAnnouncement: (m) => announcements.push(m),
    onHeadAdvance: (receipt) => {
      advances.push(receipt);
      return { action: "blocked", reason: "unsaved_whole_draft_edits" };
    },
  });
  await host.sync();
  const container = dom.panel.children.find((c) => c.id === "sectionEditorHost");
  const panelRoot = container.children[1];
  const click = (action) =>
    panelRoot.dispatch("click", {
      target: {
        closest: (sel) =>
          sel === "[data-section-action]" ? { dataset: { sectionAction: action } } : null,
      },
    });
  panelRoot.dispatch("input", {
    target: { dataset: { sectionTitle: "" }, value: "New heading" },
  });
  click("preview");
  await tick();
  await tick();
  click("apply");
  await tick();
  await tick();
  assert.equal(host.host.session.state, "applied");
  assert.equal(advances.length, 1);
  assert.equal(head.revisionId, revisionId); // stale until reopen
  assert.ok(announcements.some((m) => /Reopen the site/.test(m)));
  // Sign-out tears down; nothing further is forwarded afterwards.
  head = null;
  account = null;
  assert.equal((await host.sync()).mounted, false);
  click("undo");
  await tick();
  await tick();
  assert.equal(advances.length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith("/draft/undo")).length, 0);
  host.dispose();
});

test("sign-out / head loss tears down and restores legacy; account switch rechecks signal", async () => {
  const { backend, revisionId, draftVersion } = seededBackend();
  const dom = makeDoc();
  const { fetchFn, calls } = makeFetch({ backend, signal: true });
  let head = { projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT };
  let account = ACCOUNT;
  const host = createSectionStudioHost({
    document: dom.document,
    fetchFn,
    getHead: () => head,
    getAccountRef: () => account,
  });
  await host.sync();
  assert.equal(host.mounted, true);
  head = null;
  account = null;
  const r = await host.sync();
  assert.equal(r.mounted, false);
  assert.equal(dom.legacyH.hidden, false);
  assert.equal(dom.panel.children.length, 2);
  // Same project under a different account: signal asked again, and
  // the editor rebinds instead of reusing the previous account host.
  account = ACCOUNT2;
  head = { projectId: "p1", revisionId, draftVersion, accountRef: ACCOUNT2 };
  const before = calls.filter((c) => c.url === "/api/studio/section-config").length;
  await host.sync();
  assert.equal(host.mounted, true);
  assert.ok(calls.filter((c) => c.url === "/api/studio/section-config").length > before);
  host.dispose();
});

test("section-config client is strict: only canonical true enables", async () => {
  const mk =
    (body, headers = {}) =>
    async () =>
      new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
      });
  const load = (fetchFn) => loadSectionEditingFlag({ fetchFn, workspaceMounted: true });
  assert.equal(await load(mk('{"sectionEditingEnabled":true}')), true);
  assert.equal(await load(mk('{"sectionEditingEnabled":false}')), false);
  assert.equal(await load(mk('{"sectionEditingEnabled":true,"x":1}')), false);
  assert.equal(await load(mk('{"workspaceMountEnabled":true}')), false);
  assert.equal(
    await load(mk('{"sectionEditingEnabled":true}', { "Content-Type": "text/html" })),
    false,
  );
  assert.equal(
    await loadSectionEditingFlag({
      fetchFn: mk('{"sectionEditingEnabled":true}'),
      workspaceMounted: false,
    }),
    false,
  );
});
