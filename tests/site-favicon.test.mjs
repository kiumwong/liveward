import assert from "node:assert/strict";
import test from "node:test";
import { crc32, inflateSync } from "node:zlib";
import { resolveCuratedPhotos } from "../public/curated-photos.js";
import { repairDocument } from "../public/design.js";
import {
  buildSiteRevisionArtifact,
  finalizeNormalizedSiteFavicon,
  makeDefaultSiteFavicon,
} from "../src/site-favicon.mjs";

function readIcon(input) {
  const { rel, type, sizes, href } = makeDefaultSiteFavicon(input);
  assert.deepEqual({ rel, type, sizes }, { rel: "icon", type: "image/png", sizes: "32x32" });
  assert.match(href, /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/);
  const png = Buffer.from(href.split(",")[1], "base64");
  assert.ok(png.length < 300, "default icon must stay under 300 bytes");
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = new Map();
  let offset = 8;
  while (offset < png.length) {
    const len = png.readUInt32BE(offset);
    const start = offset + 4;
    const end = start + 4 + len;
    const type = png.toString("ascii", start, start + 4);
    assert.equal(png.readUInt32BE(end), crc32(png.subarray(start, end)));
    assert.equal(chunks.has(type), false);
    chunks.set(type, png.subarray(start + 4, end));
    offset = end + 4;
  }
  assert.equal(offset, png.length);
  assert.deepEqual([...chunks.keys()], ["IHDR", "PLTE", "IDAT", "IEND"]);
  const head = chunks.get("IHDR");
  assert.equal(head.readUInt32BE(0), 32);
  assert.equal(head.readUInt32BE(4), 32);
  assert.deepEqual([...head.subarray(8)], [1, 3, 0, 0, 0]);
  assert.equal(chunks.get("IEND").length, 0);
  const pixels = inflateSync(chunks.get("IDAT"));
  assert.equal(pixels.length, 160);
  assert.ok(pixels.some(Boolean), "must contain a foreground mark");
  assert.ok(pixels.filter((_, i) => i % 5 === 0).every((byte) => byte === 0));
  return { href, palette: [...chunks.get("PLTE")] };
}

test("generated favicon is a deterministic, bounded PNG using the site's safe accent", () => {
  const icon = readIcon({ siteName: "Café Orchard", accent: "#fafafa" });
  assert.deepEqual(readIcon({ siteName: "  Cafe\u0301 Orchard ", accent: "#FAFAFA" }), icon);
  assert.deepEqual(icon.palette, [250, 250, 250, 0, 0, 0]);
  assert.deepEqual(
    readIcon({ siteName: "Café Orchard", accent: "#123456" }).palette,
    [18, 52, 86, 255, 255, 255],
  );
  assert.notEqual(readIcon({ siteName: "City Florist", accent: "#fafafa" }).href, icon.href);
});

test("missing, non-Latin and untrusted inputs still yield only safe local image bytes", () => {
  const name = "商店";
  assert.deepEqual(
    readIcon({ siteName: name, accent: "https://example.invalid/icon" }),
    readIcon({ siteName: name }),
  );
  assert.deepEqual(
    readIcon({ siteName: "<icon name>", accent: "rgb(0,0,0)" }),
    readIcon({ siteName: "<icon name>" }),
  );
  assert.deepEqual(
    readIcon({ siteName: "a".repeat(256) + "ignored" }),
    readIcon({ siteName: "a".repeat(256) }),
  );
  readIcon();
});

const artifact =
  '<!doctype html>\n<html lang="en"><head>\n<meta charset="utf-8"><title>Café</title></head><body><p>Café</p></body></html>';
const common = {
  revisionId: "rev-8",
  intent: { revisionId: "rev-8", mode: "default", siteName: "Café", accent: "#123456" },
  maxBytes: 4096,
  maxChars: 4096,
};

test("explicit matching revision inserts exactly one icon without changing other bytes", () => {
  const out = finalizeNormalizedSiteFavicon(artifact, common);
  const expected = readIcon(common.intent).href;
  const link =
    '\n<link rel="icon" type="image/png" sizes="32x32" data-liveward-favicon="v1" href="' +
    expected +
    '">';
  assert.ok(out.includes('<meta charset="utf-8"><title>Café</title>' + link + "</head>"));
  assert.equal(out.replace(link, ""), artifact);
  assert.equal(finalizeNormalizedSiteFavicon(out, common), out);
  assert.equal(
    finalizeNormalizedSiteFavicon(out, {
      ...common,
      intent: { ...common.intent, accent: "#FF0000" },
    }),
    out,
  );
});

test("legacy, opt-out, stale revision and unfamiliar or linked documents stay byte-identical", () => {
  for (const intent of [
    undefined,
    { ...common.intent, mode: "none" },
    { ...common.intent, revisionId: "rev-7" },
  ]) {
    assert.equal(finalizeNormalizedSiteFavicon(artifact, { ...common, intent }), artifact);
  }
  for (const input of [
    "<!-- <head> -->" + artifact,
    artifact.replace("</head>", ""),
    artifact.replace("<title>", '<link rel="icon" href="/other.png"><title>'),
    artifact.replace("<title>", '<link data-liveward-favicon="v1" href="/other.png"><title>'),
  ]) {
    assert.equal(finalizeNormalizedSiteFavicon(input, common), input);
  }
});

test("both character and UTF-8 byte caps guard the complete artifact", () => {
  const out = finalizeNormalizedSiteFavicon(artifact, common);
  const bytes = Buffer.byteLength(out);
  assert.ok(bytes > out.length); // the accented content distinguishes the two ceilings
  assert.equal(
    finalizeNormalizedSiteFavicon(artifact, { ...common, maxBytes: bytes, maxChars: out.length }),
    out,
  );
  assert.equal(
    finalizeNormalizedSiteFavicon(artifact, { ...common, maxBytes: bytes - 1 }),
    artifact,
  );
  assert.equal(
    finalizeNormalizedSiteFavicon(artifact, { ...common, maxChars: out.length - 1 }),
    artifact,
  );
});

test("typical repaired documents get the same revision icon despite head markup variants", () => {
  const href = readIcon(common.intent).href;
  for (const input of [
    artifact.replace("<!doctype html>\n", ""),
    artifact.replace('lang="en"', "lang=en"),
    artifact.replace("<head>", '<head data-note="layout > portrait">'),
    artifact.replace(
      "<title>",
      '<!-- note: </head><body> --><style>.a::after{content:"</head><body>"}</style><title>',
    ),
    artifact.replace("<title>Café", "<title>Café </head><body>"),
  ]) {
    const repaired = repairDocument(input, "preserve").html;
    const out = finalizeNormalizedSiteFavicon(repaired, common);
    assert.equal(out.split(href).length, 2);
    assert.equal(out.replace(/\n<link rel="icon"[^>]*>/, ""), repaired);
  }
});

test("comment, title, or style text cannot supply a missing real head/body boundary", () => {
  for (const markup of [
    "<!-- </head><body> --><title>Shop</title>",
    "<title>Shop </head><body></title>",
    '<style>.a::after{content:"</head><body>"}</style>',
    '<meta name="note" content="</head><body>">',
    "<title>Shop</title unexpected> Other </title></head><body>",
  ]) {
    const input = "<!doctype html><html><head>" + markup + "</html>";
    assert.equal(finalizeNormalizedSiteFavicon(input, common), input);
  }
});

const build = (html, options = {}) =>
  buildSiteRevisionArtifact(
    options.expectedRevisionId ?? common.revisionId,
    {
      html,
      revisionId: options.revisionId ?? common.revisionId,
      faviconIntent: Object.hasOwn(options, "intent") ? options.intent : common.intent,
    },
    {
      maxBytes: options.maxBytes ?? common.maxBytes,
      maxChars: options.maxChars ?? common.maxChars,
    },
  );

test("Download candidate and Publish repair modes consume matching revision icon bytes", async () => {
  const input = artifact.replace(
    "<title>",
    '<link rel="icon" href="https://example.invalid/icon.png"><title>',
  );
  const download = build(repairDocument(input).html);
  const publish = build(repairDocument(input, "preserve").html);
  assert.equal(download.favicon, "embedded");
  assert.equal(publish.favicon, "embedded");
  assert.equal(await new Blob([download.html], { type: "text/html" }).text(), publish.html);
  assert.ok(publish.html.includes(readIcon(common.intent).href));
  assert.ok(!publish.html.includes("example.invalid"));
});

test("egress uses only the selected revision, reports missing icons, and honors explicit opt-out", () => {
  const previous = build(artifact);
  assert.ok(previous.ok);
  assert.deepEqual(build(artifact, { revisionId: "rev-7" }), {
    ok: false,
    reason: "revision_unavailable",
  });
  assert.deepEqual(build(artifact, { intent: { ...common.intent, revisionId: "rev-7" } }), {
    ok: false,
    reason: "favicon_intent_unavailable",
  });
  const fresh = repairDocument(previous.html, "preserve").html;
  assert.deepEqual(build(fresh, { intent: { revisionId: "rev-8", mode: "none" } }), {
    ok: true,
    html: fresh,
    favicon: "disabled",
  });
  assert.ok(!fresh.includes("data-liveward-favicon"));
  assert.deepEqual(build(fresh, { intent: undefined }), {
    ok: true,
    html: fresh,
    favicon: "legacy",
  });
  const bytes = Buffer.byteLength(fresh);
  assert.deepEqual(build(fresh, { maxBytes: bytes }), {
    ok: true,
    html: fresh,
    favicon: "skipped",
  });
  assert.deepEqual(build(fresh, { maxBytes: bytes - 1 }), { ok: false, reason: "artifact_limit" });
});

test("photo-rich export and both Publish modes keep the icon stable without changing photo policy", async () => {
  const external = "https://example.invalid/remote-illustration.png";
  const source = artifact.replace(
    "<p>Café</p>",
    '<h1>Offline bakery café</h1><img id="licensed" data-slot="hero">' +
      '<img id="fallback" alt="Mountain view" src="' +
      external +
      '">',
  );
  const prepared = resolveCuratedPhotos(source).html;
  assert.match(prepared, /id="licensed"[^>]*src="data:image\/webp;base64,/);
  // Derive accepted bytes from the real fixture catalog, not a remote fetch.
  const photo = /id="licensed"[^>]*src="([^"]+)"/.exec(prepared)?.[1];
  assert.ok(photo);
  const cases = [
    {
      html: prepared,
      retains: true,
      legacy: /id="licensed"[^>]*src="data:image\/webp;base64,/,
      preserve: /id="licensed"[^>]*src="data:image\/webp;base64,/,
    },
    {
      html: source,
      legacy: /id="licensed"[^>]*src="data:image\/webp;base64,/,
      preserve: /id="licensed"[^>]*src="data:image\/svg\+xml,/,
    },
  ];
  const extractIcon = (html) => html.match(/\n<link rel="icon"[^>]* href="([^"]+)">/)?.[1];
  for (const scenario of cases) {
    const make = (mode) =>
      build(repairDocument(scenario.html, mode).html, { maxBytes: 160000, maxChars: 160000 });
    const download = make(undefined); // #192/#198 candidate invokes repairDocument(html)
    const publishDefault = make(null); // main, asset photos disabled or binding unavailable
    const publishPreserve = make("preserve"); // main, asset photos enabled and binding present
    const downloadBytes = await new Blob([download.html], { type: "text/html" }).text();
    assert.equal(downloadBytes, publishDefault.html);
    assert.match(downloadBytes, scenario.legacy);
    assert.match(publishPreserve.html, scenario.preserve);
    for (const result of [download, publishDefault, publishPreserve]) {
      assert.equal(result.favicon, "embedded");
      assert.equal(extractIcon(result.html), readIcon(common.intent).href);
      assert.match(result.html, /id="fallback"[^>]*src="data:image\/svg\+xml,/);
      assert.ok(!result.html.includes(external));
      if (scenario.retains) assert.ok(result.html.includes(photo));
    }
  }
  const defaultMode = repairDocument(source).html;
  const preserveMode = repairDocument(source, "preserve").html;
  assert.notEqual(defaultMode, preserveMode);
});
