// #165 founder upload report (Dec 30): legacy photo upload errors went to
// the hidden landing #status, HEIC was rejected outright, and the fixed
// 1000px/WebP encode silently exceeded the 160,000-char document limit
// for detailed photos. These guards keep feedback visible in the Photos
// panel, HEIC selectable with a plain fallback message, and uploads on
// the shared budget-aware downscaler.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  downscaleUpload,
  isHeicFile,
  isSupportedUpload,
  planDownscale,
  uploadBudgetChars,
} from "../public/lw-photo-upload.mjs";

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("HEIC is recognised by type and by file name", () => {
  assert.equal(isHeicFile({ type: "image/heic", name: "x" }), true);
  assert.equal(isHeicFile({ type: "", name: "IMG_0001.HEIC" }), true);
  assert.equal(isHeicFile({ type: "image/jpeg", name: "a.jpg" }), false);
  assert.equal(isSupportedUpload({ type: "image/heif", name: "a.heif" }), true);
  assert.equal(isSupportedUpload({ type: "image/gif", name: "a.gif" }), false);
  assert.equal(isSupportedUpload({ type: "image/svg+xml", name: "a.svg" }), false);
});

test("upload budget respects the document limit and caps one photo", () => {
  assert.equal(uploadBudgetChars(1000, 0), 120000);
  assert.equal(uploadBudgetChars(155000, 0), 4488);
  assert.ok(uploadBudgetChars(100000, 90000) > uploadBudgetChars(100000, 0));
});

test("downscale plan never upscales and caps the longest side", () => {
  assert.equal(planDownscale(800, 600).resized, false);
  assert.equal(planDownscale(4000, 3000).width, 1600);
});

test("oversize and unsupported files are refused with named reasons", async () => {
  const big = { type: "image/jpeg", name: "a.jpg", size: 26 * 1024 * 1024 };
  assert.deepEqual(await downscaleUpload(big, { budgetChars: 120000 }), {
    ok: false,
    reason: "too_large",
  });
  const gif = { type: "image/gif", name: "a.gif", size: 1000 };
  assert.deepEqual(await downscaleUpload(gif, { budgetChars: 120000 }), {
    ok: false,
    reason: "unsupported_type",
  });
  const jpeg = { type: "image/jpeg", name: "a.jpg", size: 1000 };
  assert.deepEqual(await downscaleUpload(jpeg, { budgetChars: 100 }), {
    ok: false,
    reason: "page_too_full",
  });
});

test("photo feedback is visible inside the Photos panel", async () => {
  const [html, app] = await Promise.all([read("../public/index.html"), read("../public/app.js")]);
  const panel = html.slice(html.indexOf('id="photosPanel"'));
  assert.match(panel, /id="photoStatus"[^>]*aria-live="polite"/);
  assert.match(panel, /id="imageUpload"[^>]*image\/heic/);
  assert.match(app, /function photoStatus\(message, isError = false\)/);
  // Legacy upload paths report through photoStatus, not the hidden #status.
  assert.match(app, /photoStatus\(e\.message, true\)/);
  assert.match(app, /compressUpload\(chosen, photo\.src\.length\)/);
  assert.doesNotMatch(app, /under 8 MB/);
});
