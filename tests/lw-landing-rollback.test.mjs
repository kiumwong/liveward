import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  rollbackLandingPresentation,
  snapshotLandingPresentation,
} from "../public/lw-landing-rollback.mjs";

const el = (hidden) => ({
  hidden,
  dataset: {},
  attrs: new Set(),
  hasAttribute(name) {
    return this.attrs.has(name);
  },
  setAttribute(name) {
    this.attrs.add(name);
  },
  removeAttribute(name) {
    this.attrs.delete(name);
  },
});

function fakeDoc() {
  const nodes = {
    "lw-landing-root": el(true),
    landing: el(false),
    health: el(false),
    projectsButton: el(false),
    profileButton: el(true),
    workspaceAvailability: el(false),
    "lw-landing-login": el(true),
    "lw-landing-get-started": el(true),
  };
  const muted = el(false);
  return {
    nodes,
    muted,
    documentElement: { dataset: { workspaceMount: "off" } },
    getElementById: (id) => nodes[id] ?? null,
    querySelector: (sel) => (sel === "header .muted" ? muted : null),
  };
}

test("partial landing init rolls back to legacy exactly (Job 10/14)", () => {
  const doc = fakeDoc();
  const snap = snapshotLandingPresentation(doc);
  // Simulate mountLanding's up-front mutations, then a mid-init throw.
  const root = doc.nodes["lw-landing-root"];
  root.dataset.lwLandingMounted = "true";
  root.hidden = false;
  doc.nodes.landing.hidden = true;
  for (const id of ["health", "projectsButton", "profileButton", "workspaceAvailability"])
    doc.nodes[id].hidden = true;
  doc.muted.setAttribute("hidden", "");
  doc.nodes["lw-landing-login"].hidden = false;
  doc.nodes["lw-landing-get-started"].hidden = false;
  doc.documentElement.dataset.workspaceMount = "on";

  rollbackLandingPresentation(doc, snap);

  assert.equal(root.hidden, true);
  assert.equal(root.dataset.lwLandingMounted, undefined);
  assert.equal(root.__lwLandingHandle, undefined);
  assert.equal(root.dataset.lwLandingFailed, "true"); // no same-page retry
  assert.equal(doc.nodes.landing.hidden, false); // legacy usable again
  assert.equal(doc.nodes.health.hidden, false);
  assert.equal(doc.nodes.profileButton.hidden, true); // pre-existing state kept
  assert.equal(doc.muted.hasAttribute("hidden"), false);
  assert.equal(doc.nodes["lw-landing-login"].hidden, true);
  assert.equal(doc.documentElement.dataset.workspaceMount, "off");
});

test("compose entry snapshots, rolls back on throw, fences retry", () => {
  const entry = readFileSync(new URL("../public/lw-landing-entry.mjs", import.meta.url), "utf8");
  assert.match(entry, /snapshotLandingPresentation\(doc\)/);
  assert.match(entry, /rollbackLandingPresentation\(doc, presentation\)/);
  assert.match(entry, /landing_init_failed_rolled_back/);
  assert.match(entry, /lwLandingFailed === "true"/);
  // Rollback wraps install only; successful mount path unchanged.
  assert.ok(entry.indexOf("snapshotLandingPresentation") < entry.indexOf("boot.install(env)"));
});
