// #165 slice-2 step 1: detection split is data-free and behavior-preserving.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CURATED_SLOT_ORDER,
  curatedAltMatches,
  detectCuratedIndustry,
  holdLocalImages,
  illustrativeStockAlt,
  restoreLocalImages,
} from "../public/curated-detection.js";

test("detection module imports no catalog data", () => {
  const src = readFileSync(new URL("../public/curated-detection.js", import.meta.url), "utf8");
  assert.ok(!/curated-photos-data|CURATED_PHOTO_DATA/.test(src.replace(/^\/\/.*$/gm, "")));
  assert.ok(!/^import /m.test(src));
});

test("industry detection unchanged", () => {
  assert.equal(detectCuratedIndustry("a cozy bakery cafe"), "dessert-cafe");
  assert.equal(detectCuratedIndustry("wedding flower bouquets"), "florist");
  assert.equal(detectCuratedIndustry("plumbing repairs"), null);
  assert.equal(detectCuratedIndustry(""), null);
  assert.deepEqual(CURATED_SLOT_ORDER.florist, ["hero", "product-1", "product-2"]);
});

test("hold/restore round-trips local images", () => {
  const html =
    '<p>x</p><img src="data:image/png;base64,AAAA" alt="mine"><img src="https://example.com/a.jpg">';
  const { html: held, held: images } = holdLocalImages(html);
  assert.equal(images.length, 1);
  assert.ok(!held.includes("base64,AAAA"));
  const restored = restoreLocalImages(held, images);
  // Verbatim hold/restore re-appends src last (pre-existing behavior on
  // main); assert content, not attribute order. Byte-for-byte splice is
  // a step-2 change, not this inert extraction.
  assert.ok(restored.includes('src="data:image/png;base64,AAAA"'));
  assert.ok(restored.includes('alt="mine"'));
  assert.ok(!restored.includes("liveward-local-"));
  assert.ok(restored.includes('<img src="https://example.com/a.jpg">'));
});

test("curatedAltMatches accepts canonical, escaped, and subject alts only", () => {
  const asset = { id: "florist.hero", title: "Roses & lilies" };
  assert.equal(curatedAltMatches(illustrativeStockAlt(asset), asset), true);
  assert.equal(curatedAltMatches("Illustrative stock photo: Roses &amp; lilies", asset), true);
  assert.equal(curatedAltMatches("flower shop", asset), true);
  assert.equal(curatedAltMatches("chocolate cake", asset), false);
});
