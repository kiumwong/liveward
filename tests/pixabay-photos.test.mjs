// The Pixabay photo set under public/photos (#165). Slice-2 step 2 wires
// exactly one approved import boundary (below) behind the default-off
// ASSETS_PHOTOS_ENABLED flag; these tests pin the catalog <-> file parity,
// the provenance record, the license allowlist, the per-asset caps and
// that boundary, so no other code can start reading the set unnoticed.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PIXABAY_PHOTO_CATALOG } from "../public/pixabay-photos.js";
import worker, { isStockPhotoPath } from "../src/worker.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const PHOTOS = join(ROOT, "public", "photos");
const catalog = { assets: PIXABAY_PHOTO_CATALOG };
// The slice-2 resolver's safe-path rule.
const SAFE_PATH = /^photos\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/;

const INDUSTRIES = [
  "beauty-wellness",
  "creative-studio",
  "education",
  "events",
  "fitness",
  "home-services",
  "hotel",
  "professional",
  "real-estate",
  "retail",
];
const SLOTS = ["hero", "product-1", "product-2", "product-3"];
const base64Chars = (bytes) => Math.ceil(bytes / 3) * 4;

function webpSize(buf) {
  // RIFF....WEBP, then a VP8 / VP8L / VP8X chunk carrying the canvas size.
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.toString("ascii", 8, 12), "WEBP");
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    const b = buf.readUInt32LE(21);
    return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  throw new Error(`unknown WebP chunk ${chunk}`);
}

test("pixabay set: ids are group.slot, unique, and every group starts with a hero", () => {
  assert.equal(catalog.assets.length, 130);
  const ids = catalog.assets.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(catalog.assets.map((a) => a.sourceId)).size, ids.length);
  for (const a of catalog.assets) {
    assert.equal(a.id, `${a.industry}.${a.slot}`);
    assert.ok(SLOTS.includes(a.slot), a.id);
    assert.ok(ids.includes(a.industry + ".hero"), a.id);
  }
  // A page with nothing closer falls back to this group.
  assert.ok(ids.includes("general.hero"));
  for (const industry of INDUSTRIES) assert.ok(ids.includes(industry + ".hero"), industry);
});

test("pixabay set: every asset has a complete provenance record and the allowed license", () => {
  for (const a of catalog.assets) {
    for (const key of [
      "title",
      "displayTitle",
      "creator",
      "creatorUrl",
      "sourceUrl",
      "licenseUrl",
      "attribution",
      "retrieved",
      "verified",
      "evidenceUrl",
    ]) {
      assert.ok(typeof a[key] === "string" && a[key].length > 0, `${a.id} missing ${key}`);
    }
    assert.equal(a.source, "pixabay");
    assert.equal(a.license, "Pixabay Content License");
    assert.equal(a.licenseUrl, "https://pixabay.com/service/license-summary/");
    assert.ok(Number.isInteger(a.sourceId) && a.sourceId > 0, a.id);
    assert.match(
      a.sourceUrl,
      new RegExp(`^https://pixabay\\.com/photos/[a-z0-9-]+-${a.sourceId}/$`),
    );
    assert.match(a.creatorUrl, /^https:\/\/pixabay\.com\/users\/[A-Za-z0-9_-]+-\d+\/$/);
    assert.match(a.verified, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(a.attribution.includes(a.creator) && a.attribution.includes("Pixabay"), a.id);
    // Screened as a real photograph with no "ai generated" tag.
    assert.deepEqual(a.screening, { type: "photo", aiGeneratedTag: false });
    // The catalog never carries a provider download URL to fetch at runtime.
    assert.equal(a.directUrl, undefined);
    assert.ok(!JSON.stringify(a).includes("pixabay.com/get/"), a.id);
  }
});

test("pixabay set: each variant file exists, is WebP of the recorded size and fits its cap", () => {
  for (const a of catalog.assets) {
    const widths = a.variants.map((v) => v.width);
    if (a.slot === "hero") {
      // A large variant for the hero and a smaller one for tight pages. Very
      // detailed photos step down in width to fit the size cap.
      assert.ok(widths.length >= 1 && widths.length <= 2, a.id);
      assert.ok(
        widths.every((w) => [800, 720, 640, 600, 480, 400].includes(w)),
        a.id,
      );
      assert.ok(widths[0] >= 600, a.id);
    } else {
      assert.equal(widths.length, 1, a.id);
      assert.ok([600, 480, 400].includes(widths[0]), a.id);
    }
    for (const v of a.variants) {
      assert.match(v.path, SAFE_PATH);
      assert.equal(
        v.path,
        `photos/${a.industry}/${a.slot}-${a.sourceId}-${v.sha256.slice(0, 8)}-${v.width}.webp`,
      );
      const buf = readFileSync(join(ROOT, "public", v.path));
      assert.equal(createHash("sha256").update(buf).digest("hex"), v.sha256, v.path);
      assert.equal(buf.length, v.bytes, v.path);
      assert.deepEqual(webpSize(buf), { width: v.width, height: v.height }, v.path);
      assert.equal(v.base64Chars, base64Chars(buf.length), v.path);
      const cap = a.slot === "hero" && v.width > 600 ? 45000 : 28000;
      assert.equal(v.capBase64Chars, cap, v.path);
      assert.ok(v.base64Chars <= cap, `${v.path} ${v.base64Chars} > ${cap}`);
    }
  }
});

test("pixabay set: no stray files under public/photos", () => {
  const listed = new Set(catalog.assets.flatMap((a) => a.variants.map((v) => v.path)));
  const found = [];
  for (const entry of readdirSync(PHOTOS)) {
    const full = join(PHOTOS, entry);
    if (statSync(full).isDirectory()) {
      for (const file of readdirSync(full)) found.push(`photos/${entry}/${file}`);
    } else {
      assert.fail(`stray file public/photos/${entry}`);
    }
  }
  assert.deepEqual(found.sort(), [...listed].sort());
});

test("pixabay set: only the approved slice-2 import boundary reads it", () => {
  // Approved boundary (Dot review on #183): src/generation.mjs imports the
  // catalog for flag-gated Worker pre-resolution, and
  // src/pixabay-catalog-adapter.mjs derives each variant's expected
  // photos/... path to validate it. Nothing else in src or public may
  // reference the catalog or a photos/ path; widening this list needs the
  // same review as the switch itself. Behavior (flag off = bundled output
  // and zero ASSETS fetches; flag on = embedded bytes only) is pinned in
  // tests/assets-photos-wiring.test.mjs.
  const roots = [join(ROOT, "src"), join(ROOT, "public")];
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (full === PHOTOS || entry === "pixabay-photos.js") continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.(m?js|html)$/.test(entry) &&
        /["'`]\/?photos\/|pixabay-photos/.test(readFileSync(full, "utf8"))
      )
        offenders.push(full.slice(ROOT.length));
    }
  };
  roots.forEach(walk);
  // #69 (founder decision Dec 31, photos in section layouts): the section
  // renderer reads the same adapted catalog, metadata only, to check a stored
  // section photo's id and take its alt text and credit. It never names a
  // photos/ path or reads a photo file; the bytes are stored in the revision.
  assert.deepEqual(offenders.sort(), [
    "src/generation.mjs",
    "src/pixabay-catalog-adapter.mjs",
    "src/section-render.mjs",
  ]);
  const renderer = readFileSync(join(ROOT, "src/section-render.mjs"), "utf8");
  assert.deepEqual(renderer.match(/pixabay-photos/g), ["pixabay-photos"]);
  assert.doesNotMatch(renderer, /["'`]\/?photos\//);
  assert.doesNotMatch(renderer, /\.fetch\(|env\.ASSETS|\bASSETS\b/);
  // The boundary stays narrow inside those two files: generation's only
  // reference is the catalog import (never a photos/ path literal), and
  // the adapter never imports the catalog module itself.
  const generation = readFileSync(join(ROOT, "src/generation.mjs"), "utf8");
  assert.deepEqual(generation.match(/pixabay-photos/g), ["pixabay-photos"]);
  assert.match(
    generation,
    /import \{ PIXABAY_PHOTO_CATALOG \} from "\.\.\/public\/pixabay-photos\.js";/,
  );
  assert.doesNotMatch(generation, /["'`]\/?photos\//);
  const adapter = readFileSync(join(ROOT, "src/pixabay-catalog-adapter.mjs"), "utf8");
  assert.doesNotMatch(adapter, /from\s+["'][^"']*pixabay-photos/);
});

test("pixabay set: the Worker never serves the photo files as standalone public files", async () => {
  let assetFetches = 0;
  const env = {
    ASSETS: {
      fetch: async () => {
        assetFetches += 1;
        return new Response("file");
      },
    },
  };
  const path = PIXABAY_PHOTO_CATALOG[0].variants[0].path;
  // Denied with the slice-2 flag off and on alike: pre-resolution embeds
  // bytes through env.ASSETS, it never opens a public /photos route.
  for (const flagEnv of [env, { ...env, ASSETS_PHOTOS_ENABLED: "true" }]) {
    for (const p of [
      "/" + path,
      "/photos",
      "/photos/",
      "//" + path,
      "/PHOTOS/x.webp",
      "/%70hotos/x.webp",
      "/photos%2Fx.webp",
    ]) {
      const r = await worker.fetch(new Request("https://liveward.example" + p), flagEnv);
      assert.equal(r.status, 404, p);
    }
  }
  assert.equal(assetFetches, 0);
  for (const p of ["/photo-swap.js", "/photosx", "/pixabay-photos.js"])
    assert.equal(isStockPhotoPath(p), false, p);
});
