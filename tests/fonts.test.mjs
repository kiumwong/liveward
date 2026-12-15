import test from "node:test";
import assert from "node:assert/strict";
import {
  FONT_MENU,
  fontFaceCss,
  fontNotice,
  injectFonts,
  usedFamilies,
  fontMenuText,
} from "../src/fonts/inject.mjs";
import { FONT_DATA } from "../src/fonts/fonts-data.mjs";
import { FONT_FILES } from "../src/fonts/font-files.mjs";
import { MAX_EMBEDDED_FONT_CHARS, repairDocument, stripInjectedFonts } from "../public/design.js";
import { curatedSubjectMatches } from "../public/curated-photos.js";
import { MODELS, generateText, generationMessages, photoGuidance } from "../src/generation.mjs";

const doc = (css) =>
  `<!doctype html><html lang="en"><head><title>x</title><style>${css}</style></head><body><h1>Hi</h1></body></html>`;

test("every menu font has embedded data and every data file is in the menu", () => {
  const keys = new Set();
  for (const f of Object.values(FONT_MENU))
    for (const [key] of f.faces) {
      assert.ok(FONT_DATA[key], key);
      keys.add(key);
    }
  assert.deepEqual([...keys].sort(), Object.keys(FONT_FILES).sort());
  assert.deepEqual(Object.keys(FONT_DATA).sort(), Object.keys(FONT_FILES).sort());
});

test("only menu families the CSS names are injected, at most two, idempotently", () => {
  const html = doc(
    'h1{font-family:"Fraunces",Georgia,serif}p{font-family:system-ui}.a{font-family: anton, Impact}.b{font-family:Syne}',
  );
  assert.deepEqual(usedFamilies(html), ["Fraunces", "Anton"]);
  const once = injectFonts(html);
  assert.deepEqual(once.families, ["Fraunces", "Anton"]);
  assert.match(
    once.html,
    /<head><style data-liveward-fonts>\/\* Fraunces: Copyright 2020 [^*]* SIL Open Font License 1\.1, https:\/\/openfontlicense\.org \*\/@font-face\{font-family:"Fraunces"/,
  );
  assert.equal(injectFonts(once.html).html, once.html);
  assert.equal(stripInjectedFonts(once.html), html);
  assert.equal(injectFonts(doc("h1{font-family:Georgia}")).families.length, 0);
});

test("fonts are skipped when they would exceed the document budget", () => {
  const html = doc('h1{font-family:"Bodoni Moda",serif}');
  assert.deepEqual(injectFonts(html, html.length + 100).families, []);
});

test("injected fonts survive repair, and other data URLs are still stripped", () => {
  const { html } = injectFonts(doc('h1{font-family:"Newsreader",serif}'));
  assert.equal(repairDocument(html).html, html);
  const bad = doc(
    "@font-face{src:url(data:font/ttf;base64,AAAA)}a{background:url(data:text/html;base64,AAAA)}",
  );
  assert.doesNotMatch(repairDocument(bad).html, /data:font\/ttf|data:text\/html/);
});

test("the brief offers the font menu and, for known industries, exact photo slots", () => {
  const cafe = generationMessages("A cozy coffee shop and bakery", null, MODELS.gemma)[0].content;
  assert.ok(cafe.includes(fontMenuText()));
  assert.match(cafe, /data-slot="hero" data-subject="coffee croissant"/);
  assert.match(photoGuidance("A plumbing company"), /NO PHOTOS are available/);
  assert.doesNotMatch(photoGuidance("A plumbing company"), /data-slot="hero" data-subject/);
  assert.match(photoGuidance("Wedding florist"), /data-slot="hero" data-subject="/);
});

test("generation embeds the chosen heading font", async () => {
  const content = doc('h1,h2{font-family:"Plus Jakarta Sans",system-ui,sans-serif}');
  const provider = {
    async run() {
      return {
        choices: [{ finish_reason: "stop", message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      };
    },
  };
  const out = await generateText(provider, MODELS.gemma, [{ role: "user", content: "x" }]);
  assert.match(
    out.html,
    /<style data-liveward-fonts>\/\* Plus Jakarta Sans: [^*]*\*\/@font-face\{font-family:"Plus Jakarta Sans"/,
  );
});

test("fonts named through CSS variables and the font shorthand are detected", () => {
  assert.deepEqual(
    usedFamilies(
      doc(
        ':root{--heading:"Inter Tight",system-ui}h1{font:600 3rem/1 Fraunces,serif}body{font-family:system-ui}',
      ),
    ),
    ["Inter Tight", "Fraunces"],
  );
  assert.deepEqual(
    usedFamilies(doc('h1{font-family:"EB Garamond"}p{font-family:"Cormorant Garamond"}')),
    ["EB Garamond", "Cormorant Garamond"],
  );
  assert.deepEqual(usedFamilies(doc("h1{font-size:2rem;font-weight:700}")), []);
});

test("every embedded family carries its OFL copyright notice", () => {
  for (const family of Object.keys(FONT_MENU)) {
    const notice = fontNotice(family);
    assert.match(
      notice,
      /^\/\* .+: Copyright \d{4}.* SIL Open Font License 1\.1, https:\/\/openfontlicense\.org \*\/$/,
    );
    assert.equal(notice.indexOf("*/"), notice.length - 2);
    assert.ok(fontFaceCss(family).startsWith(notice));
  }
});

test("repair strips oversized woff2 data URLs", () => {
  const big = "A".repeat(MAX_EMBEDDED_FONT_CHARS);
  const html = doc(`@font-face{font-family:X;src:url(data:font/woff2;base64,${big})}`);
  assert.doesNotMatch(repairDocument(html).html, /data:font\/woff2/);
});

test("photo guidance asks for descriptive alt text that still matches the photo", () => {
  const brief = photoGuidance("A cozy coffee shop and bakery");
  assert.match(
    brief,
    /data-slot="hero" data-subject="coffee croissant" \(alt words: coffee counter croissant wooden\)/,
  );
  assert.doesNotMatch(brief, /only the subject words/);
  for (const alt of ["Croissant and coffee on a wooden counter", "Homemade cookies"])
    assert.ok(
      curatedSubjectMatches(alt, {
        id: alt.startsWith("Croissant") ? "dessert-cafe.hero" : "dessert-cafe.product-1",
      }),
      alt,
    );
});

test("the brief forbids invented prices, hours and addresses", () => {
  const brief = generationMessages("A plumber", null, MODELS.gemma)[0].content;
  assert.match(
    brief,
    /Never invent prices, rates, fees, opening hours, days or times \(including order or delivery cut-off times\), street addresses, suite or unit numbers, postcodes, ZIP codes or service areas/,
  );
});

test("when the full family won't fit, the regular face is still embedded", () => {
  const html = doc('h1{font-family:"Instrument Serif",serif}');
  const full = injectFonts(html).html.length;
  const regular = html.length + fontFaceCss("Instrument Serif", true).length + 64;
  assert.ok(regular < full);
  const r = injectFonts(html, regular + 10);
  assert.deepEqual(r.families, ["Instrument Serif"]);
  assert.doesNotMatch(r.html, /font-style:italic/);
  assert.match(injectFonts(html).html, /font-style:italic/);
});
