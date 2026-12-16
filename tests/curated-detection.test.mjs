// #165 slice-2 step 1: detection split is data-free and behavior-preserving.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CURATED_SLOT_ORDER,
  detectCuratedIndustry,
  holdLocalImages,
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
  const html = '<p>x</p><img src="data:image/png;base64,AAAA" alt="mine"><img src="https://example.com/a.jpg">';
  const { html: held, held: images } = holdLocalImages(html);
  assert.equal(images.length, 1);
  assert.ok(!held.includes("base64,AAAA"));
  assert.equal(restoreLocalImages(held, images), html);
});
