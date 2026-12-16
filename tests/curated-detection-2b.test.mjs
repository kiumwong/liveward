// #165 step-2b detection expansion pins (keyword audits rounds 1-3,
// 2026-12-16). Expanded detection is opt-in ({ expanded: true });
// the default call must preserve exact legacy flag-off behavior.
import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCuratedIndustry,
  curatedSubjectMatches,
  CURATED_SLOT_ORDER,
  CURATED_SUBJECT_PHRASES,
} from "../public/curated-detection.js";

const detectExpanded = (text) =>
  detectCuratedIndustry(text, { expanded: true });

test("legacy industries still detect", () => {
  assert.equal(detectExpanded("dessert cafe"), "dessert-cafe");
  assert.equal(detectExpanded("florist shop"), "florist");
});

test("all 10 Pixabay industries detect", () => {
  for (const [text, industry] of [
    ["wedding venue", "events"],
    ["grand hotel", "hotel"],
    ["real estate agent", "real-estate"],
    ["yoga gym", "fitness"],
    ["hair salon", "beauty-wellness"],
    ["plumber", "home-services"],
    ["tutoring school", "education"],
    ["law firm", "professional"],
    ["clothing store", "retail"],
    ["photography studio", "creative-studio"],
  ])
    assert.equal(detectExpanded(text), industry, text);
});

test("round-2 synonyms and reversed order detect", () => {
  for (const [text, industry] of [
    ["clothing boutique", "retail"],
    ["lawyer", "professional"],
    ["guest house", "hotel"],
    ["house cleaning service", "home-services"],
    ["music school", "education"],
    ["wedding planner", "events"],
    ["yoga school", "fitness"],
    ["fitness consultant", "fitness"],
    ["wedding florist", "florist"],
  ])
    assert.equal(detectExpanded(text), industry, text);
});

test("ambiguity and qualifier traps fail closed to null", () => {
  for (const text of [
    "hotel cafe",
    "boutique hotel with a spa",
    "bike repair shop",
    "boutique",
    "interior design studio",
    "driving school",
    "shoe store",
    "pet store",
  ])
    assert.equal(detectExpanded(text), null, text);
});

test("boutique pins", () => {
  assert.equal(detectExpanded("boutique hotel"), "hotel");
  assert.equal(detectExpanded("boutique clothing store"), "retail");
});

test("word-boundary traps fail closed", () => {
  for (const text of [
    "innovation studio",
    "spacious rooms",
    "gymnastics club",
    "yogurt shop",
  ])
    assert.equal(detectExpanded(text), null, text);
});

test("slot order covers 12 industries, hero first", () => {
  assert.equal(Object.keys(CURATED_SLOT_ORDER).length, 12);
  for (const slots of Object.values(CURATED_SLOT_ORDER))
    assert.equal(slots[0], "hero");
});

test("every slot has subject phrases; first phrase self-matches", () => {
  for (const [industry, slots] of Object.entries(CURATED_SLOT_ORDER))
    for (const slot of slots) {
      const id = `${industry}.${slot}`;
      assert.ok(CURATED_SUBJECT_PHRASES[id]?.length, id);
      assert.equal(
        curatedSubjectMatches(CURATED_SUBJECT_PHRASES[id][0], { id }),
        true,
        id,
      );
    }
});

test("ss-guard: fitness/class natural keys match", () => {
  assert.equal(
    curatedSubjectMatches("group fitness class", { id: "fitness.product-2" }),
    true,
  );
  assert.equal(
    curatedSubjectMatches("fitness", { id: "fitness.product-2" }),
    true,
  );
});

test("wrong-industry subject claim fails closed; empty claim is generic", () => {
  assert.equal(
    curatedSubjectMatches("wedding cake", { id: "fitness.hero" }),
    false,
  );
  assert.equal(curatedSubjectMatches("", { id: "fitness.hero" }), true);
});

test("default call preserves exact legacy flag-off detection (Dot #187)", () => {
  // Ambiguous legacy briefs keep first-match legacy classification.
  assert.equal(
    detectCuratedIndustry("Coffee and flowers for a dessert cafe"),
    "dessert-cafe",
  );
  assert.equal(
    detectCuratedIndustry("A coffee shop inside a boutique hotel"),
    "dessert-cafe",
  );
  assert.equal(detectCuratedIndustry("flowers and cake"), "dessert-cafe");
  // New-industry briefs stay unclassified while the switch is off.
  assert.equal(
    detectCuratedIndustry("A licensed plumber for home repairs"),
    null,
  );
  assert.equal(detectCuratedIndustry("grand hotel"), null);
  // Malformed options never opt in.
  for (const options of [
    null,
    undefined,
    {},
    { expanded: "true" },
    { expanded: 1 },
  ])
    assert.equal(detectCuratedIndustry("grand hotel", options), null);
});
