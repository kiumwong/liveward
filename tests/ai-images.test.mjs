import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_IMAGE_FOOTER_ATTRIBUTE,
  AI_IMAGE_MODEL,
  AI_IMAGE_MODEL_LABEL,
  AI_IMAGE_NEURONS,
  buildAiImagePrompt,
  sniffImageFormat,
  normalizeImageResult,
  resolveAiImages,
  stripAiImages,
} from "../public/ai-images.js";
import { DESIGN_BRIEF, repairDocument, repairSummary } from "../public/design.js";
import { stripCuratedPhotos } from "../public/curated-photos.js";
import { mergeRepairReports } from "../src/worker.mjs";

// A minimal valid 1x1 JPEG (starts with the FFD8FF magic bytes). The
// mock provider returns this; no live inference runs in tests.
const TINY_JPEG =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==";
// A large "JPEG" (the tiny JPEG's bytes repeated, re-encoded so the
// base64 is valid) for the over-budget path.
const BIG_JPEG = Buffer.concat(Array(250).fill(Buffer.from(TINY_JPEG, "base64"))).toString(
  "base64",
);

const slotDoc = (pad = "") =>
  `<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake">${pad}</body></html>`;

const mockRun = (image = TINY_JPEG) => {
  let calls = 0;
  const runImage = async (modelId, input) => {
    calls++;
    assert.equal(modelId, AI_IMAGE_MODEL);
    assert.equal(input.width, 512);
    assert.equal(input.height, 512);
    assert.equal(input.steps, 4);
    assert.ok(typeof input.prompt === "string" && input.prompt.length > 0);
    return { image };
  };
  return { runImage, calls: () => calls };
};

test("config: klein-4b at 512px, 4 steps, ~32 neurons per image", () => {
  assert.equal(AI_IMAGE_MODEL, "@cf/black-forest-labs/flux-2-klein-4b");
  assert.ok(AI_IMAGE_NEURONS >= 31 && AI_IMAGE_NEURONS <= 33, String(AI_IMAGE_NEURONS));
  assert.equal(AI_IMAGE_MODEL_LABEL, "FLUX.2 klein-4b");
  assert.equal(AI_IMAGE_FOOTER_ATTRIBUTE, "data-liveward-ai-images");
});

test("prompt: built from subject + alt + topic, capped at 500 chars, no HTML", () => {
  const prompt = buildAiImagePrompt(
    "croissants and coffee on a wooden counter",
    "Croissants and coffee",
    "Petite Sakura — a dessert patisserie",
  );
  assert.match(prompt, /croissants and coffee/);
  assert.match(prompt, /Petite Sakura/);
  assert.match(prompt, /no text, no watermark/);
  assert.ok(prompt.length <= 500);
  assert.doesNotMatch(prompt, /<[a-z]/i);
  const long = buildAiImagePrompt("a".repeat(800), "", "");
  assert.ok(long.length <= 500);
  assert.equal(
    buildAiImagePrompt("", "", ""),
    "Photograph of website hero image. Professional photography, natural light, no text, no watermark.",
  );
});

test("format: JPEG/PNG/WebP sniffed from magic bytes, anything else rejected", () => {
  assert.equal(sniffImageFormat(Buffer.from(TINY_JPEG, "base64")), "jpeg");
  assert.equal(
    sniffImageFormat(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    ),
    "png",
  );
  assert.equal(
    sniffImageFormat(
      Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
    ),
    "webp",
  );
  assert.equal(sniffImageFormat(Buffer.from("not an image at all")), null);
  assert.equal(sniffImageFormat(Buffer.from("")), null);
});

test("normalizeImageResult: accepts {image} string, raw bytes, ArrayBuffer and streams; anything else is null", async () => {
  const bytes = Buffer.from(TINY_JPEG, "base64");
  assert.equal(await normalizeImageResult({ image: TINY_JPEG }), TINY_JPEG);
  assert.equal(await normalizeImageResult(bytes), TINY_JPEG);
  assert.equal(
    await normalizeImageResult(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    ),
    TINY_JPEG,
  );
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(bytes.subarray(0, 10));
      c.enqueue(bytes.subarray(10));
      c.close();
    },
  });
  assert.equal(await normalizeImageResult(stream), TINY_JPEG);
  // Unsupported shapes resolve to null (a generation failure upstream),
  // never throw.
  assert.equal(await normalizeImageResult({}), null);
  assert.equal(await normalizeImageResult({ image: "not-base64!!!" }), null);
  assert.equal(await normalizeImageResult({ image: Buffer.from("hello") }), null);
  assert.equal(await normalizeImageResult(null), null);
});

test("resolveAiImages: fills a slot, labels it, appends the footer, stays under the cap", async () => {
  const { runImage, calls } = mockRun();
  const out = await resolveAiImages(slotDoc(), { runImage, reserveNeurons: async () => true });
  assert.equal(calls(), 3);
  assert.equal(out.used.length, 3);
  assert.deepEqual(
    out.used.map((u) => u.slot),
    ["hero", "product-1", "product-2"],
  );
  assert.equal(out.unavailable.length, 0);
  assert.ok(out.html.length <= 160000);
  for (const slot of ["hero", "product-1", "product-2"]) {
    assert.ok(out.html.includes(`data-slot="${slot}"`));
    assert.ok(out.html.includes(`data-ai-image="${AI_IMAGE_MODEL}"`));
    assert.match(out.html, /width="512" height="512"/);
  }
  assert.match(out.html, /data-liveward-ai-images/);
  assert.match(out.html, /AI-generated images: hero, product-1, product-2/);
  assert.match(out.html, /not photographs/);
  // No slot is left unfilled (each now carries an embedded data URI).
  assert.doesNotMatch(out.html, /<img data-slot="hero" src=""/);
});

test("resolveAiImages: already-embedded AI images are kept, never re-generated", async () => {
  const { runImage, calls } = mockRun();
  const first = await resolveAiImages(slotDoc(), { runImage, reserveNeurons: async () => true });
  assert.equal(calls(), 3);
  const second = await resolveAiImages(first.html, { runImage, reserveNeurons: async () => true });
  assert.equal(calls(), 3, "no second generation for already-embedded images");
  assert.equal(second.used.length, 3);
  assert.equal(second.unavailable.length, 0);
  assert.equal(second.html, first.html);
});

test("resolveAiImages: generation failure records unavailable and leaves the slot for illustration", async () => {
  const failing = async () => {
    throw new Error("model unavailable");
  };
  const out = await resolveAiImages(slotDoc(), {
    runImage: failing,
    reserveNeurons: async () => true,
  });
  assert.equal(out.used.length, 0);
  assert.equal(out.unavailable.length, 3);
  assert.ok(out.unavailable.every((u) => u.reason === "generation failed"));
  // The slot tags are left in place (the final repairDocument pass turns
  // them into illustrations); nothing is embedded and no footer appears.
  assert.match(out.html, /<img data-slot="hero"/);
  assert.doesNotMatch(out.html, /data-liveward-ai-images/);
  // The build itself still succeeds.
  assert.ok(out.html.length > 0);
});

test("resolveAiImages: image over budget is omitted, not embedded", async () => {
  const { runImage } = mockRun(BIG_JPEG);
  // Document ~130,000 chars: remaining budget ~28,800 — enough to attempt
  // (>= 20,000) but far below the ~50,000-char image cost.
  const pad = "<p>" + "x".repeat(129000) + "</p>";
  const out = await resolveAiImages(slotDoc(pad), { runImage, reserveNeurons: async () => true });
  assert.equal(out.used.length, 0);
  assert.equal(out.unavailable.length, 3);
  assert.ok(out.unavailable.every((u) => u.reason === "document size budget"));
  assert.doesNotMatch(out.html, /data-ai-image=/);
  assert.ok(out.html.length <= 160000);
});

test("resolveAiImages: a document near the cap skips generation before spending neurons", async () => {
  const { runImage, calls } = mockRun();
  const pad = "<p>" + "x".repeat(144000) + "</p>";
  const out = await resolveAiImages(slotDoc(pad), { runImage, reserveNeurons: async () => true });
  assert.equal(calls(), 0, "no image call when the remaining budget is under 20,000 chars");
  assert.equal(out.used.length, 0);
  assert.ok(out.unavailable.every((u) => u.reason === "document size budget"));
});

test("resolveAiImages: a failed neuron reservation skips the slot without calling the model", async () => {
  const { runImage, calls } = mockRun();
  const out = await resolveAiImages(slotDoc(), {
    runImage,
    reserveNeurons: async () => false,
  });
  assert.equal(calls(), 0, "no image call when the reservation fails");
  assert.equal(out.used.length, 0);
  assert.equal(out.unavailable.length, 3);
  assert.ok(out.unavailable.every((u) => u.reason === "quota"));
});

test("resolveAiImages: no data-slot tags means nothing happens", async () => {
  const { runImage, calls } = mockRun();
  const doc = "<!doctype html><html><body><h1>No slots</h1></body></html>";
  const out = await resolveAiImages(doc, { runImage, reserveNeurons: async () => true });
  assert.equal(calls(), 0);
  assert.equal(out.html, doc);
  assert.deepEqual(out.used, []);
  assert.deepEqual(out.unavailable, []);
  // A missing runner/reserver fails closed, never throws: the document
  // is returned unchanged and nothing is recorded.
  const out2 = await resolveAiImages(slotDoc(), {});
  assert.equal(out2.html, slotDoc());
  assert.equal(out2.used.length, 0);
  assert.equal(out2.unavailable.length, 0);
});

test("resolveAiImages: the footer is stripped and rebuilt, so re-runs are idempotent", async () => {
  const { runImage } = mockRun();
  const first = await resolveAiImages(slotDoc(), { runImage, reserveNeurons: async () => true });
  assert.equal((first.html.match(/data-liveward-ai-images/g) || []).length, 1);
  const second = await resolveAiImages(first.html, { runImage, reserveNeurons: async () => true });
  assert.equal((second.html.match(/data-liveward-ai-images/g) || []).length, 1);
});

test("stripAiImages: restores slot markers and strips the footer, leaves curated photos alone", async () => {
  const { runImage } = mockRun();
  const filled = await resolveAiImages(slotDoc(), { runImage, reserveNeurons: async () => true });
  const stripped = stripAiImages(filled.html);
  assert.equal(stripped.stripped.length, 3);
  assert.deepEqual(
    stripped.stripped.map((s) => s.slot),
    ["hero", "product-1", "product-2"],
  );
  assert.doesNotMatch(stripped.html, /data-ai-image="[^"]*" src=/);
  assert.doesNotMatch(stripped.html, /data-liveward-ai-images/);
  assert.match(
    stripped.html,
    /<img data-slot="hero"[^>]*data-subject="croissants and coffee on a wooden counter"[^>]*alt="Croissants and coffee"/,
  );
  assert.ok(stripped.html.includes(`data-ai-image="${AI_IMAGE_MODEL}"`));
  // A curated photo (embedded by repairDocument) is not touched by the AI strip.
  const dessertDoc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura</h1><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"></body></html>';
  const curated = repairDocument(dessertDoc);
  assert.match(curated.html, /data:image\/webp;base64/);
  const untouched = stripAiImages(curated.html);
  assert.equal(untouched.stripped.length, 0);
  assert.equal(untouched.html, curated.html);
  // And the curated strip leaves AI images alone (the two strips are disjoint).
  const aiKept = stripCuratedPhotos(filled.html);
  assert.equal(aiKept.stripped.length, 0);
  assert.equal(aiKept.html, filled.html);
});

test("design: deferSlotImages leaves slots for the AI step; without it they become illustrations", () => {
  // A tech doc has no curated industry, so the curated step leaves the
  // slot alone and the defer flag is what decides its fate.
  const techDoc =
    '<!doctype html><html><head><title>Northloop</title></head><body><h1>Northloop software</h1><p>Developer tools.</p><img data-slot="hero" data-subject="software dashboard" alt="Dashboard"></body></html>';
  const deferred = repairDocument(techDoc, { deferSlotImages: true });
  assert.match(deferred.html, /<img data-slot="hero"/);
  assert.doesNotMatch(deferred.html, /data:image\/svg\+xml/);
  const filled = repairDocument(techDoc);
  // The img keeps its data-slot marker but gains the illustration src.
  assert.match(filled.html, /<img data-slot="hero"[^>]*src="data:image\/svg\+xml/);
  // The deferred pass followed by the AI step and a final pass equals the
  // one-pass result for slots AI did not fill (illustration fallback).
  const final = repairDocument(deferred.html);
  assert.match(final.html, /<img data-slot="hero"[^>]*src="data:image\/svg\+xml/);
});

test("design: the brief tells the model AI images are an option, labeled as AI-generated", () => {
  assert.match(DESIGN_BRIEF, /AI-generated images where no licensed photograph is available/);
  assert.match(DESIGN_BRIEF, /clearly labeled as AI-generated/);
  // The added sentence is small (well within the #34 +1,024 prompt allowance).
  assert.ok(DESIGN_BRIEF.length < 3000, String(DESIGN_BRIEF.length));
});

test("design: repairSummary names AI images separately from licensed photos", () => {
  const summary = repairSummary({
    images: 3,
    navigation: 0,
    embeds: 0,
    styles: 0,
    unsupported: 0,
    total: 3,
    aiImages: {
      used: [{ slot: "hero" }],
      unavailable: [{ slot: "product-1", reason: "generation failed" }],
    },
  });
  assert.match(summary, /AI-generated images: hero/);
  assert.match(summary, /AI images not included: product-1 \(generation failed\)/);
});

test("worker: mergeRepairReports merges two repair passes without double-counting curated photos", () => {
  const first = {
    images: 4,
    navigation: 1,
    embeds: 0,
    styles: 0,
    unsupported: 0,
    total: 5,
    curated: {
      used: [{ industry: "dessert-cafe", slot: "hero", title: "Croissants" }],
      unavailable: [{ industry: "florist", slot: "product-1", reason: "subject mismatch" }],
    },
  };
  const second = {
    images: 3,
    navigation: 0,
    embeds: 0,
    styles: 0,
    unsupported: 0,
    total: 3,
    curated: {
      used: [{ industry: "dessert-cafe", slot: "hero", title: "Croissants" }],
      unavailable: [],
    },
  };
  const merged = mergeRepairReports(first, second, {
    used: [{ slot: "product-2" }],
    unavailable: [],
  });
  // images: 4 + 3 − 1 (re-listed curated hero) = 6.
  assert.equal(merged.images, 6);
  assert.equal(merged.navigation, 1);
  assert.equal(merged.total, 7);
  assert.equal(merged.curated.used.length, 1);
  assert.equal(merged.curated.unavailable.length, 1);
  assert.equal(merged.curated.unavailable[0].reason, "subject mismatch");
  assert.equal(merged.aiImages.used.length, 1);
  assert.equal(merged.aiImages.used[0].slot, "product-2");
  // Missing curated/aiImages sections default to empty, never throw.
  const bare = mergeRepairReports({ images: 1 }, { images: 2 }, null);
  assert.equal(bare.images, 3);
  assert.equal(bare.total, 3);
  assert.deepEqual(bare.aiImages, { used: [], unavailable: [] });
});
