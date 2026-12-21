import test from "node:test";
import assert from "node:assert/strict";
import {
  ADDRESS_PLACEHOLDER,
  DELIVERY_PLACEHOLDER,
  EMAIL_PLACEHOLDER,
  HOURS_PLACEHOLDER,
  PHONE_PLACEHOLDER,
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
  assert.deepEqual(report, { addresses: 0, times: 0, years: 0, contact: 0, claims: 0 });
});

test("invented opening hours become a placeholder; a single invented time is marked", () => {
  const { html, report } = scrubInventedFacts(
    page("<p>Mon–Fri: 8am–6pm</p><p>07:00 — 16:00</p><p>Order before 12:00 PM.</p>"),
    "A florist",
    2026,
  );
  assert.equal(html.split(HOURS_PLACEHOLDER).length - 1, 2);
  assert.ok(html.includes(`<p>Order before ${TIME_PLACEHOLDER}</p>`));
  assert.equal(report.times, 5);
});

test("supplied day and time pairs are kept; only the unsupported entries are replaced", () => {
  const source = "Open Mondays at 9am";
  const { html } = scrubInventedFacts(page("<p>Mon 9am, Tue 8am, Wed 7am</p>"), source, 2026);
  assert.ok(html.includes(`<p>Mon 9am, ${HOURS_PLACEHOLDER}</p>`), html);
  const full = "Open Monday to Friday 9am to 5pm";
  const kept = scrubInventedFacts(page("<p>Mon–Fri: 9am–5pm</p>"), full, 2026);
  assert.ok(kept.html.includes("<p>Mon–Fri: 9am–5pm</p>"));
  assert.equal(kept.report.times + kept.report.claims, 0);
  const wider = scrubInventedFacts(page("<p>Mon–Sat: 9am–5pm</p>"), full, 2026);
  assert.ok(wider.html.includes(`<p>${HOURS_PLACEHOLDER}</p>`));
});

test("an unsupported schedule claim is replaced even when its clock times are supplied", () => {
  const { html, report } = scrubInventedFacts(
    page("<p>Open seven days, 9am–5pm</p>"),
    "Monday only, 9am–5pm",
    2026,
  );
  assert.ok(html.includes(`<p>${HOURS_PLACEHOLDER}</p>`));
  assert.equal(report.claims, 1);
});

test("with no hours given, claims such as daily are replaced; ordinary day words are not", () => {
  const { html } = scrubInventedFacts(
    page("<p>Hours: daily</p><p>Sunday brunch</p><p>Join us for Monday coffee</p>"),
    "A cafe",
    2026,
  );
  assert.ok(html.includes(`<p>${HOURS_PLACEHOLDER}</p>`));
  assert.ok(html.includes("<p>Sunday brunch</p>"));
  assert.ok(html.includes("<p>Join us for Monday coffee</p>"));
});

test("a delivery or shipping claim the user never mentioned is replaced, a given one is kept", () => {
  const body = "<p>Order before 12pm for same-day delivery</p><p>We bake daily.</p>";
  const none = scrubInventedFacts(page(body), "A bakery", 2026);
  assert.ok(none.html.includes(`<p>${DELIVERY_PLACEHOLDER}</p>`));
  assert.equal(none.report.claims, 1);
  const given = scrubInventedFacts(page(body), "A bakery with same-day delivery", 2026);
  assert.ok(given.html.includes(`<p>Order before ${TIME_PLACEHOLDER} for same-day delivery</p>`));
});

test("explicit delivery restrictions win over an invented service or speed", () => {
  const line = "<p>Order before 12pm for same-day delivery.</p>";
  const pickup = scrubInventedFacts(page(line), "Pickup only, no delivery.", 2026);
  assert.ok(pickup.html.includes(`<p>${DELIVERY_PLACEHOLDER}.</p>`), pickup.html);
  const nextDay = scrubInventedFacts(
    page("<p>Same-day delivery available.</p><p>Next-day delivery available.</p>"),
    "We deliver locally, next-day only.",
    2026,
  );
  assert.ok(
    nextDay.html.includes(`<p>${DELIVERY_PLACEHOLDER}.</p><p>Next-day delivery available.</p>`),
  );
  const shipping = scrubInventedFacts(
    page("<p>Free shipping on every order.</p>"),
    "We deliver locally",
    2026,
  );
  assert.ok(shipping.html.includes(DELIVERY_PLACEHOLDER));
});

test("a closed day can't become an opening, and entries don't pair across sentences", () => {
  const source = "We\u2019re closed Monday. Open Tuesday at 9am.";
  const { html } = scrubInventedFacts(page("<p>Monday 9am; Tuesday 9am</p>"), source, 2026);
  assert.ok(html.includes(`<p>${HOURS_PLACEHOLDER}; Tuesday 9am</p>`), html);
  const flipped = scrubInventedFacts(page("<p>Monday open</p>"), "Monday closed", 2026);
  assert.ok(flipped.html.includes(`<p>${HOURS_PLACEHOLDER}</p>`));
  const closed = scrubInventedFacts(
    page("<p>Closed Monday</p>"),
    "We\u2019re closed Monday.",
    2026,
  );
  assert.ok(closed.html.includes("<p>Closed Monday</p>"));
});

test("day and time pairs are matched as pairs, not as two independent sets", () => {
  const source = "Monday 9am; Tuesday 5pm";
  const swapped = scrubInventedFacts(page("<p>Monday 5pm; Tuesday 9am</p>"), source, 2026);
  assert.ok(swapped.html.includes(`<p>${HOURS_PLACEHOLDER}</p>`), swapped.html);
  const same = scrubInventedFacts(page("<p>Monday 9am; Tuesday 5pm</p>"), source, 2026);
  assert.ok(same.html.includes("<p>Monday 9am; Tuesday 5pm</p>"));
  const mixed = scrubInventedFacts(
    page("<p>Mon–Fri 9am–5pm</p><p>Closed Sunday</p>"),
    "Open Monday to Friday 9am to 5pm, closed Sunday.",
    2026,
  );
  assert.ok(mixed.html.includes("<p>Mon–Fri 9am–5pm</p><p>Closed Sunday</p>"), mixed.html);
});

test("a supplied phone number is recognised in any formatting, including its tel: link", () => {
  const source = "Phone 415-555-0132";
  const input = page(
    '<p>+1 (415) 555-0132</p><a href="tel:+14155550132">Call</a><a href="tel:+14155559999">Other</a>',
  );
  const { html, report } = scrubInventedFacts(input, source, 2026);
  assert.ok(html.includes("<p>+1 (415) 555-0132</p>"));
  assert.ok(html.includes('<a href="tel:+14155550132">Call</a>'));
  assert.ok(html.includes('<a href="#">Other</a>'));
  assert.equal(report.contact, 1);
});

test("an explicit different country code is not accepted on the strength of the suffix", () => {
  const input = page(
    '<p>+44 415 555 0132</p><a href="tel:+44 4155550132">Call</a><a href="tel:+14155550132">US</a>',
  );
  const { html, report } = scrubInventedFacts(input, "Phone 415-555-0132", 2026);
  assert.ok(html.includes("<p>Phone: add yours</p>"), html);
  assert.ok(html.includes('<a href="#">Call</a>'));
  assert.ok(html.includes('<a href="tel:+14155550132">US</a>'));
  assert.equal(report.contact, 2);
  // A number the user gave with its own country code is kept, with or without it.
  const kept = scrubInventedFacts(
    page("<p>020 7946 0958</p><p>+44 20 7946 0958</p>"),
    "Call +44 20 7946 0958",
    2026,
  );
  assert.ok(kept.html.includes("<p>020 7946 0958</p><p>+44 20 7946 0958</p>"), kept.html);
});

test("a malformed contact link is neutralised and never throws", () => {
  const input = page('<a href="mailto:%ZZ">Email</a><a href="tel:%E0%A4%A">Call</a>');
  const { html } = scrubInventedFacts(input, "A florist", 2026);
  assert.equal(html, page('<a href="#">Email</a><a href="#">Call</a>'));
});

test("missing contact details become plain labelled placeholders, and links to them are neutralised", () => {
  const body =
    '<p>(555) 123-4567</p><p>hello@example.com</p><p>Call 555-0123</p><a href="tel:5550123">Call</a><a href="mailto:hi@x.example">Email</a>';
  const { html, report } = scrubInventedFacts(page(body), "A florist", 2026);
  assert.ok(html.includes(`<p>${PHONE_PLACEHOLDER}</p>`));
  assert.ok(html.includes(`<p>${EMAIL_PLACEHOLDER}</p>`));
  assert.ok(html.includes("<p>Call (add phone)</p>"));
  assert.doesNotMatch(html, /555|example/);
  assert.equal(report.contact, 5);
  const given = scrubInventedFacts(
    page('<p>555-0123</p><a href="mailto:hi@acme.com">hi@acme.com</a>'),
    "Phone 555-0123, email hi@acme.com",
    2026,
  );
  assert.ok(given.html.includes('<p>555-0123</p><a href="mailto:hi@acme.com">hi@acme.com</a>'));
  assert.equal(given.report.contact, 0);
});

test("prices, ratios, dates and year ranges are not mistaken for phone numbers", () => {
  const input = page(
    "<p>$1,200.00 or 12.50</p><p>2019-2024</p><p>2026-12-15</p><p>1:1 coaching, 16:9 video</p><p>Est. 1998</p>",
  );
  assert.equal(scrubInventedFacts(input, "", 2026).html, input);
});

test("a stale copyright year is updated, and a copyright name is not an address", () => {
  const { html, report } = scrubInventedFacts(
    page("<p>&copy; 2023 Ledger Lane Accounting. All rights reserved.</p><p>© 2026 Acme</p>"),
    "An accountant called Ledger Lane",
    2026,
  );
  assert.ok(html.includes("<p>&copy; 2026 Ledger Lane Accounting. All rights reserved.</p>"));
  assert.ok(html.includes("<p>© 2026 Acme</p>"));
  assert.deepEqual(report, { addresses: 0, times: 0, years: 1, contact: 0, claims: 0 });
});

test("only visible text is checked: styles, scripts, comments and attributes are untouched", () => {
  const head = "<style>.a{font:12px/1.5 x}/* 12:00 EX1 1AA */</style>";
  const body =
    '<!-- 9am 124 Artisan Way --><a href="#x" data-t="10:30" title="EX1 1AA">Book</a><p>1:1 coaching, 16:9 video, $12.00, 24/7 support, 4.9 rating</p>';
  const input = page(body, head);
  const { html, report } = scrubInventedFacts(input, "", 2026);
  assert.equal(html, input);
  assert.deepEqual(report, { addresses: 0, times: 0, years: 0, contact: 0, claims: 0 });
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

test("the brief asks for labelled placeholders for contact, days and delivery", () => {
  assert.match(DESIGN_BRIEF, /Phone: add yours or Email: add yours/);
  assert.match(DESIGN_BRIEF, /Delivery: add your details/);
  assert.doesNotMatch(DESIGN_BRIEF, /555 phone numbers/);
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

test("an explicit UK number never authorizes a US destination with its ten-digit suffix", () => {
  for (const source of ["Call +44 20 7946 0958", "Call 0044 20 7946 0958", "Call +442079460958"]) {
    const { html, report } = scrubInventedFacts(
      page(
        '<p>+1 207 946 0958</p><a href="tel:+12079460958">US</a><a href="tel:0012079460958">US 00</a><a href="tel:+442079460958">UK</a>',
      ),
      source,
      2026,
    );
    assert.ok(html.includes("<p>" + PHONE_PLACEHOLDER + "</p>"), html);
    assert.ok(html.includes('<a href="#">US</a>'), html);
    assert.ok(html.includes('<a href="#">US 00</a>'), html);
    assert.ok(html.includes('<a href="tel:+442079460958">UK</a>'), html);
    assert.equal(report.contact, 3);
  }
});
test("a standalone North American local number supports +1 and 001 without authorizing other country codes", () => {
  for (const source of ["Phone 415-555-0132", "Phone:(415) 555-0132", "Phone 4155550132"]) {
    const { html, report } = scrubInventedFacts(
      page(
        '<p>+1 415 555 0132</p><a href="tel:0014155550132">US</a><a href="tel:+444155550132">UK</a>',
      ),
      source,
      2026,
    );
    assert.ok(html.includes("<p>+1 415 555 0132</p>"), html);
    assert.ok(html.includes('<a href="tel:0014155550132">US</a>'), html);
    assert.ok(html.includes('<a href="#">UK</a>'), html);
    assert.equal(report.contact, 1);
  }
});
test("explicit matching never joins separate numeric facts or selects a substring of a longer phone", () => {
  for (const source of [
    "Order 207; account 946; reference 0958",
    "Phone 992079460958",
    "Phone +992079460958",
    "Phone 207\n9460958",
  ]) {
    const { html, report } = scrubInventedFacts(
      page('<a href="tel:+12079460958">US</a>'),
      source,
      2026,
    );
    assert.ok(html.includes('href="#"'), html);
    assert.equal(report.contact, 1);
  }
});
test("a full explicit source number can be represented using either international prefix", () => {
  for (const source of ["Phone +44 20 7946 0958", "Phone 00442079460958", "Phone 442079460958"]) {
    const { html, report } = scrubInventedFacts(
      page('<p>0044 20 7946 0958</p><a href="tel:+442079460958">Call</a>'),
      source,
      2026,
    );
    assert.ok(html.includes("<p>0044 20 7946 0958</p>"), html);
    assert.ok(html.includes('href="tel:+442079460958"'), html);
    assert.equal(report.contact, 0);
  }
});
test("explicit prefix after a label colon is not lost and the invalid destination is scrubbed", () => {
  const { html, report } = scrubInventedFacts(
    page('<p>Phone:+1 207 946 0958</p><a href="tel:+12079460958">Call</a>'),
    "Call +44 20 7946 0958",
    2026,
  );
  assert.ok(html.includes("<p>Phone:(add phone)</p>"), html);
  assert.ok(html.includes('<a href="#">Call</a>'), html);
  assert.equal(report.contact, 2);
});
test("encoded tel source survives refinement but does not authorize a country-code swap", () => {
  const source = '<a href="tel:%2B442079460958">Call</a>';
  const { html, report } = scrubInventedFacts(
    page('<a href="tel:+442079460958">UK</a><a href="tel:+12079460958">US</a>'),
    source,
    2026,
  );
  assert.ok(html.includes('href="tel:+442079460958"'), html);
  assert.ok(html.includes('<a href="#">US</a>'), html);
  assert.equal(report.contact, 1);
});
test("optional international trunk notation conservatively falls back when destination is not exact", () => {
  const { html, report } = scrubInventedFacts(
    page('<p>+44 20 7946 0958</p><a href="tel:+442079460958">Call</a>'),
    "Phone +44 (0)20 7946 0958",
    2026,
  );
  assert.ok(html.includes("<p>" + PHONE_PLACEHOLDER + "</p>"), html);
  assert.ok(html.includes('<a href="#">Call</a>'), html);
  assert.equal(report.contact, 2);
});

test("pasted Unicode horizontal spaces and nonbreaking hyphens preserve a matching international destination only", () => {
  for (const source of [
    "Phone +44\u00a020\u202f7946\u00a00958",
    "Phone +44\u201120\u20117946\u20110958",
    "Phone +44\u200920\u20107946\u202f0958",
  ]) {
    const { html, report } = scrubInventedFacts(
      page(
        '<p>+44\u201120\u20117946\u20110958</p><a href="tel:+442079460958">UK</a><a href="tel:+12079460958">US</a>',
      ),
      source,
      2026,
    );
    assert.ok(html.includes("<p>+44\u201120\u20117946\u20110958</p>"), html);
    assert.ok(html.includes('href="tel:+442079460958"'), html);
    assert.ok(html.includes('<a href="#">US</a>'), html);
    assert.equal(report.contact, 1);
  }
});
test("a separate parenthesized availability range does not become part of the supplied phone", () => {
  for (const source of [
    "Phone +44 20 7946 0958 (9–5)",
    "Phone +44 20 7946 0958 (9am-5pm)",
    "Phone +44 20 7946 0958 (9:00 - 17:00)",
  ]) {
    const { html, report } = scrubInventedFacts(
      page('<a href="tel:+442079460958">UK</a><a href="tel:+12079460958">US</a>'),
      source,
      2026,
    );
    assert.ok(html.includes('href="tel:+442079460958"'), html);
    assert.ok(html.includes('<a href="#">US</a>'), html);
    assert.equal(report.contact, 1);
  }
});
test("explicit extension survives only when paired with the exact source number", () => {
  for (const source of [
    "Phone +44 20 7946 0958 ext. 42",
    "Phone +442079460958;ext=42",
    '<a href="tel:%2B442079460958%3Bext%3D42">UK</a>',
  ]) {
    const { html, report } = scrubInventedFacts(
      page(
        '<a href="tel:+442079460958;ext=42">Correct</a><a href="tel:+442079460958;ext=43">Wrong extension</a><a href="tel:+12079460958;ext=42">Wrong country</a>',
      ),
      source,
      2026,
    );
    assert.ok(html.includes('href="tel:+442079460958;ext=42"'), html);
    assert.ok(html.includes('<a href="#">Wrong extension</a>'), html);
    assert.ok(html.includes('<a href="#">Wrong country</a>'), html);
    assert.equal(report.contact, 2);
  }
});
test("unrelated extension digits and horizontal spacing cannot join separate source lines", () => {
  const source = "Phone +44 20 7946 0958; other reference 42\nPhone 415\u00a0555\n0132";
  const { html, report } = scrubInventedFacts(
    page('<a href="tel:+442079460958;ext=42">Extension</a><a href="tel:+14155550132">US</a>'),
    source,
    2026,
  );
  assert.equal(report.contact, 2, html);
});
