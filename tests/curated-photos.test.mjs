import test from "node:test";
import assert from "node:assert/strict";
import {
  CURATED_CATALOG,
  MAX_DOCUMENT_CHARS,
  curatedSubjectMatches,
  detectCuratedIndustry,
  planCuratedEmbeds,
  stripCuratedPhotos,
  resolveCuratedPhotos,
  curatedCreditsFooter,
  validateCuratedCatalog,
  validateCuratedAsset,
} from "../public/curated-photos.js";
import { CURATED_PHOTO_DATA } from "../public/curated-photos-data.js";
import { CONTENT_CSP, DESIGN_BRIEF, repairDocument, repairSummary } from "../public/design.js";

const dessertDoc = (pad = "") =>
  `<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"><img data-slot="product-3" data-subject="strawberry cupcake" alt="Strawberry cupcake">${pad}</body></html>`;

const floristDoc = (pad = "") =>
  `<!doctype html><html><head><title>Bloom and Stem</title></head><body><h1>Bloom and Stem florist</h1><p>Fresh bouquets and flower arrangements.</p><img data-slot="hero" data-subject="flower shop storefront" alt="Flower shop"><img data-slot="product-1" data-subject="flower shop exterior" alt="Flower shop exterior"><img data-slot="product-2" data-subject="pink bouquet" alt="Bouquet">${pad}</body></html>`;

const techDoc =
  '<!doctype html><html><head><title>Northloop</title></head><body><h1>Northloop software</h1><p>Developer tools.</p><img data-slot="hero" data-subject="software dashboard" alt="Dashboard"></body></html>';

test("catalog: every bundled asset has complete CC0 provenance and valid WebP bytes", () => {
  assert.equal(CURATED_CATALOG.rejected.length, 0, JSON.stringify(CURATED_CATALOG.rejected));
  assert.equal(CURATED_CATALOG.assets.length, 14);
  for (const asset of CURATED_CATALOG.assets) {
    assert.equal(asset.license, "CC0");
    assert.equal(asset.licenseVersion, "1.0");
    assert.ok(asset.sourceUrl.startsWith("https://"));
    assert.ok(asset.licenseUrl.startsWith("https://"));
    assert.ok(asset.attribution.length > 10);
    assert.ok(asset.variants.length >= 1);
    for (const variant of asset.variants) {
      const bytes = Buffer.from(variant.base64, "base64");
      assert.equal(bytes.length, variant.bytes);
      assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
      assert.equal(bytes.subarray(8, 12).toString("ascii"), "WEBP");
    }
  }
  // The raw data module carries the same 14 assets (the logic file does not
  // silently drop any of them).
  assert.equal(CURATED_PHOTO_DATA.length, 14);
});

test("catalog: an asset without provenance fails closed, per asset", () => {
  const good = CURATED_CATALOG.assets[0];
  assert.equal(validateCuratedAsset(good), null);
  assert.match(validateCuratedAsset({ ...good, license: "CC BY" }), /not CC0/);
  assert.match(validateCuratedAsset({ ...good, licenseUrl: "" }), /missing licenseUrl/);
  assert.match(validateCuratedAsset({ ...good, attribution: "" }), /missing attribution/);
  assert.match(
    validateCuratedAsset({ ...good, variants: [{ ...good.variants[0], base64: "!!!not-base64" }] }),
    /base64/,
  );
  assert.match(
    validateCuratedAsset({ ...good, variants: [{ ...good.variants[0], bytes: 1 }] }),
    /byte count/,
  );
  const mixed = validateCuratedCatalog([
    good,
    { ...good, id: "dessert-cafe.hero", license: "CC BY" },
    { ...good, id: "broken", license: "" },
  ]);
  assert.equal(mixed.assets.length, 1);
  assert.equal(mixed.rejected.length, 2);
  assert.deepEqual(
    mixed.rejected.map((r) => r.id),
    ["dessert-cafe.hero", "broken"],
  );
});

test("industry detection is semantic, not a single keyword", () => {
  assert.equal(detectCuratedIndustry("a dessert patisserie with cakes"), "dessert-cafe");
  assert.equal(detectCuratedIndustry("sakura cupcakes and macarons"), "dessert-cafe");
  assert.equal(detectCuratedIndustry("our florist shop and bouquets"), "florist");
  assert.equal(detectCuratedIndustry("developer tools and dashboards"), null);
  assert.equal(detectCuratedIndustry(""), null);
  assert.equal(detectCuratedIndustry(null), null);
});

test("planner prefers more slots, then larger variants, deterministically", () => {
  const variants = (costs) => costs.map((cost, i) => ({ cost, label: "v" + i }));
  const plan = planCuratedEmbeds(
    [
      { key: "a", variants: variants([100, 60]) },
      { key: "b", variants: variants([50]) },
      { key: "c", variants: variants([40]) },
    ],
    150,
  );
  // a(60) + b(50) + c(40) = 150 fills all three; a(100) + b(50) = 150 fills two.
  assert.equal(plan.get("a").cost, 60);
  assert.equal(plan.get("b").cost, 50);
  assert.equal(plan.get("c").cost, 40);
  const tight = planCuratedEmbeds(
    [
      { key: "a", variants: variants([100, 60]) },
      { key: "b", variants: variants([50]) },
    ],
    110,
  );
  // a(60) + b(50) = 110 fills both; a(100) alone fills one.
  assert.equal(tight.get("a").cost, 60);
  assert.equal(tight.get("b").cost, 50);
  const none = planCuratedEmbeds([{ key: "a", variants: variants([100]) }], 10);
  assert.equal(none.get("a"), null);
  // Same input always plans the same way.
  assert.deepEqual(
    [...planCuratedEmbeds([{ key: "a", variants: variants([100, 60]) }], 100).entries()],
    [...planCuratedEmbeds([{ key: "a", variants: variants([100, 60]) }], 100).entries()],
  );
});

test("dessert site resolves hero plus three products under the cap", () => {
  const { html, report } = repairDocument(dessertDoc());
  assert.equal(report.curated.used.length, 4);
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-1", "product-2", "product-3"],
  );
  assert.equal(report.curated.unavailable.length, 0);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS, `document is ${html.length} chars`);
  for (const asset of CURATED_CATALOG.assets.filter((a) => a.industry === "dessert-cafe")) {
    assert.ok(
      html.includes(asset.variants[0].base64.slice(0, 60)),
      `dessert ${asset.slot} photo embedded`,
    );
  }
  assert.match(html, /data-liveward-credits/);
  assert.match(html, /Croissant Coffee/);
  assert.match(html, /Illustrative stock photos:/);
  assert.match(repairSummary(report), /Illustrative stock photos: Croissant Coffee/);
  // No external image source survives repair.
  assert.doesNotMatch(html, /<img[^>]+src="https?:/i);
  assert.doesNotMatch(html, /<img[^>]+src="\/[^"]/i);
});

test("florist site resolves all three photos in a small document", () => {
  const { html, report } = repairDocument(floristDoc());
  assert.equal(report.curated.used.length, 3);
  assert.equal(report.curated.unavailable.length, 0);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
  assert.match(html, /data-liveward-credits/);
});

test("florist site drops the lowest-priority product when the document is large", () => {
  const pad = "<p>" + "filler text ".repeat(1800) + "</p>";
  const doc = floristDoc(pad);
  assert.ok(doc.length > 20000, `fixture doc is ${doc.length} chars`);
  const { html, report } = repairDocument(doc);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS, `document is ${html.length} chars`);
  // Hero-800 + bouquet fits; Rotterdam (61k) does not, so it is omitted.
  assert.ok(report.curated.used.some((u) => u.slot === "hero"));
  assert.ok(report.curated.unavailable.some((u) => u.slot === "product-1"));
  assert.equal(report.curated.unavailable[0].reason, "document size budget");
  // The omitted slot leaves no img and no illustration behind.
  assert.doesNotMatch(html, /data-slot="product-1"/);
  assert.doesNotMatch(html, /Rotterdam/);
  assert.match(repairSummary(report), /Photos not included: florist product-1/);
});

test("a slot with no matching industry falls back to the illustration, not a photo", () => {
  const { html, report } = repairDocument(techDoc);
  assert.equal(report.curated?.used?.length ?? 0, 0);
  assert.match(html, /data:image\/svg\+xml,/);
  assert.doesNotMatch(html, /data:image\/webp;base64,/);
});

test("dessert vocabulary no longer falls through to abstract", () => {
  const doc =
    '<!doctype html><html><head></head><body><img src="https://example.com/sakura.jpg" alt="Petite Sakura dessert display"></body></html>';
  const { html } = repairDocument(doc);
  // The fallback illustration for a dessert image is culinary, not abstract.
  assert.doesNotMatch(html, /data:image\/svg\+xml,%3Csvg[^>]*abstract/i);
  assert.ok(html.includes("liveward-asset") === false);
});

test("repair is idempotent: a second pass does not duplicate the footer or grow the document", () => {
  const first = repairDocument(dessertDoc());
  const second = repairDocument(first.html);
  assert.equal(second.html, first.html);
  assert.equal((second.html.match(/data-liveward-credits/g) ?? []).length, 1);
  assert.equal(second.report.curated.used.length, 4);
});

test("content policy is unchanged: data-only images, no network", () => {
  assert.match(CONTENT_CSP, /img-src data:;/);
  assert.doesNotMatch(CONTENT_CSP, /img-src [^;]*https?:/);
  const { html } = repairDocument(dessertDoc());
  assert.doesNotMatch(html, /src="https?:\/\//i);
  assert.doesNotMatch(html, /srcset=/i);
});

test("design brief directs photo slots and keeps illustration as the explicit alternative", () => {
  assert.match(DESIGN_BRIEF, /data-slot="hero"/);
  assert.match(DESIGN_BRIEF, /data-slot="product-1"/);
  assert.match(DESIGN_BRIEF, /liveward-asset:culinary/);
  assert.match(DESIGN_BRIEF, /never write a stock-photo URL|invented stock photos/i);
});

test("refine strip replaces curated photos with slot markers and shrinks under the refine cap", () => {
  const { html } = repairDocument(dessertDoc());
  assert.ok(html.length > 48000, `repaired doc is ${html.length} chars`);
  const stripped = stripCuratedPhotos(html);
  assert.equal(stripped.stripped.length, 4);
  assert.ok(stripped.html.length < 48000, `stripped doc is ${stripped.html.length} chars`);
  assert.doesNotMatch(stripped.html, /data:image\/webp;base64,/);
  assert.match(stripped.html, /data-slot="hero"/);
  assert.match(stripped.html, /data-slot="product-3"/);
  // Re-resolving the stripped document restores the photos (the Worker does
  // this after a refine).
  const again = repairDocument(stripped.html);
  assert.equal(again.report.curated.used.length, 4);
  // A user upload (a non-curated data URI) is left alone.
  const upload =
    '<!doctype html><html><head></head><body><img src="data:image/webp;base64,AAAA" alt="mine"></body></html>';
  assert.equal(stripCuratedPhotos(upload).stripped.length, 0);
  assert.ok(stripCuratedPhotos(upload).html.includes("data:image/webp;base64,AAAA"));
});

test("export parity: the repaired document carries the same photos and footer the export downloads", () => {
  const { html, report } = repairDocument(dessertDoc());
  // The Studio export downloads exactly this HTML string.
  assert.ok(html.includes("data:image/webp;base64,"));
  assert.match(html, /data-liveward-credits/);
  assert.equal(report.curated.used.length, 4);
  // The credits footer names every photo in the document.
  for (const used of report.curated.used) {
    assert.ok(html.includes(used.title), `footer names ${used.title}`);
  }
});

test("credits footer is honest about what is used and nothing else", () => {
  const footer = curatedCreditsFooter(
    CURATED_CATALOG.assets.filter((a) => a.industry === "dessert-cafe"),
  );
  assert.match(footer, /Croissant Coffee/);
  assert.match(footer, /PICSELI/);
  assert.match(footer, /CC0 1\.0/);
  assert.doesNotMatch(footer, /florist|Vespa/i);
  assert.equal(curatedCreditsFooter([]), "");
});

test("resolver normalizes a model-emitted slot: existing src/dimensions/srcset are replaced, not duplicated", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="hero" data-subject="croissants and coffee" alt="Croissants and coffee" src="https://example.com/fake-hero.jpg" srcset="https://example.com/fake-hero.jpg 1200w" width="1200" height="800"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies" src="https://example.com/fake-cookies.jpg" width="900" height="600"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 2);
  assert.equal(report.curated.unavailable.length, 0);
  // The curated data URI is the ONLY src; the invented URL is gone.
  assert.doesNotMatch(html, /example\.com\/fake/);
  assert.doesNotMatch(html, /src="https?:/i);
  assert.doesNotMatch(html, /srcset=/i);
  // Each resolved img carries exactly one src and the curated dimensions.
  const heroTag = html.match(/<img\b[^>]*data-slot="hero"[^>]*>/i)[0];
  assert.equal((heroTag.match(/ src=/gi) ?? []).length, 1);
  assert.match(heroTag, /src="data:image\/webp;base64,/);
  assert.match(heroTag, /width="800"/);
  assert.match(heroTag, /height="575"/);
  const productTag = html.match(/<img\b[^>]*data-slot="product-1"[^>]*>/i)[0];
  assert.equal((productTag.match(/ src=/gi) ?? []).length, 1);
  assert.match(productTag, /width="600"/);
  assert.match(productTag, /height="400"/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("refine strip preserves layout and semantic attributes, removing only the curated src and dimensions", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries.</p><img class="hero-photo rounded" id="heroImg" style="width:100%;border-radius:12px" loading="lazy" data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img class="product-photo" data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"></body></html>';
  const { html } = repairDocument(doc);
  // The repaired doc keeps the model's attributes (the resolver only adds src/width/height).
  const heroBefore = html.match(/<img\b[^>]*data-slot="hero"[^>]*>/i)[0];
  assert.match(heroBefore, /class="hero-photo rounded"/);
  const stripped = stripCuratedPhotos(html);
  assert.equal(stripped.stripped.length, 2);
  assert.doesNotMatch(stripped.html, /data:image\/webp;base64,/);
  const heroAfter = stripped.html.match(/<img\b[^>]*data-slot="hero"[^>]*>/i)[0];
  assert.match(heroAfter, /class="hero-photo rounded"/);
  assert.match(heroAfter, /id="heroImg"/);
  assert.match(heroAfter, /style="width:100%;border-radius:12px"/);
  assert.match(heroAfter, /loading="lazy"/);
  // data-subject is the model's own words, not the asset title.
  assert.match(heroAfter, /data-subject="croissants and coffee on a wooden counter"/);
  assert.doesNotMatch(heroAfter, /data-subject="Croissant Coffee"/);
  // The curated src and derived dimensions are gone; alt stays.
  assert.doesNotMatch(heroAfter, / src=/i);
  assert.doesNotMatch(heroAfter, / width=/i);
  assert.doesNotMatch(heroAfter, / height=/i);
  assert.match(heroAfter, /alt="Croissants and coffee"/);
  // Re-resolving the stripped document restores the photos.
  const again = repairDocument(stripped.html);
  assert.equal(again.report.curated.used.length, 2);
});

test("a duplicate slot is removed and reported, never illustrated", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="hero" data-subject="croissants and coffee" alt="Croissants and coffee"><img data-slot="hero" data-subject="croissants and coffee, second view" alt="Croissants and coffee again"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 2);
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-1"],
  );
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "hero");
  assert.equal(report.curated.unavailable[0].reason, "duplicate slot");
  // The duplicate img is gone from the document — only one hero slot remains.
  assert.equal((html.match(/data-slot="hero"/g) ?? []).length, 1);
  // No illustration was substituted for the duplicate.
  assert.doesNotMatch(html, /Croissants and coffee again/);
  assert.match(repairSummary(report), /duplicate slot/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("licensing verification: every asset records its verified date and evidence URL", () => {
  assert.equal(CURATED_CATALOG.rejected.length, 0);
  assert.equal(CURATED_CATALOG.assets.length, 14);
  for (const asset of CURATED_CATALOG.assets) {
    assert.match(asset.verified, /^\d{4}-\d{2}-\d{2}$/, `${asset.id} verified date`);
    assert.ok(
      asset.evidenceUrl.startsWith("https://api.openverse.org/v1/images/"),
      `${asset.id} evidence URL`,
    );
  }
  // An asset without verification fails closed.
  const good = CURATED_CATALOG.assets[0];
  assert.match(validateCuratedAsset({ ...good, verified: "" }), /missing verified/);
  assert.match(validateCuratedAsset({ ...good, evidenceUrl: "" }), /missing evidenceUrl/);
  assert.match(validateCuratedAsset({ ...good, verified: "yesterday" }), /YYYY-MM-DD/);
  assert.match(validateCuratedAsset({ ...good, evidenceUrl: "http://example.com/x" }), /https URL/);
});

test("subject match: a slot naming a different specific product is a mismatch", () => {
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.equal(curatedSubjectMatches("homemade cookies", cookie), true);
  assert.equal(curatedSubjectMatches("Homemade Cookies", cookie), true);
  assert.equal(curatedSubjectMatches("matcha cream puff", cookie), false);
  assert.equal(curatedSubjectMatches("tiramisu", cookie), false);
  // No declared subject makes no specific claim, so there is nothing to
  // contradict — the photo is a fair illustration of the slot's industry.
  assert.equal(curatedSubjectMatches("", cookie), true);
  assert.equal(curatedSubjectMatches("   ", cookie), true);
  const hero = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.hero");
  assert.equal(curatedSubjectMatches("croissants and coffee on a wooden counter", hero), true);
  assert.equal(curatedSubjectMatches("chocolate fountain", hero), false);
  const cake = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-2");
  assert.equal(curatedSubjectMatches("chocolate cake", cake), true);
  assert.equal(curatedSubjectMatches("tiramisu", cake), false);
  const bouquet = CURATED_CATALOG.assets.find((a) => a.id === "florist.product-2");
  assert.equal(curatedSubjectMatches("pink bouquet", bouquet), true);
  assert.equal(curatedSubjectMatches("pink roses", bouquet), false);
});

test("a mismatched specific pastry is omitted and reported, never shown as a match", () => {
  // ChatGPT's re-review case: a café product-1 labelled "matcha cream
  // puff" must not render the bundled cookie photo with that false
  // label and report success.
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img data-slot="product-1" data-subject="matcha cream puff" alt="Matcha cream puff"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"><img data-slot="product-3" data-subject="strawberry cupcake" alt="Strawberry cupcake"></body></html>';
  const { html, report } = repairDocument(doc);
  // The three matching slots still fill; the mismatched one does not.
  assert.equal(report.curated.used.length, 3);
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-2", "product-3"],
  );
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-1");
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  // The false label is gone: the mismatched img is removed, not left to
  // fall through to an illustration, and the cookie photo is not embedded.
  assert.doesNotMatch(html, /Matcha cream puff/);
  assert.doesNotMatch(html, /data-slot="product-1"/);
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.ok(!html.includes(cookie.variants[0].base64.slice(0, 60)), "cookie photo not embedded");
  assert.doesNotMatch(html, /Homemade cookies/);
  assert.match(repairSummary(report), /subject mismatch/);
  assert.match(repairSummary(report), /Photos not included: dessert-cafe product-1/);
  // Accurate alt: the slots that ARE filled keep alts that describe the
  // photo actually rendered.
  const cakeTag = html.match(/<img\b[^>]*data-slot="product-2"[^>]*>/i)[0];
  assert.match(cakeTag, /alt="Chocolate cake"/);
  assert.match(cakeTag, /src="data:image\/webp;base64,/);
  const cupcakeTag = html.match(/<img\b[^>]*data-slot="product-3"[^>]*>/i)[0];
  assert.match(cupcakeTag, /alt="Strawberry cupcake"/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("subject match: a mixed claim naming another specific product is a mismatch", () => {
  // ChatGPT re-review (PR #51 comment 7474076257): the old words.some
  // matcher accepted these because the word "cookie" appears — but the
  // declared subject is a matcha cream puff, not a cookie.
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.equal(curatedSubjectMatches("matcha cream puff and cookie", cookie), false);
  assert.equal(curatedSubjectMatches("cookie and matcha cream puff", cookie), false);
  // An invented flavor claim is a specific-unknown claim, not a match:
  // the cake photo is a specific cake, not a matcha one.
  const cake = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-2");
  assert.equal(curatedSubjectMatches("matcha cake", cake), false);
  assert.equal(curatedSubjectMatches("strawberry cake", cake), false);
  // Order does not matter — the same claim in either order matches.
  const hero = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.hero");
  assert.equal(curatedSubjectMatches("coffee and croissants", hero), true);
  assert.equal(curatedSubjectMatches("croissants and coffee", hero), true);
});

test("subject match: a non-Latin label does not pass vacuously", () => {
  // ChatGPT re-review (PR #51 comment 7474076257): non-Latin labels
  // tokenize to empty and the old matcher returned true — a vacuous
  // pass. An unparseable subject is a specific-unknown claim: omit.
  const cake = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-2");
  assert.equal(curatedSubjectMatches("抹茶蛋糕", cake), false);
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.equal(curatedSubjectMatches("抹茶クリームパフ", cookie), false);
  const bouquet = CURATED_CATALOG.assets.find((a) => a.id === "florist.product-2");
  assert.equal(curatedSubjectMatches("花束", bouquet), false);
  // Punctuation-only is likewise unparseable, not a pass.
  assert.equal(curatedSubjectMatches("!!!", cookie), false);
  // But a truly empty field still makes no claim and matches generically.
  assert.equal(curatedSubjectMatches("", cookie), true);
  assert.equal(curatedSubjectMatches("   ", cookie), true);
});

test("a mixed-match slot is omitted and reported, never shown as a cookie", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img data-slot="product-1" data-subject="matcha cream puff and cookie" alt="Matcha cream puff and cookie"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"><img data-slot="product-3" data-subject="strawberry cupcake" alt="Strawberry cupcake"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 3);
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-2", "product-3"],
  );
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-1");
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(html, /Matcha cream puff/);
  assert.doesNotMatch(html, /data-slot="product-1"/);
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.ok(!html.includes(cookie.variants[0].base64.slice(0, 60)), "cookie photo not embedded");
  assert.match(repairSummary(report), /subject mismatch/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("a subject contradicting its own alt is omitted, never filled on the alt alone", () => {
  // data-subject names a matcha cream puff; alt names a cookie. The two
  // fields are checked independently — the subject fails on its own, so
  // the slot is a mismatch even though the alt alone would match.
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" data-subject="matcha cream puff" alt="cookie"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 1);
  assert.equal(report.curated.used[0].slot, "product-2");
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-1");
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(html, /data-slot="product-1"/);
  assert.doesNotMatch(html, /Matcha cream puff/);
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.ok(!html.includes(cookie.variants[0].base64.slice(0, 60)), "cookie photo not embedded");
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("a non-Latin subject is omitted, never passed vacuously", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"><img data-slot="product-2" data-subject="抹茶蛋糕" alt="抹茶蛋糕"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 1);
  assert.equal(report.curated.used[0].slot, "product-1");
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-2");
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(html, /data-slot="product-2"/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("a generic match uses the asset title as alt, never the business product", () => {
  // No declared subject at all: the photo is an illustration of the
  // slot's industry. The resolver sets an explicit illustrative-stock
  // alt with the asset's own title so the photo is never silently
  // implied to be the business's product.
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" alt=""><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 2);
  assert.equal(report.curated.unavailable.length, 0);
  const productTag = html.match(/<img\b[^>]*data-slot="product-1"[^>]*>/i)[0];
  assert.match(productTag, /alt="Illustrative stock photo: Homemade cookies"/);
  assert.match(productTag, /src="data:image\/webp;base64,/);
  // A declared subject keeps its own (matcher-verified) alt.
  const cakeTag = html.match(/<img\b[^>]*data-slot="product-2"[^>]*>/i)[0];
  assert.match(cakeTag, /alt="Chocolate cake"/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("a mismatched slot does not block a later matching slot with the same key", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" data-subject="matcha cream puff" alt="Matcha cream puff"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 1);
  assert.equal(report.curated.used[0].slot, "product-1");
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  assert.equal((html.match(/data-slot="product-1"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Matcha cream puff/);
  assert.match(html, /alt="Homemade cookies"/);
});

test("subject match: mixed-script claims do not pass on their Latin fragment", () => {
  const cake = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-2");
  const cookie = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.product-1");
  assert.equal(curatedSubjectMatches("抹茶 cake", cake), false);
  assert.equal(curatedSubjectMatches("cake 抹茶", cake), false);
  assert.equal(curatedSubjectMatches("抹茶cake", cake), false);
  assert.equal(curatedSubjectMatches("homemade cookies クッキー", cookie), false);
  assert.equal(curatedSubjectMatches("chocolate cake 🍵", cake), false);
  // Ordinary punctuation around an otherwise exact claim remains a match.
  assert.equal(curatedSubjectMatches("chocolate cake — fresh", cake), false);
  assert.equal(curatedSubjectMatches("chocolate cake!", cake), true);
});

test("a mixed-script subject is omitted, never filled from its Latin fragment", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"><img data-slot="product-2" data-subject="抹茶 cake" alt="抹茶 cake"></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 1);
  assert.equal(report.curated.used[0].slot, "product-1");
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-2");
  assert.equal(report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(html, /data-slot="product-2"/);
  assert.doesNotMatch(html, /抹茶 cake/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("illustrative stock disclosure is visible in the document, not only in alt text", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title><style>body{background:#111827;color:#fff}footer{display:none!important;color:#111827}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" alt=""></body></html>';
  const { html, report } = repairDocument(doc);
  assert.equal(report.curated.used.length, 1);
  const productTag = html.match(/<img\b[^>]*data-slot="product-1"[^>]*>/i)[0];
  assert.match(productTag, /alt="Illustrative stock photo: Homemade cookies"/);
  const footer = html.match(/<footer\b[^>]*data-liveward-credits[^>]*>[\s\S]*?<\/footer>/i)[0];
  assert.match(footer, /Illustrative stock photos:/);
  assert.match(footer, /do not show this business/);
  assert.match(footer, /display:block!important/);
  assert.match(footer, /visibility:visible!important/);
  assert.match(footer, /opacity:1!important/);
  assert.match(footer, /background:#fff!important/);
  assert.match(footer, /color:#374151!important/);
  assert.match(repairSummary(report), /Illustrative stock photos: Homemade cookies/);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
});

test("generic curated photo survives embed, refine strip, and resolve roundtrip", () => {
  const doc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" alt=""></body></html>';
  const embedded = repairDocument(doc);
  assert.equal(embedded.report.curated.used.length, 1);
  assert.match(embedded.html, /alt="Illustrative stock photo: Homemade cookies"/);
  const stripped = stripCuratedPhotos(embedded.html);
  assert.equal(stripped.stripped.length, 1);
  assert.match(stripped.html, /alt="Illustrative stock photo: Homemade cookies"/);
  const resolved = repairDocument(stripped.html);
  assert.equal(resolved.report.curated.used.length, 1);
  assert.equal(resolved.report.curated.used[0].slot, "product-1");
  assert.equal(resolved.report.curated.unavailable.length, 0);
  assert.match(resolved.html, /alt="Illustrative stock photo: Homemade cookies"/);
  assert.match(resolved.html, /data:image\/webp;base64,/);
  assert.match(resolved.html, /Illustrative stock photos:/);
});

test("altered subject or alt on an already-embedded known photo is validated and omitted", () => {
  const genericDoc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="product-1" alt=""></body></html>';
  const embedded = repairDocument(genericDoc).html;
  const alteredAlt = embedded.replace(
    'alt="Illustrative stock photo: Homemade cookies"',
    'alt="Matcha cream puff"',
  );
  const altResult = repairDocument(alteredAlt);
  assert.equal(altResult.report.curated.used.length, 0);
  assert.equal(altResult.report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(altResult.html, /data-slot="product-1"/);
  assert.doesNotMatch(altResult.html, /Matcha cream puff/);
  assert.doesNotMatch(altResult.html, /data-liveward-credits/);

  const alteredSubject = embedded.replace(
    '<img data-slot="product-1"',
    '<img data-slot="product-1" data-subject="matcha cream puff"',
  );
  const subjectResult = repairDocument(alteredSubject);
  assert.equal(subjectResult.report.curated.used.length, 0);
  assert.equal(subjectResult.report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(subjectResult.html, /data-slot="product-1"/);
  assert.doesNotMatch(subjectResult.html, /data-liveward-credits/);
});

test("final size guard covers existing-photo early returns including credits", () => {
  const heroDoc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes and pastries.</p><img data-slot="hero" alt=""></body></html>';
  const embedded = repairDocument(heroDoc).html;
  const heroTag = embedded.match(/<img\b[^>]*data-slot="hero"[^>]*>/i)[0];
  const hero = CURATED_CATALOG.assets.find((a) => a.id === "dessert-cafe.hero");
  const footer = curatedCreditsFooter([hero]);
  const makeDoc = (extra = "", includeFooter = false) => {
    const prefix = `<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura dessert patisserie</h1>${heroTag}${extra}<p>`;
    const suffix = `</p>${includeFooter ? footer : ""}</body></html>`;
    const padLength = MAX_DOCUMENT_CHARS - 100 - prefix.length - suffix.length;
    return prefix + "x".repeat(padLength) + suffix;
  };

  // No new slots: appending the missing credits footer would exceed the cap.
  const noNewSlots = resolveCuratedPhotos(makeDoc());
  assert.ok(noNewSlots.html.length <= MAX_DOCUMENT_CHARS, `${noNewSlots.html.length}`);
  assert.equal(noNewSlots.used.length, 1);
  assert.match(noNewSlots.html, /data-liveward-credits/);

  // No candidates after a mismatch removal: same footer guard applies.
  const mismatch =
    '<img data-slot="product-1" data-subject="matcha cream puff" alt="Matcha cream puff">';
  const noCandidates = resolveCuratedPhotos(makeDoc(mismatch));
  assert.ok(noCandidates.html.length <= MAX_DOCUMENT_CHARS, `${noCandidates.html.length}`);
  assert.equal(noCandidates.used.length, 1);
  assert.equal(noCandidates.unavailable[0].reason, "subject mismatch");
  assert.match(noCandidates.html, /data-liveward-credits/);

  // Existing credits are stripped and rebuilt; an over-cap input is reduced
  // by downgrading the already-embedded variant rather than returned as-is.
  const existingCredits = resolveCuratedPhotos(makeDoc("", true));
  assert.ok(existingCredits.html.length <= MAX_DOCUMENT_CHARS, `${existingCredits.html.length}`);
  assert.equal(existingCredits.used.length, 1);
  assert.equal((existingCredits.html.match(/data-liveward-credits/g) ?? []).length, 1);

  // With no smaller variant to downgrade to, the guard omits the embedded
  // photo and its footer rather than returning an over-cap document.
  const productDoc =
    '<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura dessert patisserie</h1><img data-slot="product-1" alt=""></body></html>';
  const productTag = repairDocument(productDoc).html.match(
    /<img\b[^>]*data-slot="product-1"[^>]*>/i,
  )[0];
  const productPrefix = `<!doctype html><html><head><title>Petite Sakura</title></head><body><h1>Petite Sakura dessert patisserie</h1>${productTag}<p>`;
  const productSuffix = "</p></body></html>";
  const productPad = MAX_DOCUMENT_CHARS - 100 - productPrefix.length - productSuffix.length;
  const omitted = resolveCuratedPhotos(productPrefix + "x".repeat(productPad) + productSuffix);
  assert.ok(omitted.html.length <= MAX_DOCUMENT_CHARS, `${omitted.html.length}`);
  assert.equal(omitted.used.length, 0);
  assert.equal(omitted.unavailable[0].reason, "document size budget");
  assert.doesNotMatch(omitted.html, /data-slot="product-1"/);
  assert.doesNotMatch(omitted.html, /data-liveward-credits/);
});

// ---------------------------------------------------------------------------
// Issue #56 — larger catalog (5 industries, 14 photos, data-driven registry)
// ---------------------------------------------------------------------------

const restaurantDoc = (pad = "") =>
  `<!doctype html><html><head><title>Osteria Verde</title></head><body><h1>Osteria Verde — a restaurant</h1><p>Seasonal Italian dining, dinner and lunch.</p><img data-slot="hero" data-subject="restaurant dining room" alt="Restaurant dining room"><img data-slot="product-1" data-subject="crab cake appetizer" alt="Crab cake appetizer"><img data-slot="product-2" data-subject="set dinner table" alt="Set dinner table">${pad}</body></html>`;

const retailDoc = (pad = "") =>
  `<!doctype html><html><head><title>Willow & Thread</title></head><body><h1>Willow &amp; Thread — a clothing boutique</h1><p>Fashion and apparel for everyday wear.</p><img data-slot="hero" data-subject="clothing store" alt="Clothing store"><img data-slot="product-1" data-subject="clothing rack" alt="Clothing rack">${pad}</body></html>`;

const salonDoc = (pad = "") =>
  `<!doctype html><html><head><title>Studio Lumen</title></head><body><h1>Studio Lumen — a hair salon</h1><p>Haircuts, colour and styling.</p><img data-slot="hero" data-subject="hair salon interior" alt="Hair salon interior"><img data-slot="product-1" data-subject="scissors and comb" alt="Scissors and comb">${pad}</body></html>`;

test("registry is data-driven: five industries in priority order, read from the data module", async () => {
  const { CURATED_INDUSTRY_REGISTRY } = await import("../public/curated-photos-data.js");
  assert.deepEqual(
    CURATED_INDUSTRY_REGISTRY.map((e) => e.industry),
    ["dessert-cafe", "florist", "restaurant", "retail", "beauty-salon"],
  );
  for (const entry of CURATED_INDUSTRY_REGISTRY) {
    assert.ok(Array.isArray(entry.keywords) && entry.keywords.length > 0, entry.industry);
    assert.ok(Array.isArray(entry.slots) && entry.slots.length > 0, entry.industry);
    assert.ok(entry.slots[0] === "hero", `${entry.industry} fills hero first`);
  }
  // The resolver reads the same registry: each industry is detected.
  assert.equal(detectCuratedIndustry("a dessert patisserie and bakery"), "dessert-cafe");
  assert.equal(detectCuratedIndustry("a florist with fresh bouquets"), "florist");
  assert.equal(detectCuratedIndustry("a restaurant serving dinner"), "restaurant");
  assert.equal(detectCuratedIndustry("a clothing boutique and fashion store"), "retail");
  assert.equal(detectCuratedIndustry("a hair salon and spa"), "beauty-salon");
});

test("industry detection matches whole words, not substrings", () => {
  // "spa" is a beauty-salon keyword, but it must not match "space" or
  // "workspace" — a tech site is not a salon.
  assert.equal(
    detectCuratedIndustry("Our workspace platform helps teams manage space and time"),
    null,
  );
  assert.equal(detectCuratedIndustry("A hair salon and spa"), "beauty-salon");
  // Accented and plural forms still match (café → cafe, cafés → cafe).
  assert.equal(detectCuratedIndustry("a café with croissants"), "dessert-cafe");
  assert.equal(detectCuratedIndustry("the cafés of the old town"), "dessert-cafe");
});

test("restaurant site resolves all three photos in a small document", () => {
  const { html, report } = repairDocument(restaurantDoc());
  assert.ok(report.curated.used.every((u) => u.industry === "restaurant"));
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-1", "product-2"],
  );
  assert.deepEqual(
    report.curated.used.map((u) => u.id),
    ["restaurant.hero", "restaurant.product-1", "restaurant.product-2"],
  );
  assert.equal(report.curated.unavailable.length, 0);
  assert.ok(html.length <= MAX_DOCUMENT_CHARS);
  for (const id of ["restaurant.hero", "restaurant.product-1", "restaurant.product-2"]) {
    const asset = CURATED_CATALOG.assets.find((a) => a.id === id);
    assert.ok(html.includes(asset.variants[0].base64.slice(0, 60)), `${id} embedded`);
  }
});

test("retail and beauty-salon sites resolve end to end", () => {
  for (const [doc, industry, ids] of [
    [retailDoc(), "retail", ["retail.hero", "retail.product-1"]],
    [salonDoc(), "beauty-salon", ["beauty-salon.hero", "beauty-salon.product-1"]],
  ]) {
    const { html, report } = repairDocument(doc);
    assert.ok(report.curated.used.every((u) => u.industry === industry));
    assert.deepEqual(
      report.curated.used.map((u) => u.id),
      ids,
    );
    assert.equal(report.curated.unavailable.length, 0);
    assert.ok(html.length <= MAX_DOCUMENT_CHARS);
  }
});

test("an industry with no catalog entry is honestly unavailable, not a wrong photo", () => {
  const gymDoc =
    '<!doctype html><html><head><title>Ironworks Gym</title></head><body><h1>Ironworks Gym</h1><p>A fitness studio with personal training.</p><img data-slot="hero" data-subject="gym interior" alt="Gym interior"><img data-slot="product-1" data-subject="dumbbells" alt="Dumbbells"></body></html>';
  const { html, report } = repairDocument(gymDoc);
  // No industry matches, so no photo is used and nothing is recorded as
  // unavailable — the slots are left for the illustration fallback, which
  // is the honest state (an illustration, not a wrong photo).
  assert.equal(report.curated, undefined);
  assert.doesNotMatch(html, /data:image\/webp;base64,/);
  // No catalog photo is embedded anywhere in the document.
  for (const asset of CURATED_CATALOG.assets) {
    assert.ok(!html.includes(asset.variants[0].base64.slice(0, 60)), `${asset.id} not embedded`);
  }
  // The slots fall back to illustrations, not photos.
  assert.match(html, /data:image\/svg\+xml/);
});

test("an asset without verification, evidence, subject keywords, or subject phrases is excluded", () => {
  const good = CURATED_CATALOG.assets[0];
  assert.equal(validateCuratedAsset(good), null);
  assert.match(validateCuratedAsset({ ...good, verified: "" }), /missing verified/);
  assert.match(validateCuratedAsset({ ...good, verified: "2026-1-6" }), /YYYY-MM-DD/);
  assert.match(validateCuratedAsset({ ...good, evidenceUrl: "" }), /missing evidenceUrl/);
  assert.match(validateCuratedAsset({ ...good, evidenceUrl: "http://example.com/x" }), /https URL/);
  assert.match(validateCuratedAsset({ ...good, subjectKeywords: [] }), /subjectKeywords/);
  assert.match(validateCuratedAsset({ ...good, subjectKeywords: undefined }), /subjectKeywords/);
  assert.match(validateCuratedAsset({ ...good, subjectKeywords: [""] }), /subjectKeywords/);
  assert.match(validateCuratedAsset({ ...good, subjectPhrases: [] }), /subjectPhrases/);
  assert.match(validateCuratedAsset({ ...good, subjectPhrases: undefined }), /subjectPhrases/);
  assert.match(validateCuratedAsset({ ...good, subjectPhrases: [""] }), /subjectPhrases/);
  // A non-canonical phrase (not the exact key the matcher computes)
  // fails closed rather than allowlisting a claim it does not state.
  assert.match(
    validateCuratedAsset({ ...good, subjectPhrases: ["Coffee Croissant"] }),
    /subjectPhrases/,
  );
  assert.match(validateCuratedAsset({ ...good, industry: "gym" }), /unknown industry/);
  assert.match(validateCuratedAsset({ ...good, slot: "product-9" }), /unknown slot/);
  // A catalog containing an unverified asset is rejected as a whole.
  const bad = { ...good, id: "dessert-cafe.hero", verified: "" };
  assert.deepEqual(validateCuratedCatalog([bad]).rejected, [
    { id: "dessert-cafe.hero", reason: "missing verified" },
  ]);
  assert.deepEqual(validateCuratedCatalog([bad]).assets, []);
});

test("per-page cap still holds with the larger catalog: a large restaurant document drops a product, never exceeds the cap", () => {
  // A ~60k document leaves ~98k for photos. The three restaurant photos at
  // their largest total 156,848 chars, so all three cannot fit; the
  // preflight drops the lowest-priority product and keeps the document
  // under the cap.
  const { html, report } = repairDocument(restaurantDoc("x".repeat(60000)));
  assert.ok(html.length <= MAX_DOCUMENT_CHARS, `document is ${html.length} chars`);
  assert.deepEqual(
    report.curated.used.map((u) => u.slot),
    ["hero", "product-2"],
  );
  assert.equal(report.curated.unavailable.length, 1);
  assert.equal(report.curated.unavailable[0].slot, "product-1");
  assert.equal(report.curated.unavailable[0].reason, "document size budget");
  const crab = CURATED_CATALOG.assets.find((a) => a.id === "restaurant.product-1");
  assert.ok(!html.includes(crab.variants[0].base64.slice(0, 60)), "crab cake not embedded");
  assert.match(repairSummary(report), /Photos not included: restaurant product-1/);
});

test("subject match: exact-phrase rule holds for the new industries, not any-word matching", () => {
  const crab = CURATED_CATALOG.assets.find((a) => a.id === "restaurant.product-1");
  assert.equal(curatedSubjectMatches("crab cake appetizer", crab), true);
  // A single grounded word inside a longer invented claim is a mismatch.
  assert.equal(curatedSubjectMatches("matcha crab cake", crab), false);
  assert.equal(curatedSubjectMatches("crab cake and lobster", crab), false);
  // Mixed-script claims fail closed on the new catalog too.
  assert.equal(curatedSubjectMatches("蟹 crab cake", crab), false);
  const scissors = CURATED_CATALOG.assets.find((a) => a.id === "beauty-salon.product-1");
  assert.equal(curatedSubjectMatches("scissors and comb", scissors), true);
  assert.equal(curatedSubjectMatches("gold scissors and comb", scissors), false);
  const rack = CURATED_CATALOG.assets.find((a) => a.id === "retail.product-1");
  assert.equal(curatedSubjectMatches("clothing rack", rack), true);
  assert.equal(curatedSubjectMatches("leather jacket on a clothing rack", rack), false);
});

test("generic photo in a new industry survives embed, strip, and resolve; altered alt is omitted", () => {
  const doc =
    '<!doctype html><html><head><title>Osteria Verde</title></head><body><h1>Osteria Verde — a restaurant</h1><p>Seasonal dining.</p><img data-slot="product-1" alt=""></body></html>';
  const embedded = repairDocument(doc);
  assert.equal(embedded.report.curated.used.length, 1);
  assert.equal(embedded.report.curated.used[0].id, "restaurant.product-1");
  assert.match(embedded.html, /alt="Illustrative stock photo: fine dining crab cake appetizer"/);
  assert.match(embedded.html, /Illustrative stock photos:/);
  assert.match(embedded.html, /do not show this business/);
  const stripped = stripCuratedPhotos(embedded.html);
  assert.equal(stripped.stripped.length, 1);
  const resolved = repairDocument(stripped.html);
  assert.equal(resolved.report.curated.used.length, 1);
  assert.equal(resolved.report.curated.unavailable.length, 0);
  // The canonical alt is tied to this asset only: relabelling the
  // already-embedded photo omits it instead of keeping the false claim.
  const altered = embedded.html.replace(
    'alt="Illustrative stock photo: fine dining crab cake appetizer"',
    'alt="Lobster bisque"',
  );
  const alteredResult = repairDocument(altered);
  assert.equal(alteredResult.report.curated.used.length, 0);
  assert.equal(alteredResult.report.curated.unavailable[0].reason, "subject mismatch");
  assert.doesNotMatch(alteredResult.html, /Lobster bisque/);
  assert.doesNotMatch(alteredResult.html, /data-liveward-credits/);
});
