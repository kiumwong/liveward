// Content-only generation for site templates: the model writes copy as JSON
// and picks a template; render.mjs owns all design. This module builds the
// prompt and turns raw model output into a normalized, bounded content
// object. Normalization is lenient (small models make small slips) but the
// result only ever holds known keys, plain strings and bounded arrays.
import { TEMPLATES } from "./templates.mjs";

export const TEMPLATE_IDS = Object.freeze(Object.keys(TEMPLATES));

const KINDS = ["features", "menu", "pricing", "about", "schedule", "steps", "faq", "gallery"];

export function contentSystemPrompt() {
  const list = TEMPLATE_IDS.map((id) => `"${id}" (${TEMPLATES[id].fits})`).join(", ");
  return `You write the content for a small-business website. Output ONLY one JSON object: no prose, no code fences, no HTML.
Pick "template", the one that best fits the business: ${list}.
Schema (? marks optional fields):
{"template":"...","brand":{"name","tagline"},
 "hero":{"eyebrow","title","subtitle","primaryCta","secondaryCta","image"?:{"subject","alt"},"badge"?:{"title","body"},"proof":[3 x {"value","label"}]},
 "sections":[3-5 of:
   {"kind":"features","nav","eyebrow","title","intro","items":[3-4 x {"title","body"}]}
   {"kind":"menu","nav","eyebrow","title","intro","groups":[1-2 x {"title","items":[3-6 x {"name","price","desc"}]}]}
   {"kind":"pricing","nav","eyebrow","title","intro","tiers":[2-3 x {"name","price","body","featured"?:true,"includes":[2-4 short strings]}]}
   {"kind":"about","nav","eyebrow","title","paragraphs":[2 strings],"stats"?:[4 x {"value","label"}]}
   {"kind":"schedule","nav","eyebrow","title","intro","rows":[3-7 x {"label","value"}]}
   {"kind":"steps","nav","eyebrow","title","items":[3 x {"title","body"}]}
   {"kind":"faq","nav","eyebrow","title","items":[3-4 x {"q","a"}]}
   {"kind":"gallery","nav","eyebrow","title","intro","items":[3 x {"subject","alt","title","body"}]}],
 "cta":{"eyebrow","title","body","button"},
 "contact":{"address","hours","phone","email"}}
Writing rules:
- Write like a skilled local copywriter: concrete details, short sentences, a warm and specific voice. No clichés such as "elevate", "unlock", "seamless", "nestled", "world-class".
- hero.title: at most 9 words. Wrap one short phrase of hero.title, each section title and cta.title in *asterisks* to accent it.
- eyebrow: 2-5 words. nav: 1-2 words. proof values: 1-2 words.
- Pick sections that suit the business: menu for food and drink, pricing for services with prices, schedule for hours, classes or events, gallery for visual work.
- Never invent testimonials, reviews, awards, years in business or statistics the user did not give. Prefer descriptive proof ("Same-day", "Locally roasted").
- Use the user's details exactly. When contact details are missing, use 555 phone numbers and .example email addresses.
- Add hero.image and gallery items with a short, literal "subject" (for example "coffee croissant", "bouquet", "cake").`;
}

export function contentMessages(prompt) {
  return [
    { role: "system", content: contentSystemPrompt() },
    { role: "user", content: prompt },
  ];
}

export class ContentError extends Error {}

// Plain text only: strip control characters and markdown-ish markup except
// the single *accent* marker the renderer understands. HTML is escaped by
// the renderer, never trusted here.
function str(v, max, fallback = "") {
  if (typeof v !== "string" && typeof v !== "number") return fallback;
  const s = String(v)
    .replace(/[^\t\n\P{Cc}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return s ? s.slice(0, max) : fallback;
}
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const pair = (v, a, b, ma = 60, mb = 160) => {
  const o = obj(v);
  return { [a]: str(o[a], ma), [b]: str(o[b], mb) };
};

function section(raw) {
  const s = obj(raw);
  if (!KINDS.includes(s.kind)) return null;
  const base = {
    kind: s.kind,
    nav: str(s.nav, 24),
    eyebrow: str(s.eyebrow, 60),
    title: str(s.title, 120),
    intro: str(s.intro, 240),
  };
  if (!base.title) return null;
  const items = (n, a, b, ma, mb) =>
    arr(s.items, n)
      .map((x) => pair(x, a, b, ma, mb))
      .filter((x) => x[a]);
  switch (s.kind) {
    case "features":
    case "steps":
      base.items = items(6, "title", "body", 80, 300);
      break;
    case "faq":
      base.items = items(6, "q", "a", 160, 500);
      break;
    case "menu":
      base.groups = arr(s.groups, 2)
        .map((g) => ({
          title: str(obj(g).title, 60),
          items: arr(obj(g).items, 8)
            .map((i) => ({
              name: str(obj(i).name, 80),
              price: str(obj(i).price, 24),
              desc: str(obj(i).desc, 160),
            }))
            .filter((i) => i.name),
        }))
        .filter((g) => g.items.length);
      if (!base.groups.length) return null;
      return base;
    case "pricing":
      base.tiers = arr(s.tiers, 3)
        .map((t) => ({
          name: str(obj(t).name, 60),
          price: str(obj(t).price, 24),
          body: str(obj(t).body, 200),
          featured: obj(t).featured === true,
          includes: arr(obj(t).includes, 5)
            .map((x) => str(x, 80))
            .filter(Boolean),
        }))
        .filter((t) => t.name);
      if (!base.tiers.length) return null;
      return base;
    case "about":
      base.paragraphs = arr(s.paragraphs, 3)
        .map((p) => str(p, 600))
        .filter(Boolean);
      base.stats = arr(s.stats, 4)
        .map((x) => pair(x, "value", "label", 16, 60))
        .filter((x) => x.value);
      if (base.stats.length !== 4) base.stats = [];
      if (!base.paragraphs.length) return null;
      return base;
    case "schedule":
      base.rows = arr(s.rows, 10)
        .map((x) => pair(x, "label", "value", 60, 120))
        .filter((x) => x.label);
      if (!base.rows.length) return null;
      return base;
    case "gallery":
      base.items = arr(s.items, 3)
        .map((x) => ({
          subject: str(obj(x).subject, 60),
          alt: str(obj(x).alt, 120),
          title: str(obj(x).title, 80),
          body: str(obj(x).body, 160),
        }))
        .filter((x) => x.title);
      if (base.items.length < 2) return null;
      return base;
  }
  return base.items.length ? base : null;
}

export function parseContent(raw) {
  if (typeof raw !== "string") throw new ContentError("No content returned.");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ContentError("The model did not return site content.");
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new ContentError("The model returned malformed site content.");
  }
  return normalizeContent(data);
}

export function normalizeContent(data) {
  const d = obj(data);
  const brand = obj(d.brand);
  const hero = obj(d.hero);
  const cta = obj(d.cta);
  const contact = obj(d.contact);
  const image = obj(hero.image);
  const badge = obj(hero.badge);
  const c = {
    template: TEMPLATE_IDS.includes(d.template) ? d.template : "hearth",
    brand: { name: str(brand.name, 60), tagline: str(brand.tagline, 120) },
    hero: {
      eyebrow: str(hero.eyebrow, 80),
      title: str(hero.title, 140),
      subtitle: str(hero.subtitle, 320),
      primaryCta: str(hero.primaryCta, 40, "Get in touch"),
      secondaryCta: str(hero.secondaryCta, 40),
      proof: arr(hero.proof, 3)
        .map((x) => pair(x, "value", "label", 20, 60))
        .filter((x) => x.value),
    },
    sections: arr(d.sections, 6).map(section).filter(Boolean),
    cta: {
      eyebrow: str(cta.eyebrow, 60),
      title: str(cta.title, 140),
      body: str(cta.body, 300),
      button: str(cta.button, 40),
    },
    contact: {
      address: str(contact.address, 160),
      hours: str(contact.hours, 120),
      phone: str(contact.phone, 40),
      email: str(contact.email, 120),
    },
  };
  if (str(image.subject, 60))
    c.hero.image = { subject: str(image.subject, 60), alt: str(image.alt, 120) };
  if (str(badge.title, 60))
    c.hero.badge = { title: str(badge.title, 60), body: str(badge.body, 140) };
  if (!c.brand.name || !c.hero.title || !c.sections.length)
    throw new ContentError("The model returned incomplete site content.");
  if (!c.cta.title)
    c.cta = { eyebrow: "", title: c.hero.title, body: c.hero.subtitle, button: c.hero.primaryCta };
  if (!c.cta.button) c.cta.button = c.hero.primaryCta;
  return c;
}
