// Keeps a section-based site's sections through a photo change (#69).
// Studio's photo editor (public/lw-photo-editor.mjs) edits the page as HTML:
// Replace, Remove, Add, framing and alt text. When such a page is saved over
// a section revision, liftSectionPhotos reads the photos back into the
// sections and accepts the result only if rendering it reproduces the saved
// page byte for byte. Anything else (a Refine, colours, a code edit, a tag
// the contract can't hold) returns null and the page is saved as a whole
// page, exactly as before, so no change is ever lost or reshaped silently.
import { CONTENT_CSP } from "../public/content-csp.js";
import { PHOTO_FIGURE_STYLE, storedSections, validateManifest } from "./section.mjs";
import { PHOTO_ASSETS, tryRenderRevision } from "./section-render.mjs";
import { curatedCreditsFooter, extractCreditsFooter } from "../public/curated-credits.js";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">`;
const FIGURE_OPEN = `<figure style="${PHOTO_FIGURE_STYLE}">`;
const BODY_OPEN = '<body data-liveward-theme="1">';
const OPENER =
  /<(section|header|footer) id="([^"]*)" data-section-id="\2" data-section-kind="[a-z]+"/g;
const IMAGE = /(<figure\b[^>]*>)?<img\b([^>]*)>(<\/figure>)?|(<figure\b[^>]*>)<\/figure>/gi;
const ATTRS = /^(?: [a-z][a-z-]*="[^"<>]*")+$/;
const unescapeHtml = (v) =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

// Each catalog photo's credit line, as the shared footer writes it.
let creditLines = null;
const CREDIT_PARTS = /^[\s\S]*?Illustrative stock photos: ([\s\S]*)\. These licensed [\s\S]*$/;
function creditIds(footer) {
  if (!footer) return [];
  creditLines ??= new Map(
    PHOTO_ASSETS.map((a) => [CREDIT_PARTS.exec(curatedCreditsFooter([a]))?.[1], a.id]),
  );
  const parts = CREDIT_PARTS.exec(footer)?.[1].split(" \u00b7 ");
  const ids = parts?.map((part) => creditLines.get(part));
  return ids && ids.every(Boolean) ? ids : null;
}

function parsePhoto(match) {
  const [, open, attrs, close, empty] = match;
  if (empty !== undefined) return empty === FIGURE_OPEN ? { attrs: [], figure: true } : null;
  if ((open === undefined) !== (close === undefined)) return null;
  if (open !== undefined && open !== FIGURE_OPEN) return null;
  if (!ATTRS.test(attrs)) return null;
  const pairs = [...attrs.matchAll(/ ([a-z][a-z-]*)="([^"]*)"/g)].map((m) => [
    m[1],
    unescapeHtml(m[2]),
  ]);
  return { attrs: pairs, ...(open !== undefined ? { figure: true } : {}) };
}

// base: a stored section revision (validated). html: the page Studio saves,
// without the renderer's CSP meta. Returns the new section revision (same id
// as base) or null.
export function liftSectionPhotos(base, html) {
  try {
    if (typeof html !== "string" || html.includes(CSP_META)) return null;
    validateManifest(base);
    const bodyAt = html.indexOf(BODY_OPEN);
    if (bodyAt < 0 || html.indexOf(BODY_OPEN, bodyAt + 1) >= 0) return null;
    const starts = [...html.matchAll(OPENER)].map((m) => ({
      id: m[2],
      tag: m[1],
      index: m.index,
    }));
    if (
      starts.length !== base.sections.length ||
      starts.some((s, i) => s.id !== base.sections[i].id || s.index < bodyAt)
    )
      return null;
    const lastStart = starts[starts.length - 1];
    const lastClose = html.indexOf(`</${lastStart.tag}>`, lastStart.index);
    if (lastClose < 0) return null;
    const lists = base.sections.map(() => null);
    const before = [];
    const after = [];
    for (const m of html.matchAll(IMAGE)) {
      const photo = parsePhoto(m);
      if (!photo) return null;
      if (m.index < starts[0].index) before.push(photo);
      else if (m.index > lastClose) after.push(photo);
      else {
        let k = starts.length - 1;
        while (starts[k].index > m.index) k--;
        (lists[k] ??= []).push(photo);
      }
    }
    const sections = storedSections(base.sections).map((s, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].index : html.length;
      const split = html.slice(starts[i].index, end).includes('<div class="lw-wrap lw-split">');
      const out = { id: s.id, kind: s.kind, fields: s.fields };
      if (lists[i] || split) out.photos = lists[i] ?? [];
      return out;
    });
    if (before.length) sections[0].photosBefore = before;
    if (after.length) sections[sections.length - 1].photosAfter = after;
    // Credits: kept as Studio left them (a replaced stock photo keeps its
    // line), stored only when they differ from the photos shown.
    const credited = creditIds(extractCreditsFooter(html));
    if (!credited) return null;
    const shown = [...before, ...lists.flatMap((l) => l ?? []), ...after]
      .map((p) => p.attrs.find(([n]) => n === "data-liveward-asset")?.[1])
      .filter(Boolean);
    if (credited.join(" ") !== shown.join(" ")) sections[sections.length - 1].credits = credited;
    const candidate = {
      id: base.id,
      sectionContractVersion: base.sectionContractVersion,
      sections,
    };
    validateManifest(candidate);
    const rendered = tryRenderRevision(candidate);
    if (!rendered.ok || rendered.html.replace(CSP_META, "") !== html) return null;
    return candidate;
  } catch {
    return null;
  }
}
