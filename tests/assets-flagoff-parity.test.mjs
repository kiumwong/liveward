// #165 step-2b flag-off parity (Dot review on PR #187): expanded
// detection/guidance is selected only by the validated ASSETS option;
// absent or malformed options keep exact legacy prompts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  generationMessages,
  hasAssetsPhotoOptions,
  NO_PHOTOS_GUIDANCE,
  PHOTO_MENU,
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
  // Every business gets the same full menu; the model picks from it.
  for (const prompt of [
    "A licensed plumber for home repairs",
    "Coffee and flowers for a dessert cafe",
    "Un apiculteur en Provence",
  ]) {
    const guidance = photoGuidance(prompt, assetsOptions);
    assert.match(guidance, /home-services: plumber-fixing-a-kitchen-tap/);
    assert.match(guidance, /jars-of-honey/);
    assert.doesNotMatch(guidance, /NO PHOTOS/);
  }
});

test("generationMessages threads the same option", () => {
  const prompt = "A licensed plumber for home repairs";
  const off = generationMessages(prompt, null)[0].content;
  const on = generationMessages(prompt, null, undefined, [], [], assetsOptions)[0].content;
  assert.match(off, /NO PHOTOS are available/);
  assert.match(on, /PHOTOS \(kind of business: photo names\)/);
  // The illustration-by-default rule goes with the switch on, and only then.
  assert.match(off, /For an original illustration instead/);
  assert.doesNotMatch(on, /For an original illustration instead|data-slot/);
  assert.match(on, /never drawings/);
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

test("the photo menu names every catalog photo once, and only those (#165 P0)", async () => {
  const { adaptPixabayCatalog } = await import("../src/pixabay-catalog-adapter.mjs");
  const { PIXABAY_PHOTO_CATALOG } = await import("../public/pixabay-photos.js");
  const { photoName } = await import("../src/curated-preresolve.mjs");
  const { assets, dropped } = adaptPixabayCatalog(PIXABAY_PHOTO_CATALOG);
  assert.deepEqual(dropped, []);
  const names = PHOTO_MENU.split("\n").flatMap((line) => line.split(": ")[1].split(", "));
  assert.deepEqual(names.sort(), assets.map(photoName).sort());
  assert.equal(new Set(names).size, names.length);
  // The menu is sent with every generation, so it is kept small.
  assert.ok(PHOTO_MENU.length < 4500, String(PHOTO_MENU.length));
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
