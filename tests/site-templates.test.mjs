import test from "node:test";
import assert from "node:assert/strict";
import { renderSite } from "../src/site-templates/render.mjs";
import { TEMPLATES } from "../src/site-templates/templates.mjs";
import { FONT_DATA } from "../src/site-templates/fonts-data.mjs";
import { FONT_FILES } from "../src/site-templates/font-files.mjs";
import {
  TEMPLATE_IDS,
  contentMessages,
  normalizeContent,
  parseContent,
  ContentError,
} from "../src/site-templates/content.mjs";
import { repairDocument } from "../public/design.js";
import { GenerationError, MODELS, generateText } from "../src/generation.mjs";
import { parseTemplatedSite, templatesEnabled } from "../src/worker.mjs";
import { SAMPLES } from "./fixtures/site-template-samples.mjs";

const sample = (id) => normalizeContent({ ...structuredClone(SAMPLES[id]), template: id });

test("every template has a sample and every sample renders a safe, bounded document", () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), [...TEMPLATE_IDS].sort());
  for (const id of TEMPLATE_IDS) {
    const html = renderSite(sample(id));
    assert.ok(html.length < 160000, id + " under the document cap");
    assert.match(html, /^<!doctype html><html lang="en">/);
    assert.equal(html.match(/<\/html>/g).length, 1);
    assert.doesNotMatch(html, /<script|<iframe|<link\b|@import|javascript:/i);
    assert.doesNotMatch(html, /(?:src|href)\s*=\s*["']?https?:/i, id + " has no remote resources");
    assert.doesNotMatch(html, /url\(\s*["']?https?:/i);
    assert.doesNotMatch(html, /<img\b(?![^>]*\ssrc=)/, id + " leaves no empty photo slots");
    assert.equal((html.match(/<h1>/g) || []).length, 1, id + " has one h1");
    for (const [, href] of html.matchAll(/href="#([^"]*)"/g))
      if (href && href !== "top" && href !== "contact")
        assert.match(html, new RegExp(`id="${href}"`), id + " nav target #" + href);
  }
});

test("template fonts exist, are embedded and survive the repair pass", () => {
  for (const [id, t] of Object.entries(TEMPLATES)) {
    for (const f of t.fonts) assert.ok(FONT_DATA[f.key], id + " font " + f.key);
    const html = renderSite(sample(id));
    const repaired = repairDocument(html).html;
    assert.equal(repaired, html, id + " needs no repair");
    assert.match(repaired, /url\(data:font\/woff2;base64,/);
  }
  assert.deepEqual(Object.keys(FONT_DATA).sort(), Object.keys(FONT_FILES).sort());
});

test("repair still strips font and other data URLs that are not WOFF2", () => {
  const html =
    "<!doctype html><html><head><style>@font-face{src:url(data:font/ttf;base64,AAAA)}a{background:url(data:text/html;base64,AAAA)}</style></head><body></body></html>";
  const { html: out } = repairDocument(html);
  assert.doesNotMatch(out, /data:font\/ttf|data:text\/html/);
});

test("all model text is escaped, and only one *accent* becomes markup", () => {
  const c = sample("civic");
  c.brand.name = '<img src=x onerror="alert(1)">';
  c.hero.title = "Fast *<b>help</b>* now";
  c.sections[0].items[0].body = "</p><script>alert(1)</script>";
  c.contact.email = '"><a href="https://evil.example">x</a>';
  const html = renderSite(c);
  assert.doesNotMatch(html, /<img src=x|<script>|<b>help|href="https:\/\/evil/);
  assert.match(html, /<h1>Fast <em>&lt;b&gt;help&lt;\/b&gt;<\/em> now<\/h1>/);
});

test("photo slots use curated photos only when the industry matches", () => {
  const cafe = renderSite(sample("hearth"));
  assert.match(cafe, /<img[^>]+data-slot="hero"[^>]+src="data:image\/webp;base64,/);
  assert.match(cafe, /data-liveward-credits/);
  const plumber = renderSite(sample("civic"));
  assert.doesNotMatch(plumber, /data:image\/webp/);
  assert.match(plumber, /<figure class="media hero__media has-badge"/);
});

test("content normalization keeps only known, bounded fields", () => {
  const c = normalizeContent({
    template: "constructor",
    brand: { name: "  Acme\u0007 Co  ", tagline: 5, extra: "x" },
    hero: { title: "x".repeat(500), proof: [{ value: "a", label: "b" }, "junk", null] },
    sections: [
      { kind: "features", title: "Services", items: [{ title: "One", body: "Two" }, {}] },
      { kind: "script", title: "Nope", items: [{ title: "x" }] },
      { kind: "menu", title: "Empty", groups: [] },
      { kind: "about", title: "About", paragraphs: ["Hi"], stats: [{ value: "1", label: "x" }] },
    ],
    __proto__: { polluted: true },
  });
  assert.equal(c.template, "hearth");
  assert.equal(c.brand.name, "Acme Co");
  assert.equal(c.brand.tagline, "5");
  assert.equal(c.hero.title.length, 140);
  assert.equal(c.hero.primaryCta, "Get in touch");
  assert.equal(c.hero.proof.length, 1);
  assert.deepEqual(
    c.sections.map((s) => s.kind),
    ["features", "about"],
  );
  assert.equal(c.sections[0].items.length, 1);
  assert.deepEqual(c.sections[1].stats, [], "partial stats are dropped");
  assert.equal(c.cta.title, c.hero.title, "missing CTA falls back to the hero");
  assert.equal(Object.hasOwn(c.brand, "extra"), false);
});

test("content parsing tolerates fences and prose but rejects incomplete content", () => {
  const raw =
    "Here you go:\n```json\n" + JSON.stringify({ ...SAMPLES.calm, template: "calm" }) + "\n```";
  assert.equal(parseContent(raw).template, "calm");
  assert.throws(() => parseContent("no json"), ContentError);
  assert.throws(() => parseContent("{not json}"), ContentError);
  assert.throws(() => parseContent('{"brand":{"name":"x"}}'), ContentError);
});

test("the content prompt offers every template and asks for JSON only", () => {
  const [system, user] = contentMessages("A bakery");
  for (const id of TEMPLATE_IDS) assert.match(system.content, new RegExp(`"${id}"`));
  assert.match(system.content, /Output ONLY one JSON object/);
  assert.equal(user.content, "A bakery");
});

test("site templates are off unless SITE_TEMPLATES is exactly on", () => {
  assert.equal(templatesEnabled({}), false);
  assert.equal(templatesEnabled({ SITE_TEMPLATES: "true" }), false);
  assert.equal(templatesEnabled({ SITE_TEMPLATES: "on" }), true);
});

test("generateText renders templated content through the same provider contract", async () => {
  const content = JSON.stringify({ ...SAMPLES.pulse, template: "pulse" });
  const provider = {
    async run() {
      return {
        choices: [{ finish_reason: "stop", message: { content } }],
        usage: { prompt_tokens: 900, completion_tokens: 1400 },
      };
    },
  };
  const out = await generateText(
    provider,
    MODELS.gemma,
    contentMessages("A gym"),
    () => {},
    parseTemplatedSite,
  );
  assert.match(out.html, /<title>Ironside \| /);
  assert.equal(out.quality.total, 0);
  const bad = {
    async run() {
      return {
        choices: [{ finish_reason: "stop", message: { content: "sorry" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      };
    },
  };
  await assert.rejects(
    generateText(bad, MODELS.gemma, contentMessages("x"), () => {}, parseTemplatedSite),
    (e) => e instanceof GenerationError && e.code === "incomplete_content",
  );
});
