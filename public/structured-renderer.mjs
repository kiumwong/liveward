// Kevin (Muse) — constrained structured renderer (draft, not wired).
// AI supplies structured content/choices; this deterministic renderer owns
// layout, typography, spacing, accessibility and factual honesty.
// Facts render only when known. Unknowns become owner prompts in draft
// mode and are stripped in publish mode. Output needs zero JavaScript.

export const STRUCTURED_TEMPLATES = Object.freeze({
  editorial: Object.freeze({
    bg: "#fffaf3",
    ink: "#2b2118",
    accent: "#7a431d",
    font: "Georgia,serif",
    radius: "18px",
  }),
  modern: Object.freeze({
    bg: "#ffffff",
    ink: "#17202a",
    accent: "#005fcc",
    font: "Arial,sans-serif",
    radius: "12px",
  }),
  "bold-trades": Object.freeze({
    bg: "#10151c",
    ink: "#f4f7fb",
    accent: "#ffb020",
    font: "Arial,sans-serif",
    radius: "10px",
  }),
  serene: Object.freeze({
    bg: "#f4f7f2",
    ink: "#243528",
    accent: "#356b4f",
    font: "Georgia,serif",
    radius: "20px",
  }),
  minimal: Object.freeze({
    bg: "#fafafa",
    ink: "#1a1a1a",
    accent: "#444444",
    font: "Helvetica,Arial,sans-serif",
    radius: "4px",
  }),
  nocturne: Object.freeze({
    bg: "#14101d",
    ink: "#f5efff",
    accent: "#c9a7ff",
    font: "Georgia,serif",
    radius: "16px",
  }),
});

const FACT_FIELDS = ["phone", "email", "hours", "address", "priceNote"];

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function cleanString(value, field, { required = false, max = 300 } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new TypeError(`${field} is required`);
    return "";
  }
  if (typeof value !== "string")
    throw new TypeError(`${field} must be a string`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new TypeError(`${field} is required`);
  if (trimmed.length > max) throw new TypeError(`${field} is too long`);
  return trimmed;
}

function cleanList(value, field, maxItems = 12) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value
    .slice(0, maxItems)
    .map((item, index) => cleanString(item, `${field}[${index}]`, { max: 160 }))
    .filter(Boolean);
}

export function validateStructuredContent(content) {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    throw new TypeError("content must be an object");
  }
  const facts = {};
  const rawFacts = content.knownFacts ?? {};
  if (typeof rawFacts !== "object" || Array.isArray(rawFacts)) {
    throw new TypeError("knownFacts must be an object");
  }
  for (const field of FACT_FIELDS) {
    const value = cleanString(rawFacts[field], `knownFacts.${field}`, {
      max: 200,
    });
    if (value) facts[field] = value;
  }
  return Object.freeze({
    businessName: cleanString(content.businessName, "businessName", {
      required: true,
      max: 120,
    }),
    headline: cleanString(content.headline, "headline", {
      required: true,
      max: 180,
    }),
    subheadline: cleanString(content.subheadline, "subheadline", { max: 300 }),
    services: cleanList(content.services, "services"),
    about: cleanString(content.about, "about", { max: 1200 }),
    knownFacts: Object.freeze(facts),
    unknowns: cleanList(content.unknowns, "unknowns", 12),
  });
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function telHref(phone) {
  const digits = phone.replace(/[^0-9+]/g, "");
  return /^\+?[0-9]{7,15}$/.test(digits) ? digits : "";
}

function contactHtml(facts, publish) {
  const rows = [];
  if (facts.phone) {
    const href = telHref(facts.phone);
    rows.push(
      href
        ? `<p><a href="tel:${esc(href)}">Call ${esc(facts.phone)}</a></p>`
        : `<p>${esc(facts.phone)}</p>`,
    );
  }
  if (facts.email) {
    rows.push(
      EMAIL_RE.test(facts.email)
        ? `<p><a href="mailto:${esc(facts.email)}">${esc(facts.email)}</a></p>`
        : `<p>${esc(facts.email)}</p>`,
    );
  }
  if (facts.hours) rows.push(`<p>Hours: ${esc(facts.hours)}</p>`);
  if (facts.address) rows.push(`<p>${esc(facts.address)}</p>`);
  if (facts.priceNote) rows.push(`<p>${esc(facts.priceNote)}</p>`);
  if (!rows.length && !publish) {
    rows.push("<p>Owner: add contact details before publishing.</p>");
  }
  return rows.join("");
}

export function renderStructuredSite(content, options = {}) {
  const site = validateStructuredContent(content);
  const templateId = options.template ?? "editorial";
  const template = STRUCTURED_TEMPLATES[templateId];
  if (!template) throw new TypeError(`unknown template: ${templateId}`);
  const mode = options.mode ?? "draft";
  if (mode !== "draft" && mode !== "publish") {
    throw new TypeError(`unknown mode: ${mode}`);
  }
  const publish = mode === "publish";
  const services = site.services
    .map((service) => `<li>${esc(service)}</li>`)
    .join("");
  const prompts =
    !publish && site.unknowns.length
      ? `<aside aria-label="Owner prompts"><h2>Before publishing</h2><ul>${site.unknowns
          .map((unknown) => `<li>Add ${esc(unknown)}?</li>`)
          .join("")}</ul></aside>`
      : "";
  const subheadline = site.subheadline ? `<p>${esc(site.subheadline)}</p>` : "";
  const about = site.about
    ? `<section aria-labelledby="about"><h2 id="about">About</h2><p>${esc(site.about)}</p></section>`
    : "";
  const servicesSection = services
    ? `<section aria-labelledby="services"><h2 id="services">Services</h2><ul class="services">${services}</ul></section>`
    : "";
  const description = (site.subheadline || site.about || site.headline).slice(
    0,
    160,
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="${esc(description)}"><title>${esc(site.businessName)} — ${esc(site.headline)}</title><style>:root{--bg:${template.bg};--ink:${template.ink};--accent:${template.accent};--radius:${template.radius}}*{box-sizing:border-box}body{margin:0;font-family:${template.font};background:var(--bg);color:var(--ink)}header,main,footer{max-width:72rem;margin:auto;padding:1.25rem}h1{font-size:clamp(2rem,6vw,4.5rem);line-height:1.02}.hero{padding:4rem 0}.card{border:2px solid var(--accent);border-radius:var(--radius);padding:1.25rem}ul.services{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:1rem;list-style:none;padding:0}a{color:var(--accent);font-weight:700}a:focus-visible{outline:3px solid var(--accent);outline-offset:3px}@media(max-width:480px){header,main,footer{padding:1rem}.hero{padding:2rem 0}}</style></head><body><a href="#main">Skip to content</a><header><strong>${esc(site.businessName)}</strong></header><main id="main"><section class="hero"><h1>${esc(site.headline)}</h1>${subheadline}</section>${servicesSection}${about}<section class="card" aria-labelledby="contact"><h2 id="contact">Contact</h2>${contactHtml(site.knownFacts, publish)}</section>${prompts}</main><footer><p>${esc(site.businessName)}</p></footer></body></html>`;
}

// Publish gate: never block on unknowns the owner has not supplied, but
// surface them explicitly so publish is an informed owner decision.
const MONEY_RE =
  /(?:[$£€]\s?\d[\d,]*(?:\.\d{2})?|\d[\d,]*(?:\.\d{2})?\s?(?:dollars|usd|eur|gbp))/gi;
const PHONE_RE = /(?:\+?\d[\d\s().-]{6,}\d)/g;
const HOURS_RE =
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\s?(?:-|–|to)\s?\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi;

function factualWarnings(site) {
  const copy = [
    site.headline,
    site.subheadline,
    site.about,
    ...site.services,
  ].join(" ");
  const known = Object.values(site.knownFacts).join(" ").toLowerCase();
  const warnings = [];
  const scan = (regex, label) => {
    for (const match of copy.matchAll(regex)) {
      const value = match[0].trim();
      if (!known.includes(value.toLowerCase())) {
        warnings.push(
          `Unverified ${label} in copy: "${value}" — confirm it or add it to known facts.`,
        );
      }
    }
  };
  scan(MONEY_RE, "price");
  scan(HOURS_RE, "opening hours");
  // Phone-like runs only count when they carry enough digits to dial.
  for (const match of copy.matchAll(PHONE_RE)) {
    const value = match[0].trim();
    if (
      value.replace(/\D/g, "").length >= 7 &&
      !known.includes(value.toLowerCase())
    ) {
      warnings.push(
        `Unverified phone in copy: "${value}" — confirm it or add it to known facts.`,
      );
    }
  }
  return [...new Set(warnings)];
}

export function publishPreflight(content) {
  const site = validateStructuredContent(content);
  const warnings = [
    ...site.unknowns.map((unknown) => `Unknown: ${unknown}`),
    ...factualWarnings(site),
  ];
  if (!site.knownFacts.phone && !site.knownFacts.email) {
    warnings.push("No phone or email: visitors cannot contact the business.");
  }
  if (!site.services.length) warnings.push("No services listed.");
  return Object.freeze({
    ready: true,
    warnings: Object.freeze(warnings),
    unknowns: site.unknowns,
  });
}
