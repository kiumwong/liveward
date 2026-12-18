// Rule-based feature detection for Inspire. Splits a bounded HTML snapshot
// into top-level sections and classifies each into a fixed catalog of
// patterns. Output is enums and small counts only: never source text,
// markup, class names, URLs or hosts. No DOM execution or fetching.

export const PATTERNS = Object.freeze({
  hero: { kind: "hero", variants: ["media", "text"] },
  menu: { kind: "menu", variants: ["list", "table", "cards"] },
  services: { kind: "services", variants: ["cards", "list"] },
  gallery: { kind: "gallery", variants: ["grid", "masonry", "carousel"] },
  reviews: { kind: "reviews", variants: ["quotes", "carousel"] },
  faq: { kind: "faq", variants: ["accordion", "list"] },
  booking: { kind: "booking", variants: ["embed", "link"] },
  "hours-map": { kind: "contact", variants: ["map", "hours"] },
  "contact-form": { kind: "contact", variants: ["form"] },
  newsletter: { kind: "contact", variants: ["signup"] },
});
// Booking providers recognised by the host of an iframe, script or link.
// Only used to recognise a booking feature: neither the provider nor the
// URL leaves this module.
export const BOOKING_PROVIDERS = Object.freeze({
  calendly: ["calendly.com"],
  square: ["squareup.com", "square.site"],
  opentable: ["opentable.com"],
  resy: ["resy.com"],
  fresha: ["fresha.com"],
  acuity: ["acuityscheduling.com", "as.me"],
  simplybook: ["simplybook.me", "simplybook.it"],
  booksy: ["booksy.com"],
  setmore: ["setmore.com"],
  vagaro: ["vagaro.com"],
  mindbody: ["mindbodyonline.com"],
  sevenrooms: ["sevenrooms.com"],
  tock: ["exploretock.com"],
});
const MAX_FEATURES = 12;
const MAX_INPUT = 524288;
const SECTION_START = /<(header|section|article|footer|main|aside)(?=[\s/>])/gi;
const CURRENCY =
  /(?:[$£€¥]\s?\d{1,4}(?:[.,]\d{2})?|\d{1,4}(?:[.,]\d{2})?\s?(?:€|£|kr|zł|USD|EUR|GBP))(?![\d])/g;
const DAYS =
  /\b(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi;
const tally = (text, re) => (text.match(re) || []).length;
const tag = (text, name) => tally(text, new RegExp("<" + name + "(?=[\\s/>])", "gi"));
const classHint = (text, words) =>
  new RegExp("\\bclass\\s*=\\s*[\"'][^\"']*(?:" + words + ")", "i").test(text);
function hosts(text) {
  const out = [];
  for (const m of text.matchAll(/\b(?:src|href|action)\s*=\s*["']?(https?:)?\/\/([a-z0-9.-]+)/gi))
    out.push(m[2].toLowerCase());
  return out;
}
function providerOf(host) {
  for (const [provider, domains] of Object.entries(BOOKING_PROVIDERS))
    if (domains.some((d) => host === d || host.endsWith("." + d))) return provider;
  return null;
}
// Embedded only when the provider itself is the iframe or widget script,
// not when an unrelated iframe (a map, a video) sits beside a link.
function bookingEmbedded(text) {
  for (const m of text.matchAll(
    /<(?:iframe|script)\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\/([a-z0-9.-]+)/gi,
  ))
    if (providerOf(m[1].toLowerCase())) return true;
  return false;
}
function bookingProvider(text) {
  for (const host of hosts(text))
    for (const [provider, domains] of Object.entries(BOOKING_PROVIDERS))
      if (domains.some((d) => host === d || host.endsWith("." + d))) return provider;
  return null;
}
function segments(markup) {
  const starts = [...markup.matchAll(SECTION_START)].map((m) => m.index);
  if (!starts.length) return [markup];
  const out = [];
  for (let i = 0; i < starts.length; i++) out.push(markup.slice(starts[i], starts[i + 1]));
  // Nested containers (main > section) produce a tiny wrapper prefix; drop
  // segments without visible structure.
  return out.filter((s) => /<(?:h[1-6]|img|p|li|form|iframe|table|details|blockquote)\b/i.test(s));
}
function classify(raw, index) {
  // Hosts are read from the raw segment (iframes and widget scripts live
  // there); everything else from markup with scripts and styles removed.
  const s = raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const text = s.replace(/<[^>]+>/g, " ");
  const images = tag(s, "img") + tally(s, /background-image\s*:\s*url\(/gi);
  const prices = tally(text, CURRENCY);
  const items = tag(s, "li") + tag(s, "tr") + tag(s, "h3") + tag(s, "article");
  const counts = { images, prices, items };
  const booking = bookingProvider(raw);
  const forms = tag(s, "form");
  const emailInputs = tally(s, /<input\b[^>]*type\s*=\s*["']?email/gi);
  const fields = tag(s, "input") + tag(s, "textarea") + tag(s, "select");
  if (booking)
    return {
      pattern: "booking",
      variant: bookingEmbedded(raw) ? "embed" : "link",
      counts,
    };
  if (tag(s, "details") >= 3 || classHint(s, "faq|accordion"))
    return { pattern: "faq", variant: tag(s, "details") >= 3 ? "accordion" : "list", counts };
  if (tag(s, "blockquote") >= 2 || tally(text, /★/g) >= 5 || classHint(s, "testimonial|review"))
    return {
      pattern: "reviews",
      variant: classHint(s, "carousel|slider|swiper|splide|glide") ? "carousel" : "quotes",
      counts,
    };
  if (prices >= 4)
    return {
      pattern: "menu",
      variant: tag(s, "table") ? "table" : images >= 3 ? "cards" : "list",
      counts,
    };
  // A message box or three or more fields is a contact form. A signup needs
  // an email field, no message box, at most two fields and either a single
  // field or signup wording.
  if (forms && (tag(s, "textarea") || fields >= 3))
    return { pattern: "contact-form", variant: "form", counts };
  if (
    forms &&
    emailInputs &&
    fields <= 2 &&
    (fields === 1 || /\b(?:subscribe|newsletter|sign[\s-]?up|mailing list)\b/i.test(text))
  )
    return { pattern: "newsletter", variant: "signup", counts };
  if (/(?:google\.[a-z.]+\/maps|maps\.google|openstreetmap\.org|maps\.apple)/i.test(raw))
    return { pattern: "hours-map", variant: "map", counts };
  if (tally(text, DAYS) >= 5) return { pattern: "hours-map", variant: "hours", counts };
  if (images >= 6)
    return {
      pattern: "gallery",
      variant: classHint(s, "carousel|slider|swiper|splide|glide")
        ? "carousel"
        : classHint(s, "masonry")
          ? "masonry"
          : "grid",
      counts,
    };
  // Weaker signal: the section's own id or class names its purpose. Only
  // the matched catalog entry is kept, never the name itself.
  const opening = (s.match(/^<[^>]*>/)?.[0] ?? "").toLowerCase();
  const named = (words) =>
    new RegExp("\\b(?:id|class)\\s*=\\s*[\"'][^\"']*(?:" + words + ")", "i").test(opening);
  if (named("menu|pricing|prices")) return { pattern: "menu", variant: "list", counts };
  if (named("gallery|portfolio|photos")) return { pattern: "gallery", variant: "grid", counts };
  if (named("testimonial|review")) return { pattern: "reviews", variant: "quotes", counts };
  if (named("faq|questions")) return { pattern: "faq", variant: "list", counts };
  if (named("hours|opening|visit|location"))
    return { pattern: "hours-map", variant: "hours", counts };
  if (/<h1\b/i.test(s) && index <= 2)
    return { pattern: "hero", variant: images ? "media" : "text", counts };
  if (tag(s, "h3") >= 3 || tag(s, "article") >= 3)
    return { pattern: "services", variant: images >= 3 ? "cards" : "list", counts };
  return null;
}
export function detectFeatures(html) {
  if (typeof html !== "string" || !html || html.length > MAX_INPUT) return [];
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  const body = markup.match(/<body\b[\s\S]*/i)?.[0] ?? markup;
  const found = [];
  const seen = new Set();
  for (const [index, segment] of segments(body).entries()) {
    const feature = classify(segment, index);
    if (!feature) continue;
    const key = feature.pattern + ":" + feature.variant;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(feature);
    if (found.length === MAX_FEATURES) break;
  }
  // A booking link outside any recognised section (a "Book now" button in
  // the header, say) still counts as a feature of the site.
  if (!found.some((f) => f.pattern === "booking") && found.length < MAX_FEATURES) {
    if (bookingProvider(body))
      found.push({
        pattern: "booking",
        variant: bookingEmbedded(body) ? "embed" : "link",
        counts: { images: 0, prices: 0, items: 0 },
      });
  }
  // Ids derive from the catalog entry (unique per site after de-duplication),
  // so a saved tick still names the same feature if detection order shifts.
  return found.map((f) => ({
    id: f.pattern + "-" + f.variant,
    kind: PATTERNS[f.pattern].kind,
    ...f,
  }));
}
const smallCount = (v) => (Number.isInteger(v) && v >= 0 && v <= 10000 ? v : 0);
// Validates client-held feature records before they reach generation.
export function safeFeatures(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const ids = new Set();
  for (const f of value.slice(0, MAX_FEATURES)) {
    if (!f || typeof f !== "object" || Array.isArray(f)) continue;
    const spec = PATTERNS[f.pattern];
    if (!Object.hasOwn(PATTERNS, f.pattern) || !spec.variants.includes(f.variant)) continue;
    if (f.id !== f.pattern + "-" + f.variant || ids.has(f.id)) continue;
    ids.add(f.id);
    const c = f.counts && typeof f.counts === "object" ? f.counts : {};
    out.push({
      id: f.id,
      kind: spec.kind,
      pattern: f.pattern,
      variant: f.variant,
      counts: {
        images: smallCount(c.images),
        prices: smallCount(c.prices),
        items: smallCount(c.items),
      },
    });
  }
  return out;
}
