import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionSelection } from "../public/section-selection.mjs";
const S = [
  { id: "hero", label: "Hero" },
  { id: "about", label: "About" },
  { id: "contact", label: "Contact" },
];

test("defaults to first section, roving tabindex on focused row", () => {
  const m = createSectionSelection({ sections: S });
  assert.equal(m.selectedId, "hero");
  assert.deepEqual(
    m.rows().map((r) => r.tabIndex),
    [0, -1, -1],
  );
  assert.equal(m.announcement(), "Hero section selected.");
});
test("preview tap picks nearest known ancestor, ignores unknown", () => {
  const m = createSectionSelection({ sections: S });
  assert.equal(m.selectFromPreview(["inner-cta", "about", "hero"]).selectedId, "about");
  assert.equal(m.selectFromPreview(["nope"]).rejected, true);
  assert.equal(m.selectedId, "about");
});
test("list select changes once; reselect is no-op", () => {
  const m = createSectionSelection({ sections: S });
  assert.equal(m.selectFromList("contact").changed, true);
  assert.equal(m.selectFromList("contact").changed, false);
  assert.equal(m.selectFromList("ghost").rejected, true);
});
test("keyboard arrows move focus only, Enter selects, clamps at ends", () => {
  const m = createSectionSelection({ sections: S });
  m.key("ArrowDown");
  assert.equal(m.focusedId, "about");
  assert.equal(m.selectedId, "hero");
  m.key("End");
  m.key("ArrowDown");
  assert.equal(m.focusedId, "contact");
  assert.equal(m.key("Enter").selectedId, "contact");
  m.key("Home");
  assert.equal(m.focusedId, "hero");
  m.key("ArrowUp");
  assert.equal(m.focusedId, "hero");
});
test("Escape returns focus to selected; unknown key rejected", () => {
  const m = createSectionSelection({ sections: S, selectedId: "about" });
  m.key("ArrowDown");
  m.key("Escape");
  assert.equal(m.focusedId, "about");
  assert.equal(m.key("Tab").rejected, true);
});
test("changing section while previewing requires cancel, keeps selection", () => {
  const m = createSectionSelection({ sections: S, state: "previewing" });
  const r = m.selectFromPreview(["contact"]);
  assert.equal(r.requiresCancel, true);
  assert.equal(r.pendingId, "contact");
  assert.equal(m.selectedId, "hero");
});
test("unsupported/applying/empty disable selection honestly", () => {
  for (const opts of [
    { sections: S, state: "unsupported" },
    { sections: S, state: "applying" },
    { sections: [] },
  ]) {
    const m = createSectionSelection(opts);
    assert.equal(m.enabled, false);
    assert.equal(m.selectFromList("about").rejected, true);
    assert.ok(m.rows().every((r) => r.disabled && r.tabIndex === -1));
  }
});
test("aria-selected tracks selection, labels fall back to id", () => {
  const m = createSectionSelection({ sections: [{ id: "x" }, { id: "y" }], selectedId: "y" });
  assert.deepEqual(
    m.rows().map((r) => [r.label, r.ariaSelected]),
    [
      ["x", false],
      ["y", true],
    ],
  );
});
