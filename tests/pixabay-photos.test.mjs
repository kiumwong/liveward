// The inert Pixabay photo set under public/photos (#165). Nothing reads these
// files until the ASSETS switch; these tests pin the catalog <-> file parity,
// the provenance record, the license allowlist and the per-asset caps the
// switch relies on.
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
const SLOTS = ["hero", "product-1", "product-2"];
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

test("pixabay set: 30 assets, hero + two products for each of 10 industries", () => {
  assert.equal(catalog.assets.length, 30);
  const ids = catalog.assets.map((a) => a.id).sort();
  const expected = INDUSTRIES.flatMap((i) => SLOTS.map((s) => `${i}.${s}`)).sort();
  assert.deepEqual(ids, expected);
  for (const a of catalog.assets) assert.equal(a.id, `${a.industry}.${a.slot}`);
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
      // 600 is required; 800 ships only when it fits its cap.
      assert.ok(widths.includes(600), a.id);
      assert.ok(
        widths.every((w) => w === 800 || w === 600),
        a.id,
      );
    } else {
      assert.equal(widths.length, 1, a.id);
      assert.ok(widths[0] === 600 || widths[0] === 480, a.id);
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
      const cap = a.slot === "hero" && v.width === 800 ? 45000 : 28000;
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

test("pixabay set: inert, nothing in src or public reads it yet", () => {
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
  assert.deepEqual(offenders, []);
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
  for (const p of [
    "/" + path,
    "/photos",
    "/photos/",
    "//" + path,
    "/PHOTOS/x.webp",
    "/%70hotos/x.webp",
    "/photos%2Fx.webp",
  ]) {
    const r = await worker.fetch(new Request("https://liveward.example" + p), env);
    assert.equal(r.status, 404, p);
  }
  assert.equal(assetFetches, 0);
  for (const p of ["/photo-swap.js", "/photosx", "/pixabay-photos.js"])
    assert.equal(isStockPhotoPath(p), false, p);
});
