import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountEnabled, saveStatusCopy, createStudioMount } from "../public/workspace-mount.mjs";

function fakeDoc() {
  const els = {};
  const mk = (tag) => ({
    tag,
    children: [],
    dataset: {},
    textContent: "",
    innerHTML: "",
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
  const body = mk("body");
  return { documentElement: mk("html"), body, createElement: mk, querySelector: () => body };
}

test("flag default-off: legacy Studio untouched, no UI injected", () => {
  const doc = fakeDoc();
  assert.equal(mountEnabled({}), false);
  assert.equal(mountEnabled({ WORKSPACE_MOUNT_ENABLED: "yes" }), false);
  const m = createStudioMount({
    document: doc,
    fetchFn: async () => {
      throw new Error("must not fetch");
    },
    flags: {},
  });
  assert.equal(m.enabled, false);
  assert.equal(doc.documentElement.dataset.workspaceMount, "off");
  assert.equal(doc.body.children.length, 0);
});

test("flag on: mounts dashboard/save/history UI, publishing off, FE-1 off", () => {
  const doc = fakeDoc();
  const m = createStudioMount({
    document: doc,
    fetchFn: async () => ({ ok: false, status: 401, json: async () => null }),
    flags: { workspaceMountEnabled: true },
  });
  assert.equal(m.enabled, true);
  assert.equal(m.fe1, false);
  assert.equal(doc.documentElement.dataset.workspaceMount, "on");
  assert.equal(doc.body.children.length, 1);
  assert.equal(m.publishGate().allowed ?? m.publishGate().canPublish ?? false, false);
});

test("save copy never claims saved without confirmed clean state", () => {
  assert.equal(saveStatusCopy(null), "Not saved yet");
  assert.equal(saveStatusCopy({ autosave: { status: "unknown" } }), "Check save status");
  // Real autosave statuses (clean/dirty/saving/...), not invented fields:
  assert.equal(saveStatusCopy({ autosave: { status: "clean" } }), "Saved");
  assert.equal(saveStatusCopy({ autosave: { status: "dirty" } }), "Unsaved changes");
  assert.equal(saveStatusCopy({ autosave: { status: "saving" } }), "Saving…");
  assert.equal(
    saveStatusCopy({ autosave: { status: "clean" } }, { unknown: true }),
    "Check save status",
  );
});

test("44px patch + mount script present in candidate files", () => {
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(
    css,
    /#featureLibrary \.feature-library-list label \{[^}]*min-width: 44px;[^}]*min-height: 44px;/s,
  );
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /workspace-mount\.mjs/);
  assert.match(html, /Publishing isn't available yet/);
});

test("static fallback and account-panel copy distinguish saving availability from explicit publication", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const auth = readFileSync(new URL("../public/studio-public-auth.js", import.meta.url), "utf8");
  const normalize = (s) => s.replace(/\s+/g, " ");
  assert.equal(
    normalize(html).split(
      "Private website saving requires a verified account and an available workspace. Publishing isn't available yet.",
    ).length - 1,
    2,
  );
  assert.doesNotMatch(normalize(html), /Account saving and publishing aren't available/);
  assert.doesNotMatch(auth, /Account saving and publishing are not available/);
  assert.match(
    auth,
    /Private saving requires an available workspace\. Your saved websites stay private unless you publish them\./,
  );
  for (const id of ["reviewButton", "flowReview", "publish", "publishConfirm"]) {
    assert.match(html, new RegExp('<button[^>]*id="' + id + '"[^>]*disabled[^>]*>', "s"));
  }
});
