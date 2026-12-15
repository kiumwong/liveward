import test from "node:test";
import assert from "node:assert/strict";
import {
  ADDRESS_PLACEHOLDER,
  HOURS_PLACEHOLDER,
  TIME_PLACEHOLDER,
  scrubInventedFacts,
  userSourceText,
} from "../src/facts.mjs";
import { MODELS, generateText } from "../src/generation.mjs";
import { DESIGN_BRIEF } from "../public/design.js";

const page = (body, head = "") =>
  `<!doctype html><html><head><title>Acme</title>${head}</head><body>${body}</body></html>`;

test("invented postcodes, ZIP codes, street addresses and suite numbers become a placeholder", () => {
  for (const text of [
    "Suite 4 City Centre, EX1 1AA",
    "City Centre, EX1 1AA",
    "Portland, OR 97201",
    "Toronto, K1A 0B1",
    "124 Artisan Way",
    "123 Bloom Street, Floral District",
    "Ledger Lane, Suite 4",
  ]) {
    const { html, report } = scrubInventedFacts(page(`<p>${text}</p>`), "A florist", 2026);
    assert.ok(html.includes(`<p>${ADDRESS_PLACEHOLDER}</p>`), text);
    assert.equal(report.addresses, 1, text);
  }
});

test("an address, postcode or time the user gave is kept", () => {
  const source = "Bakery at 12 Market Street, Exeter EX1 1AA. Open 9am-5pm, order before 2pm.";
  const body = "<p>12 Market Street, Exeter EX1 1AA</p><p>Open 9am–5pm</p><p>Order before 2 PM</p>";
  const { html, report } = scrubInventedFacts(page(body), source, 2026);
  assert.ok(html.includes("<p>12 Market Street, Exeter EX1 1AA</p>"));
  assert.ok(html.includes("<p>Open 9am–5pm</p>"));
  assert.ok(html.includes("<p>Order before 2 PM</p>"));
  assert.deepEqual(report, { addresses: 0, times: 0, years: 0 });
});

test("invented opening hours become a placeholder; a single invented time is marked", () => {
  const { html, report } = scrubInventedFacts(
    page(
      "<p>Mon–Fri: 8am–6pm</p><p>07:00 — 16:00</p><p>Order before 12:00 PM for same-day delivery.</p>",
    ),
    "A florist",
    2026,
  );
  assert.equal(html.split(HOURS_PLACEHOLDER).length - 1, 2);
  assert.ok(html.includes(`<p>Order before ${TIME_PLACEHOLDER} for same-day delivery.</p>`));
  assert.equal(report.times, 5);
});

test("a stale copyright year is updated, and a copyright name is not an address", () => {
  const { html, report } = scrubInventedFacts(
    page("<p>&copy; 2023 Ledger Lane Accounting. All rights reserved.</p><p>© 2026 Acme</p>"),
    "An accountant called Ledger Lane",
    2026,
  );
  assert.ok(html.includes("<p>&copy; 2026 Ledger Lane Accounting. All rights reserved.</p>"));
  assert.ok(html.includes("<p>© 2026 Acme</p>"));
  assert.deepEqual(report, { addresses: 0, times: 0, years: 1 });
});

test("only visible text is checked: styles, scripts, comments and attributes are untouched", () => {
  const head = "<style>.a{font:12px/1.5 x}/* 12:00 EX1 1AA */</style>";
  const body =
    '<!-- 9am 124 Artisan Way --><a href="#x" data-t="10:30" title="EX1 1AA">Book</a><p>1:1 coaching, 16:9 video, $12.00, 24/7 support, 4.9 rating</p>';
  const input = page(body, head);
  const { html, report } = scrubInventedFacts(input, "", 2026);
  assert.equal(html, input);
  assert.deepEqual(report, { addresses: 0, times: 0, years: 0 });
});

test("ordinary copy with numbers is not mistaken for an address", () => {
  const input = page(
    "<p>We bake 12 loaves every morning.</p><p>Join 300 Happy Customers</p><p>5 Star Service</p>",
  );
  assert.equal(scrubInventedFacts(input, "", 2026).html, input);
});

test("user source text is the user messages only", () => {
  assert.equal(
    userSourceText([
      { role: "system", content: "12 Market Street" },
      { role: "user", content: "A bakery" },
      { role: "user", content: [{ type: "text", text: "Open 9am" }] },
    ]),
    "A bakery\nOpen 9am",
  );
  assert.equal(userSourceText(null), "");
});

test("the brief forbids invented cut-off times, suite numbers, ZIP codes and copyright years", () => {
  assert.match(DESIGN_BRIEF, /order or delivery cut-off times/);
  assert.match(DESIGN_BRIEF, /suite or unit numbers, postcodes, ZIP codes/);
  assert.match(DESIGN_BRIEF, /copyright line without a year/);
});

test("generation replaces invented details in model output and reports them", async () => {
  const content = page(
    "<h1>Ledger Lane</h1><footer><p>Suite 4 City Centre, EX1 1AA</p><p>Mon–Fri: 9am–5pm</p><p>&copy; 2023 Ledger Lane</p></footer>",
  );
  const provider = {
    async run() {
      return {
        choices: [{ finish_reason: "stop", message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      };
    },
  };
  const out = await generateText(provider, MODELS.gemma, [
    { role: "user", content: "An accountant called Ledger Lane" },
  ]);
  assert.ok(out.html.includes(ADDRESS_PLACEHOLDER));
  assert.ok(out.html.includes(HOURS_PLACEHOLDER));
  assert.doesNotMatch(out.html, /EX1 1AA|9am|2023/);
  assert.equal(out.quality.facts.addresses, 1);
  assert.equal(out.quality.facts.times, 2);
  assert.equal(out.quality.facts.years, 1);
});
