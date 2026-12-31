// Photos the model picks by name from the catalog menu (#165): generation,
// the signed-in route's option, Studio preview/export, refine and photo swap.
// Real catalog files; no network, no inference.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, generateText } from "../src/generation.mjs";
import { assetsPhotosOptions } from "../src/photo-options.mjs";
import { repairDocument } from "../public/design.js";
import { stripCuratedPhotos } from "../public/curated-photos.js";
import { listCuratedPhotos, replaceWithUpload, swapCuratedPhoto } from "../public/photo-swap.js";

const assets = {
  fetch: async (request) =>
    new Response(
      readFileSync(new URL("../public" + new URL(request.url).pathname, import.meta.url)),
    ),
};
const photoOptions = assetsPhotosOptions({ ASSETS_PHOTOS_ENABLED: "true", ASSETS: assets }, null);
const page = (body, text = "Miel de Provence") =>
  `<!doctype html><html><head><title>x</title><style>body{margin:0}</style></head><body><h1>${text}</h1>${body}</body></html>`;
const pick = (name, extra = "") => `<img data-liveward-asset="${name}" alt=""${extra}>`;
const generate = (html, options = photoOptions) =>
  generateText({ run: async () => ({ response: html }) }, MODELS.qwen, [], () => {}, options);
const ids = (out) => (out.quality.curated?.used ?? []).map((u) => u.id);
const noArtwork = (html) => assert.doesNotMatch(html, /<img[^>]*src="data:image\/svg/);

test("picked photos embed with their own title as alt text, and are credited", async () => {
  const out = await generate(
    page(
      `<img data-liveward-asset="jars-of-honey" class="big" alt="Our award-winning honey" src="https://x.example/a.jpg">` +
        pick("lighting-a-candle"),
    ),
  );
  assert.deepEqual(ids(out), ["farm.product-2", "handmade.product-1"]);
  assert.match(out.html, /class="big" alt="Jars of honey" src="data:image\/webp;base64,/);
  assert.doesNotMatch(out.html, /award-winning|x\.example|\/photos\//);
  assert.match(
    out.html,
    /data-liveward-credits[^>]*>Illustrative stock photos: \u201cJars of honey\u201d by /,
  );
  noArtwork(out.html);
});

test("a repeated photo, a fifth photo and a failed read are left out, never drawn", async () => {
  const five = ["jars-of-honey", "margherita-pizza", "gold-rings", "mountain-lake", "sandy-beach"];
  const out = await generate(page(pick("jars-of-honey") + five.map((n) => pick(n)).join("")));
  assert.equal(ids(out).length, 4);
  assert.equal(out.html.match(/<img/g).length, 4);
  noArtwork(out.html);
  const broken = { fetch: async () => new Response("no", { status: 404 }) };
  const failed = await generate(page(pick("jars-of-honey")), { assets: broken });
  assert.doesNotMatch(failed.html, /<img/);
});

test("a kind of business, an unknown name or an unmatched slot still gets a real photo", async () => {
  assert.deepEqual(ids(await generate(page(pick("pets")))), ["pets.hero"]);
  assert.deepEqual(ids(await generate(page(pick("drone-over-a-field")))), ["general.hero"]);
  const slot = await generate(
    page('<img data-slot="hero" data-subject="drone" alt="A drone">', "Drones"),
  );
  assert.deepEqual(ids(slot), ["general.hero"]);
  assert.match(slot.html, /alt="Bright workspace with plants"/);
  // Beside another pick, a substitute comes from the same kind of business.
  const near = await generate(page(pick("happy-dog-running-on-a-path") + pick("dog-hotel")));
  assert.deepEqual(ids(near), ["pets.hero", "pets.product-1"]);
});

test("the page keeps room to be edited and published", async () => {
  const names = [
    "jars-of-honey",
    "margherita-pizza",
    "bar-shelves-lined-with-bottles",
    "mountain-lake",
  ];
  const out = await generate(page(names.map((n) => pick(n)).join("") + "<p>x</p>".repeat(6000)));
  assert.ok(out.html.length <= 154000, String(out.html.length));
});

test("Studio preview and export keep picked photos and their credits", async () => {
  const { html } = await generate(page(pick("jars-of-honey")));
  const shown = repairDocument(html);
  assert.equal(shown.html, html);
  assert.deepEqual(
    shown.report.curated.used.map((u) => u.title),
    ["Jars of honey"],
  );
});

test("refine sends the photo id without the photo, and gets the same photo back", async () => {
  const { html } = await generate(page(pick("jars-of-honey")));
  const sent = stripCuratedPhotos(html);
  assert.deepEqual(
    sent.stripped.map((s) => s.id),
    ["farm.product-2"],
  );
  assert.match(sent.html, /data-liveward-asset="farm\.product-2"/);
  assert.doesNotMatch(sent.html, /base64|data-liveward-credits/);
  assert.equal((await generate(sent.html)).html, html);
});

test("refine leaves an upload held by the browser alone", async () => {
  const held =
    '<img data-slot="hero" alt="Our van" src="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20id%3D%22liveward-local-1%22%2F%3E">';
  const out = await generate(page(held));
  assert.ok(out.html.includes(held));
  assert.deepEqual(ids(out), []);
});

test("Photos panel: a picked photo can be removed or replaced with an upload", async () => {
  const { html } = await generate(page(pick("jars-of-honey") + pick("lighting-a-candle")));
  const listed = listCuratedPhotos(html);
  assert.deepEqual(
    listed.map((p) => [p.title, p.alternatives.length]),
    [
      ["Jars of honey", 0],
      ["Lighting a candle", 0],
    ],
  );
  const removed = swapCuratedPhoto(html, 0, null);
  assert.equal(removed.ok, true);
  assert.doesNotMatch(removed.html, /Jars of honey/);
  assert.match(removed.html, /\u201cLighting a candle\u201d by/);
  const upload = replaceWithUpload(html, 1, "data:image/webp;base64,AAAA", { alt: "Our shop" });
  assert.equal(upload.ok, true);
  assert.match(upload.html, /alt="Our shop" src="data:image\/webp;base64,AAAA"/);
  assert.equal(upload.html.match(/data-liveward-asset=/g).length, 1);
  assert.doesNotMatch(upload.html, /Lighting a candle/);
  const bare = swapCuratedPhoto(removed.html, 0, null);
  assert.doesNotMatch(bare.html, /data-liveward-credits/);
  assert.equal(swapCuratedPhoto(html, 0, "florist.hero").reason, "not_allowed");
});
