import assert from "node:assert/strict";
import test from "node:test";
import { listCuratedPhotos, replaceWithUpload, swapCuratedPhoto } from "../public/photo-swap.js";
import { resolveCuratedPhotos, CREDITS_ATTRIBUTE } from "../public/curated-photos.js";
import { listPhotoSlots } from "../public/lw-photo-slots.mjs";
import { repairDocument } from "../public/design.js";

const page = (body) =>
  `<!doctype html><html><head><title>Ember cafe</title></head><body><h1>Ember bakery cafe</h1>${body}</body></html>`;
const cafe = resolveCuratedPhotos(
  page(
    '<img data-slot="hero" class="hero" loading="lazy"><img data-slot="product-1" class="card">',
  ),
).html;

test("lists curated photos with same-industry alternatives not already on the page", () => {
  const photos = listCuratedPhotos(cafe);
  assert.deepEqual(
    photos.map((p) => p.id),
    ["dessert-cafe.hero", "dessert-cafe.product-1"],
  );
  assert.deepEqual(
    photos[0].alternatives.map((a) => a.id),
    ["dessert-cafe.product-2", "dessert-cafe.product-3"],
  );
  assert.equal(listCuratedPhotos("<html></html>").length, 0);
  assert.equal(listCuratedPhotos(null).length, 0);
});

test("a swap embeds the new photo truthfully and rebuilds the credits", () => {
  const out = swapCuratedPhoto(cafe, 0, "dessert-cafe.product-2");
  assert.equal(out.ok, true);
  assert.deepEqual(
    listCuratedPhotos(out.html).map((p) => p.id),
    ["dessert-cafe.product-2", "dessert-cafe.product-1"],
  );
  const tag = out.html.match(/<img\b[^>]*>/i)[0];
  assert.match(tag, /class="hero"/);
  assert.match(tag, /loading="lazy"/);
  assert.match(tag, /data-slot="product-2"/);
  assert.match(tag, /alt="Illustrative stock photo: cake"/);
  assert.doesNotMatch(tag, /data-subject/);
  // One credits footer, naming the new photo and not the old one.
  const footers = out.html.match(new RegExp(CREDITS_ATTRIBUTE, "g"));
  assert.equal(footers.length, 1);
  assert.match(out.html, /“cake”/);
  assert.doesNotMatch(out.html, /Croissant Coffee/);
  // Stable: resolving again changes nothing, and repair keeps the photo.
  assert.equal(resolveCuratedPhotos(out.html).html, out.html);
  const repaired = repairDocument(out.html);
  assert.equal(repaired.report.unsupported, 0);
  assert.equal(listCuratedPhotos(repaired.html).length, 2);
  assert.ok(out.html.length <= 160000);
});

test("remove deletes the photo and its credit", () => {
  const out = swapCuratedPhoto(cafe, 1, null);
  assert.equal(out.ok, true);
  assert.deepEqual(
    listCuratedPhotos(out.html).map((p) => p.id),
    ["dessert-cafe.hero"],
  );
  assert.doesNotMatch(out.html, /Homemade cookies/);
  const none = swapCuratedPhoto(swapCuratedPhoto(out.html, 0, null).html, 0, null);
  assert.deepEqual(none, { ok: false, reason: "no_photo" });
});

test("swaps outside the rules are refused without changing anything", () => {
  assert.deepEqual(swapCuratedPhoto(cafe, 0, "florist.hero"), { ok: false, reason: "not_allowed" });
  assert.deepEqual(swapCuratedPhoto(cafe, 0, "dessert-cafe.product-1"), {
    ok: false,
    reason: "already_used",
  });
  assert.deepEqual(swapCuratedPhoto(cafe, 0, "nope"), { ok: false, reason: "not_allowed" });
  assert.deepEqual(swapCuratedPhoto(cafe, 5, "dessert-cafe.product-2"), {
    ok: false,
    reason: "no_photo",
  });
  assert.deepEqual(swapCuratedPhoto(cafe, "0", "dessert-cafe.product-2"), {
    ok: false,
    reason: "no_photo",
  });
  // Swapping a photo for itself is allowed and keeps the page valid.
  assert.equal(swapCuratedPhoto(cafe, 0, "dessert-cafe.hero").ok, true);
});

test("a swap that cannot fit the document cap is refused; a smaller one fits", () => {
  // Near the 160,000-char cap with the hero at its small variant.
  const big = resolveCuratedPhotos(
    page('<img data-slot="hero">' + "<p>" + "x".repeat(133000) + "</p>"),
  ).html;
  assert.deepEqual(
    listCuratedPhotos(big).map((p) => p.id),
    ["dessert-cafe.hero"],
  );
  assert.deepEqual(swapCuratedPhoto(big, 0, "dessert-cafe.product-1"), {
    ok: false,
    reason: "does_not_fit",
  });
  const smaller = swapCuratedPhoto(big, 0, "dessert-cafe.product-3");
  assert.equal(smaller.ok, true);
  assert.ok(smaller.html.length <= 160000);
});

test("near the cap, a swap that would evict a different photo is refused", () => {
  const near = (n) =>
    resolveCuratedPhotos(
      page(
        '<img data-slot="product-1"><img data-slot="product-3">' + "<p>" + "x".repeat(n) + "</p>",
      ),
    ).html;
  // Swapping product-3 for the larger product-2 pushes the page over the cap;
  // the resolver would evict product-1 (the largest, unrelated) to make room.
  const tight = near(116000);
  assert.deepEqual(
    listCuratedPhotos(tight).map((p) => p.id),
    ["dessert-cafe.product-1", "dessert-cafe.product-3"],
  );
  assert.deepEqual(swapCuratedPhoto(tight, 1, "dessert-cafe.product-2"), {
    ok: false,
    reason: "does_not_fit",
  });
  // With room, the same swap keeps both photos, in order, and both credits.
  const roomy = swapCuratedPhoto(near(110000), 1, "dessert-cafe.product-2");
  assert.equal(roomy.ok, true);
  assert.deepEqual(
    listCuratedPhotos(roomy.html).map((p) => p.id),
    ["dessert-cafe.product-1", "dessert-cafe.product-2"],
  );
  assert.match(roomy.html, /“Homemade cookies”/);
  assert.match(roomy.html, /“cake”/);
  assert.ok(roomy.html.length <= 160000);
});

const UPLOAD = "data:image/webp;base64," + "QUJD".repeat(500);

test("the person's own photo replaces a curated one and drops its stock credit", () => {
  const out = replaceWithUpload(cafe, 0, UPLOAD, { alt: "Our <shop>", width: 800, height: 600 });
  assert.equal(out.ok, true);
  const tag = out.html.match(/<img\b[^>]*>/i)[0];
  assert.match(tag, /class="hero"/);
  assert.match(tag, /alt="Our &lt;shop&gt;"/);
  assert.match(tag, /width="800" height="600"/);
  assert.doesNotMatch(tag, /data-slot|data-subject/);
  assert.ok(out.html.includes(UPLOAD));
  // Only the remaining curated photo is listed and credited.
  assert.deepEqual(
    listCuratedPhotos(out.html).map((p) => p.id),
    ["dessert-cafe.product-1"],
  );
  assert.doesNotMatch(out.html, /Croissant Coffee/);
  assert.match(out.html, /Homemade cookies/);
  // Stable under re-resolve and repair: the upload is never treated as stock.
  assert.equal(resolveCuratedPhotos(out.html).html, out.html);
  assert.ok(repairDocument(out.html).html.includes(UPLOAD));
});

test("uploads that are not images, too big, or for a missing photo are refused", () => {
  for (const bad of [
    "https://example.com/a.jpg",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/webp;base64,@@",
    null,
  ])
    assert.deepEqual(replaceWithUpload(cafe, 0, bad), { ok: false, reason: "invalid_image" });
  assert.deepEqual(replaceWithUpload(cafe, 9, UPLOAD), { ok: false, reason: "no_photo" });
  const huge = "data:image/webp;base64," + "A".repeat(170000);
  assert.deepEqual(replaceWithUpload(cafe, 0, huge), { ok: false, reason: "does_not_fit" });
});

test("near the cap, the person's own image next to two curated photos is never lost (LW121 Muse P1)", () => {
  const mine = "data:image/webp;base64," + "TUlO".repeat(4000); // 16 KB, not curated
  const near = (n) =>
    resolveCuratedPhotos(
      page(
        `<img alt="Our shop" src="${mine}"><img data-slot="product-1"><img data-slot="product-3"><p>${"x".repeat(n)}</p>`,
      ),
    ).html;
  for (const n of [94000, 98000, 100000, 104000]) {
    const doc = near(n);
    if (!doc.includes(mine) || listCuratedPhotos(doc).length !== 2) continue;
    for (const out of [
      swapCuratedPhoto(doc, 1, "dessert-cafe.product-2"),
      replaceWithUpload(doc, 0, "data:image/webp;base64," + "VVBM".repeat(3000)),
    ]) {
      if (out.ok) {
        assert.ok(out.html.includes(mine), "own image kept at " + n);
        assert.ok(out.html.length <= 160000);
      } else assert.equal(out.reason, "does_not_fit", String(n));
    }
  }
  // Pin the upload branch with a refusal (LW121 Muse P2): an upload larger
  // than the curated photo it replaces, at a size where it can't fit
  // without evicting something, is refused, and nothing else is lost.
  let refusedUpload = 0;
  for (const n of [94000, 98000, 100000, 104000]) {
    const doc = near(n);
    if (!doc.includes(mine) || listCuratedPhotos(doc).length !== 2) continue;
    const big = "data:image/webp;base64," + "QklH".repeat(16000); // 64 KB
    const out = replaceWithUpload(doc, 0, big);
    if (out.ok) {
      assert.ok(out.html.includes(mine) && out.html.length <= 160000, String(n));
    } else {
      assert.equal(out.reason, "does_not_fit", String(n));
      refusedUpload++;
    }
  }
  assert.ok(refusedUpload > 0, "the sweep includes a refused upload");
  // At least one size in the sweep is tight enough to refuse, and the
  // refusal leaves the caller's draft as it was (pure function).
  const tight = near(104000);
  const before = tight;
  swapCuratedPhoto(tight, 1, "dessert-cafe.product-2");
  assert.equal(tight, before);
});

test("captions go with their photo: dropped on swap and upload, figure removed with the photo", () => {
  const withFigure = resolveCuratedPhotos(
    page(
      '<figure class="f"><img data-slot="hero"><figcaption>Our croissants, baked daily</figcaption></figure><img data-slot="product-1">',
    ),
  ).html;
  const swapped = swapCuratedPhoto(withFigure, 0, "dessert-cafe.product-2");
  assert.equal(swapped.ok, true);
  assert.doesNotMatch(swapped.html, /Our croissants/);
  assert.match(swapped.html, /<figure class="f"><img/);
  const removed = swapCuratedPhoto(withFigure, 0, null);
  assert.equal(removed.ok, true);
  assert.doesNotMatch(removed.html, /<figure class="f"|Our croissants/);
  const uploaded = replaceWithUpload(withFigure, 0, UPLOAD, { alt: "Our counter" });
  assert.equal(uploaded.ok, true);
  assert.doesNotMatch(uploaded.html, /Our croissants/);
  // A photo outside any figure leaves other figures alone.
  const other = swapCuratedPhoto(withFigure, 1, null);
  assert.match(other.html, /Our croissants/);
});

test("own photo before curated photos: documentPosition finds the selected photo, not the next one", () => {
  // Regression (Dec 31 V8 parity audit): slot positions count every <img>,
  // curated positions count curated photos only. Indexing the curated
  // list by a slot position offered/swapped the NEXT curated photo when
  // the person's own photo came first.
  const mine = "data:image/webp;base64," + "TUlO".repeat(100);
  const doc = resolveCuratedPhotos(
    page(`<img alt="Our shop" src="${mine}"><img data-slot="hero"><img data-slot="product-1">`),
  ).html;
  const slots = listPhotoSlots(doc);
  assert.equal(slots.length, 3);
  const heroSlot = slots[1];
  assert.equal(heroSlot.position, 1, "slot position counts the own photo");
  const curated = listCuratedPhotos(doc);
  assert.deepEqual(
    curated.map((c) => [c.id, c.position, c.documentPosition]),
    [
      ["dessert-cafe.hero", 0, 1],
      ["dessert-cafe.product-1", 1, 2],
    ],
  );
  const entry = curated.find((c) => c.documentPosition === heroSlot.position);
  assert.equal(entry.id, "dessert-cafe.hero");
  assert.deepEqual(
    entry.alternatives.map((a) => a.id),
    ["dessert-cafe.product-2", "dessert-cafe.product-3"],
  );
  const out = swapCuratedPhoto(doc, entry.position, "dessert-cafe.product-2");
  assert.equal(out.ok, true);
  assert.deepEqual(
    listCuratedPhotos(out.html).map((c) => c.id),
    ["dessert-cafe.product-2", "dessert-cafe.product-1"],
    "the selected hero swapped; product-1 untouched",
  );
  assert.ok(out.html.includes(mine), "own photo kept");
});
