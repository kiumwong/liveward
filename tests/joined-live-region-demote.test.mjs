import assert from "node:assert/strict";
import { test } from "node:test";
import { demoteLiveRegions, LIVE_REGION_KEEP_IDS } from "../public/join/studio-join.mjs";

// Regression (Kevin a11y audit 2026-12-27, finding A1): demoteLiveRegions
// stripped role/aria-live from the landing Create status and the
// clarify/inspire dialog errors, which lw-landing.mjs writes only as
// textContent and never routes through #joinLiveRegion. Screen-reader
// users in joined mode heard no Create pending/failure announcement.

function fakeEl(id, attrs) {
  const map = new Map(Object.entries(attrs));
  return {
    id,
    getAttribute: (name) => map.get(name) ?? null,
    removeAttribute: (name) => map.delete(name),
    has: (name) => map.has(name),
  };
}

function fakeDoc(els) {
  return { querySelectorAll: () => els };
}

test("landing create status and dialog errors stay live after demotion", () => {
  const els = [
    fakeEl("joinLiveRegion", { role: "status", "aria-live": "polite" }),
    fakeEl("lw-landing-create-status", { role: "status", "aria-live": "polite" }),
    fakeEl("lw-landing-progress-status", { role: "status", "aria-live": "polite" }),
    fakeEl("lw-landing-clarify-error", { role: "alert" }),
    fakeEl("lw-landing-inspire-error", { role: "alert" }),
    fakeEl("workspaceSaveStatus", { role: "status", "aria-live": "polite" }),
    fakeEl("refineError", { role: "alert" }),
    fakeEl("", { "aria-live": "assertive" }),
    fakeEl("lw-library-count", { role: "status" }),
    fakeEl("lw-inspiration-status", { role: "status" }),
    fakeEl("lw-landing-progress-stage", { role: "status", "aria-live": "polite" }),
  ];
  const demoted = demoteLiveRegions(fakeDoc(els));
  for (const id of LIVE_REGION_KEEP_IDS) {
    const el = els.find((e) => e.id === id);
    assert.ok(el.has("role"), `${id} keeps its role`);
  }
  assert.ok(els[1].has("aria-live"), "create status keeps aria-live");
  // Everything else is still demoted: single-queue design preserved for
  // nodes that are routed through #joinLiveRegion (e.g. save status).
  assert.equal(demoted, 3);
  assert.ok(!els[5].has("role") && !els[4].has("aria-live"));
  assert.ok(!els[6].has("role"));
  assert.ok(!els[7].has("aria-live"));
});

test("explicit keepId is honored in addition to the keep list", () => {
  const els = [fakeEl("customRegion", { role: "log" }), fakeEl("other", { role: "status" })];
  assert.equal(demoteLiveRegions(fakeDoc(els), "customRegion"), 1);
  assert.ok(els[0].has("role"));
  assert.ok(!els[1].has("role"));
});
