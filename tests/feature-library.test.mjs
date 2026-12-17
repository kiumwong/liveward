import test from "node:test";
import assert from "node:assert/strict";
import { PATTERNS } from "../src/feature-detect.mjs";
import {
  FEATURE_LABELS,
  LIBRARY_FEATURES,
  MAX_LIBRARY_FEATURES,
  tooClose,
} from "../public/feature-labels.js";
import {
  validateEvidence,
  evidenceContext,
  inspectSnapshot,
  validateLibraryFeatures,
  ReferenceError,
} from "../src/references.mjs";
import { generationMessages, MODELS } from "../src/generation.mjs";

test("the Feature Library offers every catalog feature except a booking embed", () => {
  const all = Object.entries(PATTERNS).flatMap(([p, s]) => s.variants.map((v) => p + "-" + v));
  assert.deepEqual([...LIBRARY_FEATURES].sort(), all.filter((id) => id !== "booking-embed").sort());
  for (const id of LIBRARY_FEATURES) assert.ok(FEATURE_LABELS[id.replace(/-(?=[^-]+$)/, ":")], id);
});

test("library picks are validated to catalog enums, de-duplicated and capped", () => {
  assert.deepEqual(validateLibraryFeatures(undefined), []);
  assert.deepEqual(validateLibraryFeatures(["hours-map-map", "booking-link", "hours-map-map"]), [
    { kind: "contact", pattern: "hours-map", variant: "map" },
    { kind: "booking", pattern: "booking", variant: "link" },
  ]);
  assert.deepEqual(validateLibraryFeatures(["contact-form-form"]), [
    { kind: "contact", pattern: "contact-form", variant: "form" },
  ]);
  for (const bad of [
    ["booking-embed"],
    ["menu-nope"],
    ["<script>"],
    [7],
    "menu-list",
    LIBRARY_FEATURES.slice(0, MAX_LIBRARY_FEATURES + 1),
  ])
    assert.throws(() => validateLibraryFeatures(bad), ReferenceError, JSON.stringify(bad));
});

test("library picks reach the model as catalog values without any reference", () => {
  const library = validateLibraryFeatures(["faq-accordion", "booking-link"]);
  const [system, user] = generationMessages("A dog groomer", null, MODELS.qwen, [], library);
  assert.match(user.content, /libraryFeatures/);
  assert.match(user.content, /"pattern":"faq","variant":"accordion"/);
  assert.doesNotMatch(user.content, /Bounded reference observations/);
  assert.match(system.content, /libraryFeatures are features the user picked/);
  // Without picks the user message is unchanged.
  assert.doesNotMatch(generationMessages("A dog groomer", null, MODELS.qwen)[1].content, /library/);
});

test("too-close guard: borrowing most of one site's sections is flagged", () => {
  assert.equal(tooClose(0, 0), false);
  assert.equal(tooClose(2, 2), false);
  assert.equal(tooClose(3, 4), true);
  assert.equal(tooClose(3, 5), false);
  assert.equal(tooClose(4, 8), false);
  assert.equal(tooClose(5, 12), true);
});

const page = `<!doctype html><html><head><title>T</title></head><body>
<section class="hero"><h1>Hi</h1><img src="/a.jpg"></section>
<section id="menu"><h2>Menu</h2><ul><li>Toast $8</li><li>Eggs $12</li><li>Tea $3</li><li>Pie $5</li></ul></section>
<section class="gallery"><h2>Photos</h2>${'<img src="/p.jpg">'.repeat(7)}</section>
<section><h2>Questions</h2><details><summary>Q</summary>A</details><details><summary>Q2</summary>A2</details></section>
</body></html>`;

test("closeness high reaches the model only when most features are ticked", async () => {
  const evidence = await inspectSnapshot("https://example.com/", page);
  const ids = evidence.observations.features.map((f) => f.id);
  assert.ok(ids.length >= 3, JSON.stringify(ids));
  const few = evidenceContext(validateEvidence([{ ...evidence, borrow: ids.slice(0, 1) }]))[0];
  assert.equal("closeness" in few, false);
  const most = evidenceContext(validateEvidence([{ ...evidence, borrow: ids }]))[0];
  assert.equal(most.closeness, "high");
  const [system, user] = generationMessages("A cafe", null, MODELS.qwen, [most]);
  assert.match(user.content, /"closeness":"high"/);
  assert.match(system.content, /closeness high/);
  assert.match(system.content, /palette and a heading and body font pairing distinct/);
  assert.match(
    system.content,
    /closeness high[^.]*overrides adopting that reference's palette, font/,
  );
});
