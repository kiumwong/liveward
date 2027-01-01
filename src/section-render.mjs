// Trusted renderer for structured section revisions (#69, V0.6).
// Input: a revision accepted by validateManifest (src/section.mjs) and,
// optionally, the CSS produced by compileTheme (src/theme.mjs, PR #99).
// Output: one complete, script-free HTML document that satisfies CONTENT_CSP
// (inline styles only, no network, no scripts, no forms).
//
// Safety model:
// - Every text field is HTML-escaped here, even though the contract already
//   forbids "<" and ">" (defence in depth, docs/V0.6-section-contract.md).
// - Markup and CSS come only from fixed templates in this file; revision data
//   never reaches a selector, a property name, a URL or an attribute other
//   than the escaped section id.
// - Theme CSS is accepted only if it exactly matches compileTheme's fixed
//   format (one selector, six known custom properties, hex values).
// - A stored theme (#68) is seven checked hex values, written to fixed names.
// - Section ids are validated identifiers; they are used as element ids and
//   in-page "#id" links only.
import { CONTENT_CSP } from "../public/content-csp.js";
import { PHOTO_FIGURE_STYLE, photoAttr, validateManifest } from "./section.mjs";
import { emitPhoneFrameCss } from "../public/lw-photo-slots.mjs";
import { adaptPixabayCatalog } from "./pixabay-catalog-adapter.mjs";
import { PIXABAY_PHOTO_CATALOG } from "../public/pixabay-photos.js";
import { curatedCreditsFooter } from "../public/curated-credits.js";
import { THEME_TOKENS, exactTheme } from "../public/section-theme.mjs";

// Section photos (#69): the stored photo names a catalog asset; its alt text
// and credit come from the catalog, never from revision data. The image bytes
// are the stored data: URI (CONTENT_CSP allows img-src data: only).
export const PHOTO_ASSETS = Object.freeze(adaptPixabayCatalog(PIXABAY_PHOTO_CATALOG).assets);
const PHOTOS = new Map(PHOTO_ASSETS.map((a) => [a.id, a]));
export const photoAsset = (id) => PHOTOS.get(id) ?? null;

export const RENDERER_VERSION = 1;
// The same page cap as a saved whole page (src/workspace/document.mjs).
const MAX_PAGE_CHARS = 160000;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const THEME_CSS =
  /^\[data-liveward-theme="1"\] \{\n {2}--lw-primary: #[0-9a-f]{6};\n {2}--lw-background: #[0-9a-f]{6};\n {2}--lw-text: #[0-9a-f]{6};\n {2}--lw-accent: #[0-9a-f]{6};\n {2}--lw-on-primary: #(?:000000|ffffff);\n {2}--lw-on-accent: #(?:000000|ffffff);\n\}\n$/;

// Same WCAG math as compileTheme (#99). The renderer re-checks contrast
// itself so a caller cannot bypass the LW68-THEME-03 hard-fail by passing
// well-formed CSS that was never compiled.
function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
export function contrastRatio(a, b) {
  const levels = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (levels[0] + 0.05) / (levels[1] + 0.05);
}
// The alternating section tint is computed here (6% primary over the
// background, per sRGB channel) and emitted as --lw-alt, so the colour that
// is contrast-checked is exactly the colour that is rendered.
function mix(a, b, weight) {
  return (
    "#" +
    [1, 3, 5]
      .map((i) => {
        const value = Math.round(
          parseInt(a.slice(i, i + 2), 16) * weight + parseInt(b.slice(i, i + 2), 16) * (1 - weight),
        );
        return value.toString(16).padStart(2, "0");
      })
      .join("")
  );
}
const PAIRS = [
  ["text", "background", 4.5],
  ["on-primary", "primary", 4.5],
  ["on-accent", "accent", 4.5],
  ["primary", "background", 4.5],
  ["accent", "background", 3],
  ["text", "alt", 4.5],
  ["primary", "alt", 4.5],
  ["accent", "alt", 3],
];
function themeColors(css) {
  if (typeof css !== "string" || !THEME_CSS.test(css)) throw Error("Invalid theme CSS");
  const v = Object.fromEntries(
    [...css.matchAll(/--lw-([a-z-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
  );
  v.alt = mix(v.primary, v.background, 0.06);
  return v;
}
export function themeContrast(css) {
  const v = themeColors(css);
  return PAIRS.map(([fg, bg, minimum]) => {
    const ratio = contrastRatio(v[fg], v[bg]);
    return { pair: fg + "/" + bg, ratio, minimum, passes: ratio >= minimum };
  });
}

// Neutral defaults when no theme has been chosen yet (all pairs pass).
const DEFAULT_THEME = `[data-liveward-theme="1"] {
  --lw-primary: #1f4e79;
  --lw-background: #ffffff;
  --lw-text: #1b1b1b;
  --lw-accent: #a8432c;
  --lw-on-primary: #ffffff;
  --lw-on-accent: #ffffff;
}
`;

// A stored theme (#68): one :root block with the seven V8 tokens, mapped onto
// the page. Header and alternating bands use Surface, the hero is Text on
// Background reversed, footer copy is Muted text and dividers are Lines, so
// each text pair on the page is one the V8 panel's contrast checks cover. Low
// contrast is the panel's warning to give, not a reason to refuse the page.
const THEME_MAP = `[data-liveward-theme="1"] {
  --lw-primary: var(--ink);
  --lw-background: var(--bg);
  --lw-text: var(--ink);
  --lw-accent: var(--accent);
  --lw-on-primary: var(--bg);
  --lw-on-accent: var(--accent-ink);
  --lw-alt: var(--surface);
}
`;
const THEME_RULES = `.lw-header{background:var(--surface);border-color:var(--line)}
.lw-footer{border-color:var(--line)}
.lw-footer p{color:var(--muted)}
`;
const storedThemeCss = (theme) =>
  `:root {\n${THEME_TOKENS.map((token) => `  ${token}: ${theme[token]};\n`).join("")}}\n${THEME_MAP}`;

const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--lw-background);color:var(--lw-text);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
.lw-wrap{max-width:1080px;margin:0 auto;padding:0 20px}
section,header,footer{padding:56px 0}
h1,h2{line-height:1.2;margin:0 0 16px}
h1{font-size:clamp(2rem,6vw,3.25rem)}
h2{font-size:clamp(1.5rem,4vw,2.25rem);color:var(--lw-primary)}
p{margin:0 0 16px;white-space:pre-line;max-width:70ch}
.lw-cta{display:inline-block;padding:12px 22px;border-radius:6px;background:var(--lw-accent);color:var(--lw-on-accent);text-decoration:none;font-weight:600}
.lw-cta:focus-visible{outline:3px solid var(--lw-primary);outline-offset:3px}
.lw-hero .lw-cta:focus-visible{outline-color:var(--lw-on-primary)}
.lw-header{padding:16px 0;border-bottom:1px solid color-mix(in srgb,var(--lw-text) 12%,transparent)}
.lw-header .lw-wrap{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.lw-header .lw-brand{font-weight:700;font-size:1.25rem;margin:0}
.lw-hero{background:var(--lw-primary);color:var(--lw-on-primary);padding:88px 0}
.lw-hero h1,.lw-hero h2{color:inherit}
.lw-alt{background:var(--lw-alt)}
.lw-footer{padding:32px 0;font-size:.9rem;border-top:1px solid color-mix(in srgb,var(--lw-text) 12%,transparent)}
.lw-footer h2{font-size:1rem;color:inherit}
.lw-split{display:grid;gap:28px;align-items:center}
.lw-photo{display:block;width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:8px;background:var(--lw-alt)}
.lw-hero .lw-photo{background:color-mix(in srgb,var(--lw-on-primary) 12%,transparent)}
@media (min-width:800px){.lw-split:has(img){grid-template-columns:1fr 1fr;gap:40px}}
@media (max-width:600px){section,header,footer{padding:40px 0}.lw-hero{padding:56px 0}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

function heading(kind, text, level) {
  if (text === undefined) return "";
  const tag = level === 1 ? "h1" : kind === "header" ? "p" : "h2";
  const cls = kind === "header" ? ' class="lw-brand"' : "";
  return `<${tag}${cls}>${escapeHtml(text)}</${tag}>`;
}
const paragraph = (text) => (text === undefined ? "" : `<p>${escapeHtml(text)}</p>`);
function cta(fields) {
  if (fields.ctaLabel === undefined || fields.ctaTarget === undefined) return "";
  return `<a class="lw-cta" href="#${escapeHtml(fields.ctaTarget)}">${escapeHtml(fields.ctaLabel)}</a>`;
}

// One stored photo, as the exact tag Studio's photo editor reads and writes.
function photo(p) {
  const asset = photoAttr(p, "data-liveward-asset");
  if (asset !== null && !photoAsset(asset)) throw Error("Invalid photo");
  const tag = p.attrs.length
    ? `<img${p.attrs.map(([n, v]) => ` ${n}="${escapeHtml(v)}"`).join("")}>`
    : "";
  return p.figure ? `<figure style="${PHOTO_FIGURE_STYLE}">${tag}</figure>` : tag;
}
const photoList = (list) => (Array.isArray(list) ? list.map(photo).join("") : "");
function renderSection(section, index, h1Index) {
  const { id, kind } = section;
  const f = section.fields ?? {};
  const attrs = `id="${escapeHtml(id)}" data-section-id="${escapeHtml(id)}" data-section-kind="${kind}"`;
  if (kind === "header")
    return `<header ${attrs} class="lw-header"><div class="lw-wrap">${heading(kind, f.title)}${cta(f)}</div></header>`;
  if (kind === "footer")
    return `<footer ${attrs} class="lw-footer"><div class="lw-wrap">${heading(kind, f.title)}${paragraph(f.body)}</div></footer>`;
  const cls = kind === "hero" ? "lw-hero" : index % 2 ? "lw-alt" : "";
  const text = `${heading(kind, f.title, index === h1Index ? 1 : 2)}${paragraph(f.body)}${cta(f)}`;
  const inner = Array.isArray(section.photos)
    ? `<div class="lw-wrap lw-split"><div>${text}</div>${photoList(section.photos)}</div>`
    : `<div class="lw-wrap">${text}</div>`;
  return `<section ${attrs}${cls ? ` class="${cls}"` : ""}>${inner}</section>`;
}

// Returns { html, sections } where sections lists the rendered ids in order.
export function renderRevision(revision, { themeCss, title, lang = "en" } = {}) {
  validateManifest(revision);
  const stored = Object.hasOwn(revision, "theme") ? exactTheme(revision.theme) : null;
  if (stored && themeCss !== undefined) throw Error("Invalid theme CSS");
  if (themeCss !== undefined && (typeof themeCss !== "string" || !THEME_CSS.test(themeCss)))
    throw Error("Invalid theme CSS");
  if (themeContrast(themeCss ?? DEFAULT_THEME).some((check) => !check.passes))
    throw Error("Theme contrast below minimum");
  if (typeof lang !== "string" || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(lang))
    throw Error("Invalid language");
  const pageTitle =
    typeof title === "string" && title.trim()
      ? Array.from(title.trim()).slice(0, 120).join("")
      : (revision.sections.find((s) => s.fields?.title)?.fields.title ?? "Website");
  // Exactly one h1 whenever any content section has a title: the first
  // titled hero, otherwise the first titled content section.
  const content = (s) => s.kind !== "header" && s.kind !== "footer" && s.fields?.title;
  let h1Index = revision.sections.findIndex((s) => s.kind === "hero" && content(s));
  if (h1Index < 0) h1Index = revision.sections.findIndex(content);
  const theme = themeCss ?? DEFAULT_THEME;
  const alt = `[data-liveward-theme="1"] {\n  --lw-alt: ${themeColors(theme).alt};\n}\n`;
  // Without a stored theme these bytes are exactly as before #68.
  const css = stored ? storedThemeCss(stored) + BASE_CSS + THEME_RULES : theme + alt + BASE_CSS;
  const body = revision.sections.map((s, i) => renderSection(s, i, h1Index)).join("\n");
  // The same credits footer as photo pages, for the photos actually shown.
  const sections = revision.sections;
  const shown = [
    ...(sections[0].photosBefore ?? []),
    ...sections.flatMap((s) => s.photos ?? []),
    ...(sections[sections.length - 1].photosAfter ?? []),
  ];
  const lastSection = sections[sections.length - 1];
  const creditIds = Array.isArray(lastSection.credits)
    ? lastSection.credits
    : shown.map((p) => photoAttr(p, "data-liveward-asset")).filter(Boolean);
  if (creditIds.some((id) => !photoAsset(id))) throw Error("Invalid photo");
  const credits = curatedCreditsFooter(creditIds.map(photoAsset));
  const before = photoList(sections[0].photosBefore);
  const after = photoList(sections[sections.length - 1].photosAfter);
  const html =
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="generator" content="liveward-sections/${RENDERER_VERSION}">` +
    `<title>${escapeHtml(pageTitle)}</title>` +
    `<style>${css}</style></head>` +
    `<body data-liveward-theme="1">${before}\n${body}\n${credits}\n${after}</body></html>`;
  // Per-photo phone framing, written exactly as the photo editor writes it.
  const page = emitPhoneFrameCss(html);
  if (page.length > MAX_PAGE_CHARS) throw Error("Page too large");
  return {
    html: page,
    sections: revision.sections.map((s) => s.id),
    manifest: sectionManifest(revision),
  };
}

// Editor-facing manifest (contract v2 pre-wiring gate). Plain data only: no
// field values beyond a short label, so it can be sent to the Studio as is.
const KIND_LABELS = Object.freeze({
  header: "Header",
  hero: "Hero",
  services: "Services",
  menu: "Menu",
  about: "About",
  gallery: "Gallery",
  contact: "Contact",
  footer: "Footer",
});
export function sectionManifest(revision) {
  return revision.sections.map((s) => ({
    id: s.id,
    kind: s.kind,
    label: KIND_LABELS[s.kind],
    // Every supported kind has editable text fields; photos and contact
    // links are not editable from the section panel yet (see docs).
    editable: true,
    empty: !Object.keys(s.fields ?? {}).length,
  }));
}

// Typed diagnostics instead of bare thrown errors, for the editor and for
// the generation fallback decision. Never includes field values.
const DIAGNOSTICS = [
  [/Unsupported section contract/, "unsupported_contract"],
  [/Invalid section manifest/, "invalid_sections"],
  [/Invalid field/, "invalid_field"],
  [/Invalid CTA target/, "invalid_cta_target"],
  [/Invalid text/, "invalid_text"],
  [/Invalid record/, "invalid_record"],
  [/Invalid photo/, "invalid_photo"],
  [/Page too large/, "page_too_large"],
  [/Invalid theme/, "invalid_theme"],
  [/Theme contrast below minimum/, "theme_contrast"],
  [/Invalid language/, "invalid_language"],
];
export function tryRenderRevision(revision, options) {
  try {
    return { ok: true, ...renderRevision(revision, options) };
  } catch (error) {
    const message = String(error?.message ?? "");
    const code = DIAGNOSTICS.find(([pattern]) => pattern.test(message))?.[1] ?? "render_failed";
    // An unknown kind is reported separately so the caller can keep the
    // HTML path and show "section editing isn't available for this site"
    // rather than dropping the section (contract v2 C2).
    const unknown = Array.isArray(revision?.sections)
      ? revision.sections
          .filter((s) => s && typeof s === "object" && !Object.hasOwn(KIND_LABELS, s.kind))
          .map((s) => (typeof s.id === "string" ? s.id.slice(0, 64) : null))
      : [];
    return { ok: false, code: unknown.length ? "unknown_kind" : code, unknownSections: unknown };
  }
}
