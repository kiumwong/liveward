// LW58 slice 1 (Kevin) static acceptance: integrated workspace placement,
// dashboard cards + client-side search, Photos tab hosting photo controls.
// Presentation only; no auth/quota/server contract change.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const index = read("public/index.html");
const app = read("public/app.js");
const mount = read("public/workspace-mount.mjs");
const css = read("public/style.css");

test("Photos tab exists with paired panel hosting photo controls", () => {
  assert.match(index, /id="tabPhotos"[^>]*aria-controls="photosPanel"/s);
  const panel = index.slice(index.indexOf('id="photosPanel"'));
  const panelEnd = panel.indexOf('id="sample"');
  const inside = panel.slice(0, panelEnd);
  for (const id of ["imageUpload", "artwork", "insertArtwork", "photoSwap"])
    assert.ok(inside.includes(`id="${id}"`), `${id} inside photosPanel`);
  assert.match(app, /\["Design", "Sections", "Refine", "Photos"\]/);
  assert.match(app, /\$\("tabPhotos"\)\.onclick = \(\) => selectTab\("Photos"\)/);
});

test("workspace mounts before editor, not appended after it", () => {
  assert.match(mount, /insertBefore\(section, editorEl\)/);
  assert.ok(
    mount.indexOf("insertBefore(section, editorEl)") < mount.indexOf("appendChild(section)"),
    "integrated placement is tried before append fallback",
  );
});

test("dashboard cards with client-side search, no refetch in filter", () => {
  assert.match(mount, /lw-workspace-project-search/);
  assert.match(mount, /li\.className = "lw-workspace-card"/);
  const filter = mount.slice(
    mount.indexOf("const applyProjectFilter"),
    mount.indexOf("projectSearchEl?.addEventListener"),
  );
  assert.doesNotMatch(filter, /fetch|await/);
  assert.match(filter, /No websites match your search/);
  assert.match(css, /\.lw-workspace-card\[hidden\]/);
});

test("signed-out gating: private controls hidden, no save-state paint", async () => {
  const { createStudioMount } = await import("../public/workspace-mount.mjs");
  const els = {};
  const mk = (tag) => ({
    tag,
    children: [],
    dataset: {},
    textContent: "",
    innerHTML: "",
    hidden: false,
    setAttribute() {},
    addEventListener() {},
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    querySelector(sel) {
      return (els[sel] ??= mk("div"));
    },
  });
  // Pre-seed a stale search from a previous account/session.
  els["#lw-workspace-project-search"] = { ...mk("input"), value: "cafe" };
  els["#lw-workspace-project-search-status"] = {
    ...mk("p"),
    textContent: "No websites match your search",
  };
  const body = mk("body");
  const doc = { documentElement: mk("html"), body, createElement: mk, querySelector: () => body };
  const m = createStudioMount({
    document: doc,
    fetchFn: async () => ({ ok: false, status: 401, json: async () => null }),
    flags: { workspaceMountEnabled: true },
    quotaState: {
      known: true,
      generateRemaining: 2,
      refineRemaining: 3,
      sharedAttemptsRemaining: 25,
    },
  });
  assert.equal(m.enabled, true);
  await new Promise((r) => setTimeout(r, 20));
  for (const sel of [
    "#workspaceSave",
    "#workspaceHistory",
    "#workspaceHistoryList",
    "#workspaceProjectList",
    "#lw-workspace-project-search",
    "#workspacePublishNote",
    "#workspaceQuotaNote",
  ])
    assert.equal(els[sel].hidden, true, `${sel} hidden while signed out`);
  assert.match(els["#workspaceSaveStatus"].textContent, /Signed out|Checking your account/);
  assert.doesNotMatch(els["#workspaceSaveStatus"].textContent, /Not saved yet|Saved/);
  assert.equal(els["#lw-workspace-project-search"].value, "", "stale search cleared");
  assert.equal(
    els["#lw-workspace-project-search-status"].textContent,
    "",
    "stale search messaging cleared",
  );
});

test("Slice S/T: one shared announcer, roving editor tabs, profile Escape, phone header", () => {
  // Slice S one-region invariant: visible search count is ordinary
  // text; exactly one role=status region in the mount announces it.
  assert.equal((mount.match(/role="status"/g) || []).length, 1);
  assert.match(mount, /<p id="lw-workspace-project-search-status"><\/p>/);
  assert.doesNotMatch(mount, /lw-workspace-project-search-status"[^>]*(role=|aria-live)/);
  assert.match(mount, /id="workspaceHistoryList" role="list" aria-label="Revision history"/);

  // Slice T editor tabs: initial roving tabindex in markup, selection
  // moves it, and Arrow/Home/End are wired with focus following.
  assert.match(index, /id="tabDesign"[^>]*tabindex="0"/s);
  for (const name of ["Sections", "Refine", "Photos"])
    assert.match(index, new RegExp(`id="tab${name}"[^>]*tabindex="-1"`, "s"));
  assert.match(app, /tabEl\.tabIndex = tabName === name \? 0 : -1/);
  for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"])
    assert.match(app, new RegExp(`event\\.key === "${key}"`));
  assert.match(app, /selectTab\(next\);\s*\$\("tab" \+ next\)\.focus\(\)/);

  // Slice T profile: Escape inside the panel closes it and focus
  // returns to the visible landing Profile entry.
  assert.match(app, /\$\("profilePanel"\)\.addEventListener\("keydown"/);
  assert.match(app, /event\.key !== "Escape"/);
  assert.match(app, /landingProfile && !landingProfile\.hidden \? landingProfile/);

  // Phone header single row when the landing entries are visible.
  assert.match(css, /@media \(max-width: 700px\) \{[^}]*header:has\(#lw-landing-my-websites/s);
  assert.match(css, /flex-wrap: nowrap/);
  assert.match(css, /#lw-landing-my-websites,\s*#lw-landing-profile \{[^}]*white-space: nowrap/s);
});
