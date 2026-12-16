// #165 slice-2 step 2 wiring tests: Worker ASSETS pre-resolution,
// embedded-only thumbnails, preview leak guard. Mock ASSETS only;
// no network, no inference, flag-off behavior is covered by the
// existing generation tests (photoOptions absent = today's path).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolveCuratedPhotosAsync } from "../src/curated-preresolve.mjs";
import { resolvePhotoThumbnails } from "../src/photo-resolver.mjs";
import { previewLeaks } from "../public/curated-preview.js";
import { isSafeThumbnailSrc } from "../public/photos-panel-thumbnails.js";

const bytes = new Uint8Array(64);
bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
const sha256 = createHash("sha256").update(bytes).digest("hex");
const catalog = [
  {
    id: "dessert-cafe.hero",
    industry: "dessert-cafe",
    slot: "hero",
    title: "Croissant Coffee",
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
        sha256,
        path: "photos/dessert-cafe/hero-test-600.webp",
      },
    ],
  },
];
const mockAssets = (calls) => ({
  async fetch(request) {
    calls.push(new URL(request.url).pathname);
    return new Response(bytes);
  },
});

test("pre-resolve embeds via ASSETS with marker and credits, no /photos URL", async () => {
  const calls = [];
  const out = await resolveCuratedPhotosAsync(
    `<html><body><h1>Sweet Tooth dessert cafe</h1><img data-slot="hero"></body></html>`,
    { catalog, assets: mockAssets(calls), baseUrl: "https://example.invalid/" },
  );
  assert.equal(out.used.length, 1);
  assert.match(out.html, /src="data:image\/webp;base64,/);
  assert.ok(out.html.includes('data-liveward-asset="dessert-cafe.hero"'));
  assert.ok(!out.html.includes("/photos/"));
  assert.match(out.html, /data-liveward-credits/);
  assert.match(out.html, /Pixabay Content License/);
  assert.deepEqual(calls, ["/photos/dessert-cafe/hero-test-600.webp"]);
  assert.deepEqual(previewLeaks(out.html), []);
});

test("ASSETS failure omits slot, never leaks a /photos URL", async () => {
  const out = await resolveCuratedPhotosAsync(`<body>dessert cafe <img data-slot="hero"></body>`, {
    catalog,
    assets: {
      async fetch() {
        return new Response("no", { status: 404 });
      },
    },
    baseUrl: "https://example.invalid/",
  });
  assert.equal(out.used.length, 0);
  assert.ok(!out.html.includes("/photos/"));
  assert.deepEqual(previewLeaks(out.html), []);
});

test("thumbnails are embedded data URIs only", async () => {
  const calls = [];
  const thumbs = await resolvePhotoThumbnails({
    catalog,
    selections: [{ slot: "hero", assetId: "dessert-cafe.hero" }],
    assets: mockAssets(calls),
    baseUrl: "https://example.invalid/",
  });
  const list = Array.isArray(thumbs) ? thumbs : (thumbs.thumbnails ?? thumbs.embeds ?? []);
  assert.equal(list.length, 1);
  assert.ok(isSafeThumbnailSrc(list[0].src));
  assert.ok(!list[0].src.includes("/photos/"));
});

test("previewLeaks flags direct /photos references", () => {
  assert.ok(previewLeaks(`<img src="/photos/dessert-cafe/hero-test-600.webp">`).length > 0);
});
