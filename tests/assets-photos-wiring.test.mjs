// #165 slice-2 step 2 wiring tests: Worker ASSETS pre-resolution,
// embedded-only thumbnails, preview leak guard, and the flag boundary
// Dot asked for on #183 — absent/false flag means exact bundled output
// with zero ASSETS fetches on generation and publish, and the opted-in
// route only ever dispatches to approved catalog paths and embeds
// bytes, never a public asset URL. Mock ASSETS/AI/DB only; no network,
// no inference.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveCuratedPhotosAsync } from "../src/curated-preresolve.mjs";
import { resolvePhotoThumbnails } from "../src/photo-resolver.mjs";
import { previewLeaks } from "../public/curated-preview.js";
import { isSafeThumbnailSrc } from "../public/photos-panel-thumbnails.js";
import worker, { assetsPhotosOptions } from "../src/worker.mjs";
import { MODELS, generateText } from "../src/generation.mjs";
import { PIXABAY_PHOTO_CATALOG } from "../public/pixabay-photos.js";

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

// --- Flag boundary (Dot review on #183) ---

const dessertDoc =
  '<!doctype html><html><head><title>Petite Sakura</title><style>body{margin:0}</style></head><body><h1>Petite Sakura — a dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"></body></html>';
const secret = "a".repeat(40);
const inspiration = [
  {
    schemaVersion: 1,
    kind: "website",
    source: "https://linear.app/",
    digest: "a".repeat(64),
    observations: { counts: { nav: 1 } },
  },
];
const quotaDb = () => ({
  prepare() {
    return {
      bind(day, key, neurons) {
        return {
          all: async () => ({
            success: true,
            results: [
              { day, count: 1 },
              { day: key, count: neurons },
            ],
          }),
        };
      },
    };
  },
});
const countingAssets = (calls) => ({
  async fetch(request) {
    calls.push(new URL(request.url).pathname);
    return new Response(bytes);
  },
});
const callWorker = (path, body, env) =>
  worker.fetch(
    new Request("https://liveward.example" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );

test("flag gate: only the exact string true with an ASSETS handle opts in", () => {
  const assets = { fetch: async () => new Response("x") };
  const url = new URL("https://liveward.example/api/generate");
  for (const flag of [undefined, null, false, true, "false", "TRUE", "1", " true", ""])
    assert.equal(
      assetsPhotosOptions({ ASSETS: assets, ASSETS_PHOTOS_ENABLED: flag }, url),
      null,
      String(flag),
    );
  assert.equal(assetsPhotosOptions({ ASSETS_PHOTOS_ENABLED: "true" }, url), null);
  // A malformed binding is not an opt-in: without a callable fetch the
  // gate stays off, so generation and publish make the same decision
  // (Dot recheck on #183 — publish must not select "preserve" for a
  // binding generation cannot use).
  for (const bad of [{}, { fetch: "yes" }, { fetch: null }, "assets", 1])
    assert.equal(
      assetsPhotosOptions({ ASSETS: bad, ASSETS_PHOTOS_ENABLED: "true" }, url),
      null,
      JSON.stringify(bad),
    );
  assert.deepEqual(assetsPhotosOptions({ ASSETS: assets, ASSETS_PHOTOS_ENABLED: "true" }, url), {
    assets,
    baseUrl: url.href,
  });
  // A null URL still gates the same; the worker now threads the
  // request URL option into fallback instead of recomputing (#165 P0).
  assert.deepEqual(assetsPhotosOptions({ ASSETS: assets, ASSETS_PHOTOS_ENABLED: "true" }, null), {
    assets,
    baseUrl: undefined,
  });
});

test("flag off: generation is exact bundled output with zero ASSETS fetches", async () => {
  const outputs = [];
  for (const flag of [undefined, "false", "TRUE", "1"]) {
    const calls = [];
    const res = await callWorker(
      "/api/generate",
      { prompt: "A dessert cafe", references: inspiration },
      {
        DB: quotaDb(),
        AI: { run: async () => ({ response: dessertDoc }) },
        ASSETS: countingAssets(calls),
        ...(flag === undefined ? {} : { ASSETS_PHOTOS_ENABLED: flag }),
      },
    );
    assert.equal(res.status, 200, String(flag));
    outputs.push((await res.json()).html);
    assert.deepEqual(calls, [], String(flag));
  }
  for (const html of outputs) assert.equal(html, outputs[0]);
  // Bundled catalog embed, never a public photo URL.
  assert.match(outputs[0], /src="data:image\/webp;base64,/);
  assert.ok(!outputs[0].includes("/photos/"));
  assert.deepEqual(previewLeaks(outputs[0]), []);
});

test("flag off and on: publish never fetches ASSETS and flag-off output is exact", async () => {
  const saved = [];
  for (const flag of [undefined, "false", "true"]) {
    const calls = [];
    let html;
    const DB = {
      prepare(sql) {
        assert.match(sql, /INSERT INTO sites/);
        return {
          bind(...args) {
            html = args[2];
            return { run: async () => ({ success: true }) };
          },
        };
      },
    };
    const res = await callWorker(
      "/api/publish",
      { title: "Petite Sakura", html: dessertDoc },
      {
        DB,
        ASSETS: countingAssets(calls),
        ...(flag === undefined ? {} : { ASSETS_PHOTOS_ENABLED: flag }),
      },
    );
    assert.equal(res.status, 201, String(flag));
    // Publish is never a second fetch surface, flag on or off.
    assert.deepEqual(calls, [], String(flag));
    assert.ok(!html.includes("/photos/"), String(flag));
    saved.push(html);
  }
  assert.equal(saved[1], saved[0]);
  assert.match(saved[0], /src="data:image\/webp;base64,/);
});

test("flag on: generation dispatches only to approved catalog paths, embeds only", async () => {
  const calls = [];
  const res = await callWorker(
    "/api/generate",
    { prompt: "A dessert cafe", references: inspiration },
    {
      DB: quotaDb(),
      AI: { run: async () => ({ response: dessertDoc }) },
      ASSETS: countingAssets(calls),
      ASSETS_PHOTOS_ENABLED: "true",
    },
  );
  assert.equal(res.status, 200);
  const { html } = await res.json();
  // Every dispatch, if any, is an approved catalog variant path. (Today
  // detection recognizes dessert-cafe/florist while the Pixabay catalog
  // covers other industries, so no slot selects a Pixabay asset yet and
  // calls stays empty — the known step-2b gate; the embed itself is
  // pinned by the pre-resolve test above with a matching catalog.)
  const approved = new Set(
    PIXABAY_PHOTO_CATALOG.flatMap((a) => a.variants.map((v) => "/" + v.path)),
  );
  for (const path of calls) assert.ok(approved.has(path), path);
  assert.ok(!html.includes("/photos/"));
  assert.deepEqual(previewLeaks(html), []);
});

test("malformed photoOptions keep the exact bundled generation path", async () => {
  const provider = { run: async () => ({ response: dessertDoc }) };
  const absent = await generateText(provider, MODELS.qwen, []);
  for (const options of [null, undefined, {}, { assets: null }, { assets: {} }, "true"]) {
    const out = await generateText(provider, MODELS.qwen, [], () => {}, options);
    assert.equal(out.html, absent.html, JSON.stringify(options));
  }
  assert.match(absent.html, /src="data:image\/webp;base64,/);
});

test("preview helpers stay unwired from save/export/publish surfaces", () => {
  // previewLeaks cannot distinguish preview-only data-URI embeds from
  // committed ones, so curated-preview / photos-panel-thumbnails must not
  // be imported by any src or public module until a separately tested
  // state boundary exists (Dot review on #183).
  const root = new URL("..", import.meta.url).pathname;
  const importers = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (entry === "photos") continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.(m?js|html)$/.test(entry) &&
        /(?:from\s+|import\s*\(\s*)["'][^"']*(?:curated-preview|photos-panel-thumbnails)/.test(
          readFileSync(full, "utf8"),
        )
      )
        importers.push(full.slice(root.length));
    }
  };
  walk(join(root, "src"));
  walk(join(root, "public"));
  assert.deepEqual(importers, []);
});

test("flag on with malformed ASSETS binding: generate and publish both stay bundled", async () => {
  const gen = await callWorker(
    "/api/generate",
    { prompt: "A dessert cafe", references: inspiration },
    {
      DB: quotaDb(),
      AI: { run: async () => ({ response: dessertDoc }) },
      ASSETS: {},
      ASSETS_PHOTOS_ENABLED: "true",
    },
  );
  assert.equal(gen.status, 200);
  const genHtml = (await gen.json()).html;
  assert.match(genHtml, /src="data:image\/webp;base64,/);
  let saved;
  const pub = await callWorker(
    "/api/publish",
    { title: "Petite Sakura", html: dessertDoc },
    {
      DB: {
        prepare() {
          return {
            bind(...args) {
              saved = args[2];
              return { run: async () => ({ success: true }) };
            },
          };
        },
      },
      ASSETS: {},
      ASSETS_PHOTOS_ENABLED: "true",
    },
  );
  assert.equal(pub.status, 201);
  // Same gate decision on both routes: bundled embed, not "preserve".
  assert.match(saved, /src="data:image\/webp;base64,/);
  assert.ok(!saved.includes("/photos/"));
});

test("flag on: worker threads one photoOptions into guidance and resolver (#165 P0)", async () => {
  const plumberDoc =
    '<!doctype html><html><head><title>FixIt</title><style>body{margin:0}</style></head><body><h1>FixIt — a licensed plumber for home repairs</h1><img data-slot="hero" data-subject="kitchen plumber tap" alt="Kitchen plumber tap"></body></html>';
  for (const flag of [undefined, "true"]) {
    const calls = [];
    let messages;
    const res = await callWorker(
      "/api/generate",
      { prompt: "A licensed plumber for home repairs", references: inspiration },
      {
        DB: quotaDb(),
        AI: {
          run: async (model, options) => {
            messages = options.messages;
            return { response: plumberDoc };
          },
        },
        ASSETS: countingAssets(calls),
        ...(flag === undefined ? {} : { ASSETS_PHOTOS_ENABLED: flag }),
      },
    );
    assert.equal(res.status, 200, String(flag));
    const system = messages[0].content;
    if (flag === undefined) {
      // Flag off: legacy guidance (no plumber photos), zero ASSETS fetches.
      assert.match(system, /NO PHOTOS are available/);
      assert.deepEqual(calls, []);
    } else {
      // Flag on: the same validated option reaches generationMessages
      // (expanded guidance) and generateText (ASSETS pre-resolution).
      assert.match(system, /PHOTOS AVAILABLE/);
      assert.match(system, /data-subject="kitchen plumber tap"/);
      assert.ok(calls.length > 0, "resolver invoked");
      for (const path of calls) assert.match(path, /^\/photos\/home-services\//);
      const { html } = await res.json();
      assert.ok(!html.includes("/photos/"));
      assert.deepEqual(previewLeaks(html), []);
    }
  }
});

// --- Dot review a95acfb: positive route assertion + artwork fallback ---

const plumberDoc =
  '<!doctype html><html><head><title>FixIt</title><style>body{margin:0}</style></head><body><h1>FixIt — a licensed plumber for home repairs</h1><img data-slot="hero" data-subject="kitchen plumber tap" alt="Kitchen plumber tap"></body></html>';
const heroAsset = PIXABAY_PHOTO_CATALOG.find((a) => a.id === "home-services.hero");
const heroVariant = [...heroAsset.variants].sort((a, b) => b.width - a.width)[0];
// Fixture bytes are the repo's own catalog file, so size and SHA-256
// match the catalog digest by construction — a generic 64-byte stub
// is rejected (size/hash mismatch) and must not pass as a photo.
const heroBytes = readFileSync(
  join(new URL("..", import.meta.url).pathname, "public", heroVariant.path),
);
const plumberRoute = (assets, extraBody = {}) =>
  callWorker(
    "/api/generate",
    { prompt: "A licensed plumber for home repairs", references: inspiration, ...extraBody },
    {
      DB: quotaDb(),
      AI: { run: async () => ({ response: plumberDoc }) },
      ASSETS: assets,
      ASSETS_PHOTOS_ENABLED: "true",
    },
  );

test("flag on route: digest-matched fixture bytes embed the expected hero photo", async () => {
  assert.equal(heroBytes.length, heroVariant.bytes);
  assert.equal(createHash("sha256").update(heroBytes).digest("hex"), heroVariant.sha256);
  const calls = [];
  const res = await plumberRoute({
    async fetch(request) {
      calls.push(new URL(request.url).pathname);
      return new Response(heroBytes);
    },
  });
  assert.equal(res.status, 200);
  const { html, quality } = await res.json();
  assert.deepEqual(calls, ["/" + heroVariant.path]);
  // The exact expected image is embedded, not artwork or a leak.
  assert.ok(html.includes(`src="data:image/webp;base64,${heroBytes.toString("base64")}"`));
  assert.ok(html.includes('data-liveward-asset="home-services.hero"'));
  assert.ok(html.includes(`width="${heroVariant.width}" height="${heroVariant.height}"`));
  // Description kept, and credits name the actual asset/creator.
  assert.ok(html.includes('alt="Kitchen plumber tap"'));
  assert.match(html, /Plumber fixing a kitchen tap/);
  assert.match(html, /fran1/);
  assert.deepEqual(quality.curated.used, [
    {
      industry: "home-services",
      slot: "hero",
      id: "home-services.hero",
      title: "Plumber fixing a kitchen tap",
    },
  ]);
  assert.deepEqual(quality.curated.unavailable, []);
  assert.ok(!html.includes("/photos/"));
  assert.deepEqual(previewLeaks(html), []);
});

test("flag on route: missing or bad asset bytes render artwork, never a broken photo", async () => {
  const fixtures = [
    ["missing", async () => new Response("no", { status: 404 }), "fetch-failed"],
    // Right size, wrong bytes: digest verification must reject these.
    [
      "bad-digest",
      async () => {
        const bad = new Uint8Array(heroVariant.bytes);
        bad.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
        bad.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
        return new Response(bad);
      },
      "hash-mismatch",
    ],
  ];
  for (const [name, fetch, reason] of fixtures) {
    const calls = [];
    const res = await plumberRoute({
      async fetch(request) {
        calls.push(new URL(request.url).pathname);
        return fetch(request);
      },
    });
    assert.equal(res.status, 200, name);
    const { html, quality } = await res.json();
    assert.deepEqual(calls, ["/" + heroVariant.path], name);
    // Intended fallback: embedded illustration artwork in the hero
    // slot, alt retained, no photo embed/marker/credits claimed.
    assert.match(html, /<img data-slot="hero"[^>]*src="data:image\/svg\+xml,/, name);
    assert.ok(html.includes('alt="Kitchen plumber tap"'), name);
    assert.ok(!html.includes("data:image/webp"), name);
    assert.ok(!html.includes("data-liveward-asset"), name);
    assert.ok(!html.includes("data-liveward-credits"), name);
    assert.ok(!html.includes("/photos/"), name);
    assert.deepEqual(quality.curated.used, [], name);
    assert.deepEqual(
      quality.curated.unavailable,
      [{ industry: "home-services", slot: "hero", reason }],
      name,
    );
    assert.deepEqual(previewLeaks(html), [], name);
  }
});

test("flag on refine route: existing HTML revises with the same verified embed", async () => {
  const calls = [];
  let messages;
  const res = await callWorker(
    "/api/generate",
    {
      prompt: "Make the headline bolder",
      html: plumberDoc,
      references: inspiration,
    },
    {
      DB: quotaDb(),
      AI: {
        run: async (model, options) => {
          messages = options.messages;
          return { response: plumberDoc };
        },
      },
      ASSETS: {
        async fetch(request) {
          calls.push(new URL(request.url).pathname);
          return new Response(heroBytes);
        },
      },
      ASSETS_PHOTOS_ENABLED: "true",
    },
  );
  assert.equal(res.status, 200);
  assert.match(messages[1].content, /Existing HTML to revise:/);
  const { html, quality } = await res.json();
  assert.deepEqual(calls, ["/" + heroVariant.path]);
  assert.ok(html.includes(`src="data:image/webp;base64,${heroBytes.toString("base64")}"`));
  assert.ok(html.includes('alt="Kitchen plumber tap"'));
  assert.equal(quality.curated.used[0].id, "home-services.hero");
});

test("fallback seam: generateText with photoOptions embeds verified bytes / artwork on missing", async () => {
  // generateWithFallback in worker.mjs calls generateText with exactly
  // this shape (runner, model, messages, onOutput, photoOptions); the
  // provider eligibility/dispatch wrapper itself is not exercised
  // here (documented gap — needs fallback env/attestation fixtures).
  const provider = { run: async () => ({ response: plumberDoc }) };
  const ok = await generateText(provider, MODELS.qwen, [], () => {}, {
    assets: { fetch: async () => new Response(heroBytes) },
    baseUrl: "https://liveward.example/api/generate",
  });
  assert.ok(ok.html.includes(`src="data:image/webp;base64,${heroBytes.toString("base64")}"`));
  assert.equal(ok.quality.curated.used[0].id, "home-services.hero");
  const missing = await generateText(provider, MODELS.qwen, [], () => {}, {
    assets: { fetch: async () => new Response("no", { status: 404 }) },
    baseUrl: "https://liveward.example/api/generate",
  });
  assert.match(missing.html, /<img data-slot="hero"[^>]*src="data:image\/svg\+xml,/);
  assert.deepEqual(missing.quality.curated.unavailable, [
    { industry: "home-services", slot: "hero", reason: "fetch-failed" },
  ]);
});
