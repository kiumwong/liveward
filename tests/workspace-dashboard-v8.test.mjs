import test from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";
import {
  createDashboardV8Card,
  savedCardPreview,
  savedPreviewBitmap,
} from "../public/workspace-dashboard-v8.mjs";
import { fakeDoc, findText } from "./fixtures/restore-mount-dom.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const revisionId = "22222222-2222-4222-8222-222222222222";
const emptyId = "33333333-3333-4333-8333-333333333333";
const html = "<html><body>Exact saved draft</body></html>";
const now = Date.now();

test("V8 row shows a truthful saved/empty state and calls existing open with the selected ID only", () => {
  const document = fakeDoc(),
    opened = [];
  const saved = { projectId, title: "Saved Cafe", revisionId };
  const empty = { projectId: emptyId, title: "Empty project", revisionId: null };
  const a = createDashboardV8Card({
    document,
    project: saved,
    badge: null,
    onOpen: (p) => opened.push(p.projectId),
  });
  assert.match(
    a.card.textContent,
    /Publication status unavailableSaved CafeSaved websiteEdit website/,
  );
  assert.equal(a.open.dataset.projectId, projectId);
  assert.equal(a.card.children[0].children[0].className, "lw-v8-project-placeholder");
  a.open.click();
  const b = createDashboardV8Card({
    document,
    project: empty,
    badge: null,
    onOpen: (p) => opened.push(p.projectId),
  });
  assert.match(b.card.textContent, /Idea only · Not saved yetContinue idea/);
  b.open.click();
  assert.deepEqual(opened, [projectId, emptyId]);
  const unsaved = createDashboardV8Card({
    document,
    project: saved,
    badge: "Unsaved changes",
    onOpen: () => {},
  });
  assert.match(unsaved.card.textContent, /Unsaved changes/);
  assert.doesNotMatch(unsaved.card.textContent, /Private draft/);
});

test("actual V8 workspace mount uses one heading and explicit Home CTA, then opens the exact saved draft", async () => {
  const document = fakeDoc();
  const listeners = new Map();
  document.addEventListener = (type, fn) => listeners.set(type, fn);
  const home = document.createElement("button");
  home.id = "homeButton";
  let homeClicks = 0;
  home.onclick = () => {
    homeClicks++;
  };
  document.getElementById = (id) =>
    id === "homeButton" ? home : document.main.querySelector("#" + id);
  let identity = { accountRef: "w1_" + "a".repeat(43), epoch: 1, expiresAt: now + 3600000 };
  const readIdentity = () => identity;
  let draft = "",
    opened = 0,
    listReads = 0,
    creations = 0;
  const client = {
    list: async () => {
      listReads++;
      return {
        status: "ok",
        projects: [
          {
            id: projectId,
            title: "Cafe",
            inputVersion: 1,
            revisionId,
            publicationState: "published",
          },
          {
            id: emptyId,
            title: "A new idea",
            inputVersion: 1,
            revisionId: null,
            publicationState: "private",
          },
        ],
      };
    },
    reopen: async (id) => {
      opened++;
      assert.equal(id, projectId);
      return {
        status: "ok",
        project: {
          id: projectId,
          title: "Cafe",
          revisionId,
          draftVersion: 1,
          revision: { id: "rev-" + revisionId, documentContractVersion: 1, html },
        },
      };
    },
    createProject: async () => {
      creations++;
      throw Error("Unexpected create");
    },
  };
  const mount = createStudioMount({
    document,
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    now: () => now,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    events: document.createElement("window"),
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    captureClient: async () => ({
      client,
      contextIsCurrent: () => identity !== null,
      close: async () => {},
    }),
    verifiedWorkspacePorts: {
      getIdentity: readIdentity,
      refresh: async () => readIdentity(),
      refreshState: () => null,
      readCreationPending: async () => ({ status: "none" }),
      currentBuffer: () => null,
    },
    getDraftHtml: () => draft,
    setDraftHtml: (html) => {
      draft = html;
    },
    dashboardV8Enabled: true,
  });
  assert.equal((await mount.refreshIdentity()).accepted, true);
  listeners.get("liveward:stage")({ detail: "projects" });
  await mount.refreshProjects();
  const root = document.getElementById("workspaceMount");
  const heading = document.getElementById("workspaceMountTitle");
  const subtitle = document.getElementById("workspaceV8Subtitle");
  const create = document.getElementById("workspaceV8Create");
  assert.equal(heading.tagName, "DIV");
  assert.equal(heading.textContent, "My websites");
  assert.equal(subtitle.textContent, "Continue editing, review changes or check your inbox.");
  assert.equal(root.dataset.v8Dashboard, "true");
  assert.equal(create.hidden, false);
  // No direct creation mutation, only existing Home navigation.
  create.click();
  assert.equal(homeClicks, 1);
  assert.equal(creations, 0);
  assert.equal(document.main.querySelector("#workspaceCreateBox").hidden, true);
  assert.ok(listReads > 0);
  const search = document.getElementById("lw-workspace-project-search");
  const list = document.getElementById("workspaceProjectList");
  search.value = "Cafe";
  for (const listener of search.listeners.input ?? []) listener();
  assert.equal(list.children.filter((card) => !card.hidden).length, 1);
  assert.match(list.children.find((card) => !card.hidden).textContent, /Cafe/);
  search.value = "";
  for (const listener of search.listeners.input ?? []) listener();
  assert.equal(list.children.filter((card) => !card.hidden).length, 2);
  const filter = document.getElementById("workspaceV8Filter");
  const sort = document.getElementById("workspaceV8Sort");
  const firstCard = list.children[0];
  const secondCard = list.children[1];
  filter.value = "private";
  for (const fn of filter.listeners.change ?? []) fn();
  assert.equal(firstCard.hidden, true);
  assert.equal(secondCard.hidden, false);
  search.value = "Cafe";
  for (const fn of search.listeners.input ?? []) fn();
  assert.equal(document.getElementById("workspaceV8Empty").hidden, false);
  document.getElementById("workspaceV8Empty").children[2].click();
  assert.equal(filter.value, "");
  assert.equal(search.value, "");
  assert.equal(document.getElementById("workspaceV8Empty").hidden, true);
  sort.value = "az";
  for (const fn of sort.listeners.change ?? []) fn();
  assert.equal(list.children[0], secondCard);
  sort.value = "recent";
  for (const fn of sort.listeners.change ?? []) fn();
  assert.equal(list.children[0], firstCard);
  const open = findText(root, "Edit website");
  assert.ok(open);
  open.click();
  const until = Date.now() + 1000;
  while (draft !== html) {
    assert.ok(Date.now() < until);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(opened, 1);
  assert.equal(mount.readCanonicalHead().revisionId, revisionId);
  listeners.get("liveward:stage")({ detail: "editor" });
  assert.equal(document.getElementById("workspaceProjectList").hidden, true);
  assert.equal(create.hidden, true);
  assert.equal(heading.textContent, "Your websites");
  identity = null;
  await mount.refreshIdentity();
  assert.equal(document.getElementById("workspaceProjectList").hidden, true);
});

// Inert-template fixture models parsed DOM nodes, not actual browser parsing.
const txt = (textContent) => ({ nodeType: 3, textContent });
const element = (localName, attrs = {}, childNodes = [], textContent = "") => ({
  nodeType: 1,
  localName,
  namespaceURI: "http://www.w3.org/1999/xhtml",
  textContent,
  childNodes,
  getAttribute: (name) => attrs[name] ?? null,
});
function installPreviewTemplate(doc, children, title = "Site title") {
  const create = doc.createElement;
  doc.createElement = (tag) =>
    tag === "template"
      ? {
          content: {
            childNodes: children,
            querySelector: (sel) =>
              sel === "title"
                ? { textContent: title, namespaceURI: "http://www.w3.org/1999/xhtml" }
                : null,
          },
        }
      : create(tag);
}

test("saved thumbnail reconstructs an inert subset with no external URLs or active elements", () => {
  const doc = fakeDoc();
  installPreviewTemplate(doc, [
    element("script", { src: "https://script.invalid" }),
    element("meta", { "http-equiv": "refresh", content: "0;url=https://redirect.invalid" }),
    element("iframe", { src: "https://frame.invalid" }),
    element(
      "h1",
      { onclick: "alert(1)", class: "hero", style: "background:url(https://inline.invalid)" },
      [txt("Real <title>")],
    ),
    element("a", { href: "https://link.invalid", ping: "https://ping.invalid" }, [txt("Go")]),
    element("img", { src: "https://image.invalid", srcset: "https://other.invalid" }),
    element("img", { src: "data:image/png;base64,iVBORw0KGgo=", alt: "Thumbnail" }),
    element("style", {}, [], "body { color: red } </style><script>bad</script>"),
  ]);
  const built = savedCardPreview(doc, "<html>synthetic parsed source</html>");
  assert.equal(built.title, "Site title");
  assert.match(built.srcdoc, /default-src 'none'; script-src 'none'/);
  assert.match(built.srcdoc, /<h1 class="hero">Real &lt;title&gt;<\/h1>/);
  assert.match(built.srcdoc, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(built.srcdoc, /body \{ color: red \}/);
  assert.doesNotMatch(
    built.srcdoc,
    /https:\/\/|<script|<iframe|onclick=|href=|srcset=|http-equiv="refresh"/,
  );
});

test("preview reads one selected saved project only; no empty preview or stale response paint", async () => {
  const document = fakeDoc();
  installPreviewTemplate(document, [element("h1", {}, [txt("Exact website")])], "Exact website");
  let reads = 0,
    valid = true;
  const onPreview = async (project) => {
    reads++;
    assert.equal(project.revisionId, revisionId);
    return { html, isCurrent: () => valid };
  };
  const saved = createDashboardV8Card({
    document,
    project: { projectId, title: "Prompt", revisionId },
    onOpen: () => {},
    onPreview,
  });
  const empty = createDashboardV8Card({
    document,
    project: { projectId: emptyId, title: "Idea", revisionId: null },
    onOpen: () => {},
    onPreview,
  });
  assert.equal(reads, 0);
  assert.equal(findText(empty.card, "Preview"), undefined);
  findText(saved.card, "Preview").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reads, 1);
  assert.match(saved.card.textContent, /Exact website/);
  assert.match(saved.card.textContent, /Simplified site preview/);
  assert.equal(saved.card.children[0].children[0].children[0].tagName, "IFRAME");
  assert.match(saved.card.children[0].children[0].children[0].srcdoc, /Exact website/);
  valid = false;
  const stale = createDashboardV8Card({
    document,
    project: { projectId, title: "Prompt", revisionId },
    onOpen: () => {},
    onPreview,
  });
  findText(stale.card, "Preview").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reads, 2);
  assert.match(stale.card.textContent, /Retry preview.*Prompt/);
  assert.doesNotMatch(stale.card.textContent, /Exact website/);
});

test("bounded bitmap data requires matching raster signature; SVG, HTML, mismatch and oversize refused", () => {
  for (const src of [
    "data:image/png;base64,iVBORw0KGgo=",
    "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
    "data:image/jpeg;base64,/9j/AA==",
    "data:image/webp;base64,UklGRgAAAABXRUJQ",
  ])
    assert.equal(savedPreviewBitmap(src), true, src);
  for (const src of [
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:text/html;base64,PGgxPg==",
    "data:image/png;base64,PGgxPg==",
    "data:image/png;base64,AAAA",
    "data:image/png;base64," + "A".repeat(128000),
    "https://example.invalid/photo.png",
  ])
    assert.equal(savedPreviewBitmap(src), false);
});

// The native publishing fixture previously selected the first partial match
// for "Cafe". Both actions carry that name; only Open changes editor state.
test("saved and idea-only cards have distinct exact action names independent of DOM order", async () => {
  const document = fakeDoc();
  const create = document.createElement;
  document.createElement = (tag) => {
    const el = create(tag);
    const orig = el.setAttribute.bind(el);
    el.setAttribute = (name, value) => {
      orig(name, value);
      if (name === "aria-label") el.accessibleName = value;
    };
    return el;
  };
  const actions = [];
  const saved = createDashboardV8Card({
    document,
    project: { projectId, title: "Cafe", revisionId },
    onOpen: (project) => actions.push(["open", project.projectId]),
    onPreview: async (project) => {
      actions.push(["preview", project.projectId]);
      return null;
    },
  });
  const buttons = (root) => [
    ...(root.tagName === "BUTTON" ? [root] : []),
    ...root.children.flatMap(buttons),
  ];
  const cafeMatches = buttons(saved.card).filter((button) =>
    button.accessibleName.includes("Cafe"),
  );
  assert.deepEqual(
    cafeMatches.map((button) => button.accessibleName),
    ["Preview saved website: Cafe", "Edit website: Cafe"],
  );
  cafeMatches.find((button) => button.accessibleName === "Preview saved website: Cafe").click();
  await Promise.resolve();
  assert.deepEqual(actions, [["preview", projectId]]);
  const exactOpen = cafeMatches.filter((button) => button.accessibleName === "Edit website: Cafe");
  assert.equal(exactOpen.length, 1);
  assert.equal(exactOpen[0].dataset.projectId, projectId);
  exactOpen[0].click();
  assert.deepEqual(actions, [
    ["preview", projectId],
    ["open", projectId],
  ]);
  const empty = createDashboardV8Card({
    document,
    project: { projectId: emptyId, title: "Cafe", revisionId: null },
    onOpen: (project) => actions.push(["open", project.projectId]),
    onPreview: async () => assert.fail("empty project must not preview"),
  });
  const emptyButtons = buttons(empty.card);
  assert.deepEqual(
    emptyButtons.map((button) => button.accessibleName),
    ["Continue idea: Cafe"],
  );
  emptyButtons[0].click();
  assert.deepEqual(actions.at(-1), ["open", emptyId]);
});

test("an identical dashboard refresh preserves a selected preview in flight; newer revision invalidates it", async () => {
  const document = fakeDoc();
  installPreviewTemplate(document, [element("h1", {}, [txt("Exact website")])], "Exact website");
  const events = new Map();
  document.addEventListener = (name, handler) => events.set(name, handler);
  document.getElementById = (id) => document.main.querySelector("#" + id);
  let owner = { accountRef: "w1_" + "a".repeat(43), epoch: 1, expiresAt: now + 3600000 };
  let listedRevision = revisionId;
  let release;
  let started = 0;
  const client = {
    list: async () => ({
      status: "ok",
      projects: [{ id: projectId, title: "Cafe", inputVersion: 1, revisionId: listedRevision }],
    }),
    reopen: async () => {
      started++;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  };
  const mount = createStudioMount({
    document,
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    now: () => now,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    events: document.createElement("window"),
    storage: null,
    channel: null,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    captureClient: async () => ({ client, contextIsCurrent: () => true, close: async () => {} }),
    verifiedWorkspacePorts: {
      getIdentity: () => owner,
      refresh: async () => owner,
      refreshState: () => null,
      readCreationPending: async () => ({ status: "none" }),
      currentBuffer: () => null,
    },
    getDraftHtml: () => "",
    setDraftHtml: () => assert.fail("preview must never open editor"),
    dashboardV8Enabled: true,
  });
  assert.equal((await mount.refreshIdentity()).accepted, true);
  events.get("liveward:stage")({ detail: "projects" });
  await mount.refreshProjects();
  const list = document.getElementById("workspaceProjectList");
  const first = list.children[0];
  findText(first, "Preview").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(started, 1);
  await mount.refreshProjects();
  assert.ok(list.children[0] === first, "same verified card must not be rebuilt mid-preview");
  release({
    status: "ok",
    project: {
      id: projectId,
      revisionId,
      draftVersion: 1,
      revision: { id: "rev-" + revisionId, documentContractVersion: 1, html },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(first.textContent, /Exact website.*Simplified site preview/);
  assert.equal(mount.readCanonicalHead(), null);
  await mount.refreshProjects();
  assert.ok(list.children[0] === first);
  assert.match(first.textContent, /Exact website.*Simplified site preview/);
  assert.equal(started, 1, "identical refresh must not fetch document again");
  listedRevision = emptyId;
  await mount.refreshProjects();
  const changed = list.children[0];
  assert.notEqual(changed, first);
  findText(changed, "Preview").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(started, 2);
  listedRevision = revisionId;
  await mount.refreshProjects();
  release({
    status: "ok",
    project: {
      id: projectId,
      revisionId: emptyId,
      draftVersion: 2,
      revision: { id: "rev-" + emptyId, documentContractVersion: 1, html },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.doesNotMatch(list.children[0].textContent, /Exact website/);
  assert.match(document.getElementById("workspaceActionNote").textContent, /Choose Preview again/);
  assert.equal(mount.readCanonicalHead(), null);
  // A pending exact preview must also be discarded when the verified
  // owner signs out, with no retained private title or frame.
  findText(list.children[0], "Preview").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(started, 3);
  owner = null;
  await mount.refreshIdentity();
  release({
    status: "ok",
    project: {
      id: projectId,
      revisionId,
      draftVersion: 1,
      revision: { id: "rev-" + revisionId, documentContractVersion: 1, html },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(list.children.length, 0);
  assert.equal(mount.readCanonicalHead(), null);
});
