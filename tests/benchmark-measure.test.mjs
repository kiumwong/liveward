import test from "node:test";
import assert from "node:assert/strict";
import {
  MEASURE_SOURCE,
  accessibleNameOf,
  contrastRatio,
  isLargeText,
  parseColor,
  relativeLuminance,
} from "../scripts/benchmark/measure.mjs";

function fakeElement({
  tagName = "BUTTON",
  attributes = {},
  textContent = "",
  closest = null,
  ownerDocument = null,
} = {}) {
  return {
    tagName,
    textContent,
    closest,
    ownerDocument,
    getAttribute(name) {
      return attributes[name] ?? null;
    },
  };
}

test("color parsing and contrast math follow WCAG luminance", () => {
  assert.deepEqual(parseColor("#ffffff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor("#000"), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseColor("rgba(10, 20, 30, 0.5)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.equal(parseColor("not-a-color"), null);
  assert.equal(parseColor("red"), null);
  assert.equal(relativeLuminance(255, 255, 255), 1);
  assert.equal(relativeLuminance(0, 0, 0), 0);
  assert.equal(contrastRatio(1, 0), 21);
  assert.equal(contrastRatio(0.5, 0.5), 1);
  // #333 on #000 is below 4.5:1 (the low-contrast fixture).
  const ratio = contrastRatio(
    Math.max(relativeLuminance(0x33, 0x33, 0x33), relativeLuminance(0, 0, 0)),
    Math.min(relativeLuminance(0x33, 0x33, 0x33), relativeLuminance(0, 0, 0)),
  );
  assert.ok(ratio < 4.5, `expected ${ratio} < 4.5`);
  // #222 on #fff passes 4.5:1.
  const good = contrastRatio(
    Math.max(relativeLuminance(0x22, 0x22, 0x22), relativeLuminance(255, 255, 255)),
    Math.min(relativeLuminance(0x22, 0x22, 0x22), relativeLuminance(255, 255, 255)),
  );
  assert.ok(good >= 4.5, `expected ${good} >= 4.5`);
});

test("large text follows the 24px / 18.66px-bold rule", () => {
  assert.equal(isLargeText(24, 400), true);
  assert.equal(isLargeText(18.66, 700), true);
  assert.equal(isLargeText(18.66, 400), false);
  assert.equal(isLargeText(16, 700), false);
});

test("accessible name approximation prefers aria-label, then text, then title", () => {
  assert.equal(
    accessibleNameOf(fakeElement({ attributes: { "aria-label": "Reserve" } })),
    "Reserve",
  );
  assert.equal(accessibleNameOf(fakeElement({ textContent: "  Reserve  " })), "Reserve");
  assert.equal(accessibleNameOf(fakeElement({ attributes: { title: "Reserve" } })), "Reserve");
  assert.equal(accessibleNameOf(fakeElement({})), "");
  assert.equal(
    accessibleNameOf(
      fakeElement({
        attributes: { "aria-labelledby": "a b" },
        ownerDocument: {
          getElementById: (id) => ({ textContent: id === "a" ? "Kinu" : "Menu" }),
        },
      }),
    ),
    "Kinu Menu",
  );
});

test("the in-page measurement source embeds the tested helpers", () => {
  assert.match(MEASURE_SOURCE, /function parseColor/);
  assert.match(MEASURE_SOURCE, /function relativeLuminance/);
  assert.match(MEASURE_SOURCE, /function contrastRatio/);
  assert.match(MEASURE_SOURCE, /function isLargeText/);
  assert.match(MEASURE_SOURCE, /function accessibleNameOf/);
  assert.match(MEASURE_SOURCE, /function collectMeasurements/);
  assert.match(MEASURE_SOURCE, /return collectMeasurements\(\);/);
});
