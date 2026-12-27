import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptPixabayCatalog } from "../src/pixabay-catalog-adapter.mjs";
import { isSafePhotoPath, preflightSelection } from "../src/photo-resolver.mjs";
import { PIXABAY_PHOTO_CATALOG } from "./fixtures/pixabay-photos-pr177-b0b94803.js";

const clone = () => JSON.parse(JSON.stringify(PIXABAY_PHOTO_CATALOG));

test("real #177 catalog module (b0b94803): all 30 assets / 40 variants adapt, none dropped", () => {
  const { assets, dropped } = adaptPixabayCatalog(PIXABAY_PHOTO_CATALOG);
  assert.equal(dropped.length, 0, JSON.stringify(dropped));
  assert.equal(assets.length, 30);
  assert.equal(
    assets.reduce((n, a) => n + a.variants.length, 0),
    40,
  );
  for (const a of assets) {
    assert.equal(a.displayTitle.length > 0, true);
    assert.equal(a.licenseVersion, null); // omitted in module, never printed
    for (const v of a.variants) {
      assert.equal(isSafePhotoPath(v.path), true, v.path);
      assert.ok(v.path.includes(`-${v.sha256.slice(0, 8)}-`), v.path);
    }
  }
});

test("adapted catalog preflights through the slice-2 resolver within page budget", () => {
  const { assets } = adaptPixabayCatalog(PIXABAY_PHOTO_CATALOG);
  for (const industry of new Set(assets.map((a) => a.industry))) {
    let remaining = 110000;
    for (const slot of ["hero", "product-1", "product-2"]) {
      const { plan, fallback } = preflightSelection(
        assets,
        { slot, assetId: `${industry}.${slot}` },
        remaining,
      );
      assert.ok(plan, `${industry}.${slot}: ${fallback?.reason}`);
      remaining -= plan.cost;
    }
    assert.ok(remaining >= 0, industry);
  }
});

test("fail-closed: tampered license, screening, attribution, path, sha, caps, dupes drop the asset", () => {
  const cases = [
    (c) => {
      c[0].license = "CC0";
    },
    (c) => {
      c[0].screening.aiGeneratedTag = true;
    },
    (c) => {
      c[0].attribution = "stock photo";
    },
    (c) => {
      c[0].displayTitle = "  ";
    },
    (c) => {
      c[0].variants[0].path = "photos/../secret.webp";
    },
    (c) => {
      c[0].variants[0].path = c[0].variants[0].path.replace("-800", "-801");
    },
    (c) => {
      c[0].variants[0].sha256 = "0".repeat(64);
    }, // sha8 no longer matches path
    (c) => {
      c[0].variants[0].sha256 = "xyz";
    },
    (c) => {
      c[0].variants[0].bytes += 30000;
      c[0].variants[0].base64Chars += 40000;
    },
    (c) => {
      c[1].sourceId = c[0].sourceId;
    },
    (c) => {
      c[0].industry = "unknown";
    },
  ];
  for (const mutate of cases) {
    const c = clone();
    mutate(c);
    const { assets, dropped } = adaptPixabayCatalog(c);
    assert.equal(assets.length, 29);
    assert.equal(dropped.length, 1);
  }
  assert.deepEqual(adaptPixabayCatalog(null).dropped, [{ id: null, reason: "catalog-not-array" }]);
  // Old 56af8db0 scheme (industry.slot directory) no longer adapts.
  const old = clone();
  old[0].variants[0].path = `photos/${old[0].id}/800.webp`;
  assert.equal(adaptPixabayCatalog(old).assets.length, 29);
});

test("safe path is back to the strict plan scheme (no dot directory)", () => {
  assert.equal(isSafePhotoPath("photos/home-services/hero-228010-f0c1b3bd-800.webp"), true);
  for (const p of [
    "photos/home-services.hero/800.webp",
    "photos/a.b.c/800.webp",
    "photos/../800.webp",
    "/photos/home-services/hero-1-800.webp",
    "photos/home-services/hero-1-800.webp/x",
  ])
    assert.equal(isSafePhotoPath(p), false, p);
});
