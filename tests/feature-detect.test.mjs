import test from "node:test";
import assert from "node:assert/strict";
import {
  detectFeatures,
  safeFeatures,
  PATTERNS,
  BOOKING_PROVIDERS,
} from "../src/feature-detect.mjs";
import { FEATURE_LABELS } from "../public/feature-labels.js";
import { validateEvidence, evidenceContext, inspectSnapshot } from "../src/references.mjs";
import { generationMessages, MODELS } from "../src/generation.mjs";

const img = '<img src="/p.jpg" alt="Secret Brand dish">';
const page = `<!doctype html><html><head><title>Secret Brand Bistro</title></head><body>
<header class="top"><nav><a href="/">Secret Brand</a></nav></header>
<section class="hero"><h1>Secret Brand Bistro</h1>${img}<a href="#menu">See menu</a></section>
<section id="menu"><h2>Menu</h2><ul>
<li>Toast $8</li><li>Eggs $12.50</li><li>Pancakes $11</li><li>Coffee $4</li><li>Tea $3</li></ul></section>
<section class="swiper gallery"><h2>Photos</h2>${img.repeat(7)}</section>
<section><h2>What people say</h2><blockquote>Best brunch</blockquote><blockquote>Lovely</blockquote></section>
<section><h2>FAQ</h2><details><summary>Parking?</summary>Yes</details><details><summary>Dogs?</summary>Yes</details><details><summary>Kids?</summary>Yes</details></section>
<section><h2>Reserve</h2><iframe src="https://widgets.opentable.com/secret-brand-123"></iframe></section>
<section><h2>Find us</h2><iframe src="https://www.google.com/maps/embed?pb=secret"></iframe></section>
<footer><form><input type="email" name="e"><button>Join</button></form></footer>
<script src="https://evil.example/tracker.js"></script>
</body></html>`;

test("detects each catalog pattern on a typical small-business page", () => {
  const found = detectFeatures(page).map((f) => f.pattern + ":" + f.variant);
  assert.deepEqual(found, [
    "hero:media",
    "menu:list",
    "gallery:carousel",
    "reviews:quotes",
    "faq:accordion",
    "booking:embed",
    "hours-map:map",
    "newsletter:signup",
  ]);
});

test("detected features carry no source text, URLs, hosts or class names", () => {
  const out = JSON.stringify(detectFeatures(page));
  assert.doesNotMatch(out, /Secret|Brand|opentable\.com|evil|google|swiper|Toast|http/i);
});

test("a booking link in the header counts as a site feature", () => {
  const html =
    '<body><header><a href="https://calendly.com/someone/30min">Book now</a></header><section><h1>Hi</h1></section></body>';
  const booking = detectFeatures(html).find((f) => f.pattern === "booking");
  assert.deepEqual(
    { id: booking.id, variant: booking.variant, provider: booking.provider },
    { id: "booking-link", variant: "link", provider: undefined },
  );
});

test("lookalike hosts are not booking providers", () => {
  const html =
    '<body><section><a href="https://notcalendly.com.evil.example/x">Book</a></section></body>';
  assert.equal(
    detectFeatures(html).some((f) => f.pattern === "booking"),
    false,
  );
});

test("bad input yields no features", () => {
  assert.deepEqual(detectFeatures(null), []);
  assert.deepEqual(detectFeatures("x".repeat(600000)), []);
  assert.deepEqual(detectFeatures("<body><p>plain</p></body>"), []);
});

test("safeFeatures keeps only catalog values and drops everything else", () => {
  const out = safeFeatures([
    {
      id: "menu-list",
      pattern: "menu",
      variant: "list",
      counts: { prices: 5, items: 9, images: -1 },
    },
    { id: "booking-link", pattern: "booking", variant: "link", provider: "evil", counts: {} },
    { id: "menu-<script>", pattern: "menu", variant: "<script>" },
    { id: "menu-list", pattern: "menu", variant: "list" },
    { id: "f1", pattern: "faq", variant: "list" },
    { id: "toString-x", pattern: "toString", variant: "x" },
    "junk",
  ]);
  assert.deepEqual(out, [
    {
      id: "menu-list",
      kind: "menu",
      pattern: "menu",
      variant: "list",
      counts: { images: 0, prices: 5, items: 9 },
    },
    {
      id: "booking-link",
      kind: "booking",
      pattern: "booking",
      variant: "link",
      counts: { images: 0, prices: 0, items: 0 },
    },
  ]);
});

test("feature ids are stable across detection order and carry no provider", () => {
  const a = detectFeatures(page);
  const reordered = page.replace(
    /(<section id="menu">[\s\S]*?<\/section>)([\s\S]*?)(<section><h2>FAQ[\s\S]*?<\/section>)/,
    "$3$2$1",
  );
  const b = detectFeatures(reordered);
  const ids = (list) => Object.fromEntries(list.map((f) => [f.pattern, f.id]));
  assert.deepEqual(ids(a), ids(b));
  assert.notDeepEqual(
    a.map((f) => f.id),
    b.map((f) => f.id),
  );
  assert.equal(
    a.some((f) => "provider" in f),
    false,
  );
});

test("detection that found nothing is kept as an empty list, distinct from an old record", () => {
  const base = {
    schemaVersion: 1,
    kind: "website",
    source: "https://example.com/",
    digest: "a".repeat(64),
  };
  const [found, old] = validateEvidence([
    { ...base, observations: { features: [] } },
    { ...base, observations: {} },
  ]);
  assert.deepEqual(found.observations.features, []);
  assert.equal("features" in old.observations, false);
});

test("booking labels promise only what generation builds", () => {
  assert.doesNotMatch(FEATURE_LABELS["booking:embed"], /embed/i);
  assert.doesNotMatch(FEATURE_LABELS["booking:link"], /embed/i);
});

test("generation never invents reviews, form backends or third-party booking widgets", () => {
  const system = generationMessages("A cafe", null, MODELS.qwen, [])[0].content;
  assert.match(system, /instead of adding a duplicate/);
  assert.match(system, /never embed a third-party widget/);
  assert.match(system, /never claim messages or signups are received/);
  assert.match(system, /Never invent reviews, testimonials, FAQ answers/);
});

test("every pattern and variant has a Studio label", () => {
  for (const [pattern, spec] of Object.entries(PATTERNS))
    for (const variant of spec.variants)
      assert.ok(FEATURE_LABELS[pattern + ":" + variant], pattern + ":" + variant);
  assert.ok(Object.keys(BOOKING_PROVIDERS).length > 5);
});

test("only ticked features reach the model, as catalog values", async () => {
  const evidence = await inspectSnapshot("https://example.com/", page);
  const features = evidence.observations.features;
  const menu = features.find((f) => f.pattern === "menu");
  const booking = features.find((f) => f.pattern === "booking");
  const [e] = validateEvidence([{ ...evidence, borrow: [menu.id, booking.id, "faq-nope", 7] }]);
  assert.deepEqual(e.borrow, [menu.id, booking.id]);
  const [context] = evidenceContext([e]);
  assert.equal("features" in context.observations, false);
  assert.deepEqual(context.borrowFeatures, [
    { kind: "menu", pattern: "menu", variant: "list" },
    { kind: "booking", pattern: "booking", variant: "embed" },
  ]);
  const messages = generationMessages("A brunch cafe", null, MODELS.qwen, [context]);
  assert.match(messages[1].content, /"borrowFeatures"/);
  assert.match(messages[0].content, /borrowFeatures/);
  assert.doesNotMatch(messages[1].content, /Secret|example\.com|opentable/i);
});

test("without ticks the generation context is unchanged by detection", async () => {
  const evidence = await inspectSnapshot("https://example.com/", page);
  const [context] = evidenceContext(validateEvidence([evidence]));
  assert.equal("borrowFeatures" in context, false);
  assert.equal("features" in context.observations, false);
});

const classify = (body) =>
  detectFeatures("<body>" + body + "</body>").map((f) => f.pattern + ":" + f.variant);

test("a contact form with name, email and message is a contact form, not a newsletter", () => {
  assert.deepEqual(
    classify(
      '<section><h2>Get in touch</h2><form><input name="n"><input type="email" name="e"><textarea name="m"></textarea><button>Send</button></form></section>',
    ),
    ["contact-form:form"],
  );
  assert.deepEqual(
    classify(
      '<section><h2>Write to us</h2><form><input type="email" name="e"><textarea name="m"></textarea></form></section>',
    ),
    ["contact-form:form"],
  );
});

test("a genuine newsletter signup is still a newsletter", () => {
  assert.deepEqual(
    classify('<section><h2>Stay in the loop</h2><form><input type="email"></form></section>'),
    ["newsletter:signup"],
  );
  assert.deepEqual(
    classify(
      '<section><h2>Subscribe to our newsletter</h2><form><input name="n"><input type="email"></form></section>',
    ),
    ["newsletter:signup"],
  );
});

test("a booking link beside an unrelated map iframe is a booking button, not an embed", () => {
  const found = detectFeatures(
    '<body><section><h2>Visit</h2><a href="https://calendly.com/x/30">Book</a><iframe src="https://www.google.com/maps/embed?pb=1"></iframe></section></body>',
  ).find((f) => f.pattern === "booking");
  assert.equal(found.variant, "link");
});

test("a provider iframe or widget script is an embedded booking", () => {
  for (const tagHtml of [
    '<iframe src="https://widgets.resy.com/x"></iframe>',
    '<script src="https://assets.calendly.com/assets/external/widget.js"></script><div></div><p>Book</p>',
  ]) {
    const found = detectFeatures(
      "<body><section><h2>Book</h2>" + tagHtml + "</section></body>",
    ).find((f) => f.pattern === "booking");
    assert.equal(found.variant, "embed", tagHtml);
  }
});
