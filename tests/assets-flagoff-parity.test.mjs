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
  for (const bad of [
    null,
    undefined,
    {},
    { assets: {} },
    { assets: { fetch: 1 } },
    "true",
  ])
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
  assert.equal(
    photoGuidance("A licensed plumber for home repairs"),
    NO_PHOTOS_GUIDANCE,
  );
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
  const on = generationMessages(prompt, null, undefined, [], assetsOptions)[0]
    .content;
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
