// #165 step-2b flag-off parity (Dot review on PR #187): expanded
// detection/guidance is selected only by the validated ASSETS option;
// absent or malformed options keep exact legacy prompts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  generationMessages,
  hasAssetsPhotoOptions,
  NO_PHOTOS_GUIDANCE,
  photoGuidance,
} from "../src/generation.mjs";
import { resolveCuratedPhotosAsync } from "../src/curated-preresolve.mjs";

const assetsOptions = { assets: { fetch: async () => new Response() } };

test("hasAssetsPhotoOptions validates exactly the resolver option", () => {
  assert.equal(hasAssetsPhotoOptions(assetsOptions), true);
  for (const bad of [null, undefined, {}, { assets: {} }, { assets: { fetch: 1 } }, "true"])
    assert.equal(hasAssetsPhotoOptions(bad), false);
});

test("flag-off guidance is legacy for Dot's fixtures", () => {
  for (const prompt of [
    "Coffee and flowers for a dessert cafe",
    "A coffee shop inside a boutique hotel",
  ]) {
    assert.match(photoGuidance(prompt), /PHOTOS AVAILABLE/);
    assert.equal(photoGuidance(prompt), photoGuidance(prompt, null));
    assert.equal(photoGuidance(prompt, { assets: {} }), photoGuidance(prompt));
  }
  assert.equal(photoGuidance("A licensed plumber for home repairs"), NO_PHOTOS_GUIDANCE);
});

test("validated ASSETS option selects expanded guidance", () => {
  assert.match(
    photoGuidance("A licensed plumber for home repairs", assetsOptions),
    /home-services|data-slot="hero" data-subject="kitchen plumber tap"/,
  );
  // Ambiguity fails closed only in expanded mode.
  assert.equal(
    photoGuidance("Coffee and flowers for a dessert cafe", assetsOptions),
    NO_PHOTOS_GUIDANCE,
  );
});

test("generationMessages threads the same option", () => {
  const prompt = "A licensed plumber for home repairs";
  const off = generationMessages(prompt, null)[0].content;
  const on = generationMessages(prompt, null, undefined, [], [], assetsOptions)[0].content;
  assert.match(off, /NO PHOTOS are available/);
  assert.match(on, /PHOTOS AVAILABLE/);
});

test("opt-in pre-resolve serves the expanded industry guidance promised", async () => {
  const bytes = new Uint8Array(64);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  const { createHash } = await import("node:crypto");
  const catalog = [
    {
      id: "home-services.hero",
      industry: "home-services",
      slot: "hero",
      title: "Kitchen Plumber Tap",
      creator: "Test Creator",
      license: "Pixabay Content License",
      licenseVersion: null,
      source: "Pixabay",
      variants: [
        {
          width: 600,
          height: 400,
          bytes: bytes.length,
          base64Chars: Math.ceil(bytes.length / 3) * 4,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          path: "photos/home-services/hero-test-600.webp",
        },
      ],
    },
  ];
  const calls = [];
  const out = await resolveCuratedPhotosAsync(
    '<html><body><h1>A licensed plumber for home repairs</h1><img data-slot="hero" data-subject="kitchen plumber tap" alt="Kitchen plumber tap"></body></html>',
    {
      catalog,
      assets: {
        async fetch(request) {
          calls.push(new URL(request.url).pathname);
          return new Response(bytes);
        },
      },
      baseUrl: "https://example.invalid/",
    },
  );
  assert.equal(out.used.length, 1);
  assert.deepEqual(calls, ["/photos/home-services/hero-test-600.webp"]);
  assert.ok(!out.html.includes("/photos/"));
});

test("expanded guidance advertises only slots the ASSETS catalog can serve (#165 P0)", async () => {
  const { adaptPixabayCatalog } = await import("../src/pixabay-catalog-adapter.mjs");
  const { PIXABAY_PHOTO_CATALOG } = await import("../public/pixabay-photos.js");
  const eligible = new Set(adaptPixabayCatalog(PIXABAY_PHOTO_CATALOG).assets.map((a) => a.id));
  assert.equal(eligible.size, 30);
  // Legacy-only industries: flag off keeps legacy guidance exactly;
  // flag on must not promise slots the resolver cannot serve.
  for (const prompt of [
    "A dessert cafe serving cakes and coffee",
    "A florist shop selling bouquets",
  ]) {
    assert.match(photoGuidance(prompt), /PHOTOS AVAILABLE/, prompt);
    assert.equal(photoGuidance(prompt, assetsOptions), NO_PHOTOS_GUIDANCE, prompt);
  }
  // Every slot advertised in expanded mode exists in the adapted catalog.
  const cases = [
    ["A licensed plumber for home repairs", "home-services"],
    ["A boutique hotel with rooms", "hotel"],
    ["A yoga and fitness studio", "fitness"],
  ];
  for (const [prompt, industry] of cases) {
    const guidance = photoGuidance(prompt, assetsOptions);
    assert.match(guidance, /PHOTOS AVAILABLE/, prompt);
    const slots = [...guidance.matchAll(/data-slot="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(slots.length > 0, prompt);
    for (const slot of slots) assert.ok(eligible.has(industry + "." + slot), industry + "." + slot);
  }
});

test("swapped library/photoOptions args degrade safely", () => {
  const prompt = "A licensed plumber for home repairs";
  // photoOptions mistakenly in the library slot: no throw, no leak,
  // legacy guidance (expanded option not in its validated position).
  const swapped = generationMessages(prompt, null, undefined, [], assetsOptions, []);
  assert.match(swapped[0].content, /NO PHOTOS are available/);
  assert.doesNotMatch(swapped[1].content, /libraryFeatures|assets/);
  // library picks still thread when correctly placed, flag off.
  const picks = [{ kind: "gallery", pattern: "grid", variant: "masonry" }];
  const ok = generationMessages(prompt, null, undefined, [], picks, null);
  assert.match(ok[1].content, /libraryFeatures/);
  assert.match(ok[0].content, /NO PHOTOS are available/);
});
