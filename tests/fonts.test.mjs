import test from "node:test";
import assert from "node:assert/strict";
import { FONT_MENU, injectFonts, usedFamilies, fontMenuText } from "../src/fonts/inject.mjs";
import { FONT_DATA } from "../src/fonts/fonts-data.mjs";
import { FONT_FILES } from "../src/fonts/font-files.mjs";
import { repairDocument, stripInjectedFonts } from "../public/design.js";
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
  assert.match(once.html, /<head><style data-liveward-fonts>@font-face\{font-family:"Fraunces"/);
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
  assert.equal(photoGuidance("A plumbing company"), "");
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
  assert.match(out.html, /<style data-liveward-fonts>@font-face\{font-family:"Plus Jakarta Sans"/);
});
