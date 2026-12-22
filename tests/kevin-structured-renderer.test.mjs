import assert from "node:assert/strict";
import test from "node:test";

import {
  STRUCTURED_TEMPLATES,
  renderStructuredSite,
  publishPreflight,
  validateStructuredContent,
} from "../public/structured-renderer.mjs";

const base = {
  businessName: "Bloom & Co",
  headline: "Flowers for every week",
  subheadline: "Local arrangements, made to order.",
  services: ["Bouquets", "Weddings"],
  knownFacts: { phone: "555-0100" },
  unknowns: ["opening hours", "prices"],
};

test("renders every template deterministically with zero JavaScript", () => {
  for (const template of Object.keys(STRUCTURED_TEMPLATES)) {
    const page = renderStructuredSite(base, { template, mode: "publish" });
    assert.equal(
      page,
      renderStructuredSite(base, { template, mode: "publish" }),
    );
    assert.ok(!page.includes("<script"), template);
    assert.equal(page.match(/<h1>/g).length, 1, template);
    assert.ok(page.includes('name="viewport"'), template);
    assert.ok(page.includes("Skip to content"), template);
  }
});

test("known facts render; unknown facts are never invented", () => {
  const page = renderStructuredSite(base, { mode: "publish" });
  assert.ok(page.includes("555-0100"));
  assert.ok(!page.includes("Hours:"));
  assert.ok(!page.includes("$"));
});

test("draft owner prompts are stripped in publish mode", () => {
  const draft = renderStructuredSite(base, { mode: "draft" });
  const publish = renderStructuredSite(base, { mode: "publish" });
  assert.ok(draft.includes("Before publishing"));
  assert.ok(draft.includes("Add opening hours?"));
  assert.ok(!publish.includes("Before publishing"));
  assert.ok(!publish.includes("Owner:"));
});

test("escapes script injection in content", () => {
  const page = renderStructuredSite(
    { ...base, businessName: "<script>alert(1)</script>" },
    { mode: "publish" },
  );
  assert.ok(!page.includes("<script>alert"));
  assert.ok(page.includes("&lt;script&gt;"));
});

test("validates required fields, template and mode", () => {
  assert.throws(
    () => validateStructuredContent({ headline: "x" }),
    /businessName/,
  );
  assert.throws(
    () => renderStructuredSite(base, { template: "nope" }),
    /unknown template/,
  );
  assert.throws(
    () => renderStructuredSite(base, { mode: "live" }),
    /unknown mode/,
  );
  assert.throws(
    () => validateStructuredContent({ ...base, services: "Bouquets" }),
    /services must be an array/,
  );
});

test("template ink and accent meet 4.5 contrast on background", () => {
  const luminance = (hex) => {
    const channels = [1, 3, 5].map((index) => {
      const value = parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.03928
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const contrast = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  for (const [name, template] of Object.entries(STRUCTURED_TEMPLATES)) {
    assert.ok(contrast(template.ink, template.bg) >= 4.5, `${name} ink`);
    assert.ok(contrast(template.accent, template.bg) >= 4.5, `${name} accent`);
  }
});

test("unsafe phone/email values never become hrefs", () => {
  const page = renderStructuredSite(
    {
      ...base,
      knownFacts: { phone: 'x" onclick="alert(1)', email: 'a@b" onclick="x' },
    },
    { mode: "publish" },
  );
  assert.ok(!page.includes('href="tel:x'));
  assert.ok(!page.includes('href="mailto:a@b"'));
  assert.ok(!page.includes('onclick="alert'));
});

test("publish preflight surfaces unknowns without inventing or blocking", () => {
  const result = publishPreflight(base);
  assert.equal(result.ready, true);
  assert.deepEqual(result.unknowns, ["opening hours", "prices"]);
  assert.ok(result.warnings.some((w) => w.includes("opening hours")));
  const bare = publishPreflight({ businessName: "A", headline: "B" });
  assert.ok(bare.warnings.some((w) => w.includes("cannot contact")));
  assert.ok(bare.warnings.some((w) => w.includes("No services")));
});

test("preflight flags invented price, hours and phone in copy", () => {
  const result = publishPreflight({
    ...base,
    about: "Bouquets from $25. Open 9am-5pm. Call 555-0199 today.",
  });
  assert.ok(result.warnings.some((w) => w.includes("Unverified price")));
  assert.ok(
    result.warnings.some((w) => w.includes("Unverified opening hours")),
  );
  assert.ok(result.warnings.some((w) => w.includes("Unverified phone")));
  const known = publishPreflight({
    ...base,
    about: "Bouquets from $25.",
    knownFacts: { phone: "555-0100", priceNote: "Bouquets from $25" },
  });
  assert.ok(!known.warnings.some((w) => w.includes("Unverified price")));
});

test("publish output carries escaped meta description and title", () => {
  const page = renderStructuredSite(
    { ...base, subheadline: 'Fresh "daily" <flowers>' },
    { mode: "publish" },
  );
  assert.ok(page.includes('name="description"'));
  assert.ok(page.includes("&quot;daily&quot; &lt;flowers&gt;"));
  assert.ok(
    page.includes("<title>Bloom &amp; Co — Flowers for every week</title>"),
  );
});
