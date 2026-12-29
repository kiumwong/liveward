import test from "node:test";
import assert from "node:assert/strict";
import { createStudioMount } from "../public/workspace-mount.mjs";
import { createDashboardV8Card } from "../public/workspace-dashboard-v8.mjs";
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
  assert.match(a.card.textContent, /Saved CafePrivate draftOpen draft/);
  assert.equal(a.open.dataset.projectId, projectId);
  assert.equal(a.card.children[0].children[0].className, "lw-v8-project-placeholder");
  a.open.click();
  const b = createDashboardV8Card({
    document,
    project: empty,
    badge: null,
    onOpen: (p) => opened.push(p.projectId),
  });
  assert.match(b.card.textContent, /No saved draft yetOpen website/);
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
          { id: projectId, title: "Cafe", inputVersion: 1, revisionId },
          { id: emptyId, title: "Empty", inputVersion: 1, revisionId: null },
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
  assert.equal(subtitle.textContent, "Pick up where you left off.");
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
  const open = findText(root, "Open draft");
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
