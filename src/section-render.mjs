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
// - Section ids are validated identifiers; they are used as element ids and
//   in-page "#id" links only.
import { CONTENT_CSP } from "../public/design.js";
import { validateManifest } from "./section.mjs";

export const RENDERER_VERSION = 1;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const THEME_CSS =
  /^\[data-liveward-theme="1"\] \{\n {2}--lw-primary: #[0-9a-f]{6};\n {2}--lw-background: #[0-9a-f]{6};\n {2}--lw-text: #[0-9a-f]{6};\n {2}--lw-accent: #[0-9a-f]{6};\n {2}--lw-on-primary: #(?:000000|ffffff);\n {2}--lw-on-accent: #(?:000000|ffffff);\n\}\n$/;

// Neutral defaults when no theme has been chosen yet.
const DEFAULT_THEME = `[data-liveward-theme="1"] {
  --lw-primary: #1f4e79;
  --lw-background: #ffffff;
  --lw-text: #1b1b1b;
  --lw-accent: #c8553d;
  --lw-on-primary: #ffffff;
  --lw-on-accent: #ffffff;
}
`;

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
.lw-header{padding:16px 0;border-bottom:1px solid color-mix(in srgb,var(--lw-text) 12%,transparent)}
.lw-header .lw-wrap{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.lw-header .lw-brand{font-weight:700;font-size:1.25rem;margin:0}
.lw-hero{background:var(--lw-primary);color:var(--lw-on-primary);padding:88px 0}
.lw-hero h1{color:inherit}
.lw-alt{background:color-mix(in srgb,var(--lw-primary) 6%,var(--lw-background))}
.lw-footer{padding:32px 0;font-size:.9rem;border-top:1px solid color-mix(in srgb,var(--lw-text) 12%,transparent)}
.lw-footer h2{font-size:1rem;color:inherit}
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

function renderSection(section, index) {
  const { id, kind } = section;
  const f = section.fields ?? {};
  const attrs = `id="${escapeHtml(id)}" data-section-id="${escapeHtml(id)}" data-section-kind="${kind}"`;
  if (kind === "header")
    return `<header ${attrs} class="lw-header"><div class="lw-wrap">${heading(kind, f.title)}${cta(f)}</div></header>`;
  if (kind === "footer")
    return `<footer ${attrs} class="lw-footer"><div class="lw-wrap">${heading(kind, f.title)}${paragraph(f.body)}</div></footer>`;
  const cls = kind === "hero" ? "lw-hero" : index % 2 ? "lw-alt" : "";
  return `<section ${attrs}${cls ? ` class="${cls}"` : ""}><div class="lw-wrap">${heading(kind, f.title, kind === "hero" ? 1 : 2)}${paragraph(f.body)}${cta(f)}</div></section>`;
}

// Returns { html, sections } where sections lists the rendered ids in order.
export function renderRevision(revision, { themeCss, title, lang = "en" } = {}) {
  validateManifest(revision);
  if (themeCss !== undefined && (typeof themeCss !== "string" || !THEME_CSS.test(themeCss)))
    throw Error("Invalid theme CSS");
  if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(lang)) throw Error("Invalid language");
  const pageTitle =
    typeof title === "string" && title.trim()
      ? title.trim().slice(0, 120)
      : (revision.sections.find((s) => s.fields?.title)?.fields.title ?? "Website");
  const body = revision.sections.map(renderSection).join("\n");
  const html =
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="generator" content="liveward-sections/${RENDERER_VERSION}">` +
    `<title>${escapeHtml(pageTitle)}</title>` +
    `<style>${themeCss ?? DEFAULT_THEME}${BASE_CSS}</style></head>` +
    `<body data-liveward-theme="1">\n${body}\n</body></html>`;
  return { html, sections: revision.sections.map((s) => s.id) };
}
