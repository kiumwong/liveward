// #165 Studio preview-only curated resolution (local prep, 2026-12-15).
//
// Closes the delta flagged by the repair-seam prototype: after the
// ASSETS switch, repairDocument(input, null) on the Studio client
// cannot resolve a raw data-slot img (no bundled base64 catalog), so a
// hand-typed slot in the code editor would preview as an editorial
// illustration until the next server generation. This resolver runs
// AFTER repair, on the preview copy only, and swaps unresolved slots
// for a Worker-resolved embedded data URI (the resolvePhotoEmbeds /
// resolvePhotoThumbnails result for that asset, passed in by Studio).
// It never emits a direct /photos/... URL: PR #177 (merged
// 2026-12-16, main 98295316) guards that namespace with a Worker 404
// so merging the inert set never starts standalone serving, and
// Dot's #177 review (7773725093) barred a direct route at slice 2
// without a separate license/UX call. No embed supplied (or an
// unsafe one) fails closed: the illustration stays, exactly as a
// no-asset slot does. Studio CSP img-src data: already covers this;
// no 'self' widening, no client fetch of photo bytes.
//
// Hard boundary: preview output is still preview-only — its embeds
// are not document-budget-accounted the way the Worker pre-resolve
// (src/curated-preresolve.mjs) accounts committed embeds, so it must
// not be committed/exported/published as-is. previewLeaks() below
// keeps the old static-path / marked-not-embedded shapes flagged at
// those seams; a preview embed itself is data-URI shaped and does
// not trip it, which is why the boundary is a wiring rule, not only
// this guard.
//
// Decision order mirrors the server adapter so preview does not promise
// what generation will not deliver: already-embedded raster images are
// untouched; first (industry, slot) wins; duplicates and subject/alt
// mismatches are removed and recorded (never previewed under a false
// label); no-industry / no-asset slots keep their illustration. The
// variant choice is the Worker's (page embed = largest fitting,
// thumbnail = smallest); preview renders the embed it is given.
// Credits footer is rebuilt with the shared builder for marked embeds
// + previewed photos; a legacy unmarked embed keeps its original
// footer verbatim alongside, since its asset cannot be identified.
//
// Local prep only: no GitHub write, no inference, no spend. Whether
// Studio adopts preview resolution or accepts the illustration delta
// is a sign-off choice; this makes the preview option concrete.
import {
  attrValue,
  curatedAltMatches,
  curatedSubjectMatches,
  detectCuratedIndustry,
  illustrativeStockAlt,
  pictureSourceEdits,
  stripAttributes,
} from "./curated-detection.js";
import {
  appendCreditsFooter,
  curatedCreditsFooter,
  extractCreditsFooter,
  stripCreditsFooter,
} from "./curated-credits.js";

export const ASSET_MARKER_ATTRIBUTE = "data-liveward-asset";

// Same safe-path shape the Worker resolver enforces, kept for the
// leak guard below: catalog-relative photos/<dir>/<file>.webp (the
// legacy curated dir and the #177 Pixabay photos/<industry>.<slot>/
// dir both match the segment shape), nothing else.
const SAFE_PHOTO_PATH = /^photos\/[a-z0-9][a-z0-9.-]*\/[a-z0-9-]+\.webp$/;

// Only a resolver-produced WebP data URI may preview — the same
// validation the Photos panel applies to thumbnails. A /photos/...
// path, an external URL, another media type, or malformed base64
// fails closed and the illustration stays.
const SAFE_PREVIEW_SRC = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;

function embedByAssetId(embeds) {
  const byId = new Map();
  if (embeds instanceof Map) {
    for (const [id, entry] of embeds) {
      byId.set(id, typeof entry === "string" ? { src: entry } : entry);
    }
  } else if (Array.isArray(embeds)) {
    for (const entry of embeds) {
      const id = entry?.assetId ?? entry?.id;
      if (id) byId.set(id, entry);
    }
  }
  return byId;
}

function safeEmbed(entry) {
  if (!entry || typeof entry.src !== "string" || !SAFE_PREVIEW_SRC.test(entry.src)) {
    return null;
  }
  const dims = {};
  for (const key of ["width", "height"]) {
    if (entry[key] === undefined) continue;
    if (!Number.isInteger(entry[key]) || entry[key] <= 0) return null;
    dims[key] = entry[key];
  }
  return { src: entry.src, ...dims };
}

const isEmbeddedRaster = (v) => /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(v);

function setAlt(tag, value) {
  const replacement = ` alt="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;
  if (/\salt\s*=/i.test(tag)) {
    return tag.replace(/\salt\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, replacement);
  }
  return tag.replace(/\s*\/?>$/, (m) => replacement + m);
}

// Returns { html, previewed, unavailable } — previewed/unavailable in
// the same { industry, slot, id?, reason? } shape as the server
// adapter's used/unavailable, so Studio can surface them identically.
// `embeds` is the Worker resolver result (array of { assetId, src,
// width, height } or a Map assetId -> src/entry); slots without a
// safe embed keep their illustration.
export function previewCuratedPhotos(input, catalog, embeds) {
  const embedMap = embedByAssetId(embeds);
  const previewed = [];
  const unavailable = [];
  if (typeof input !== "string" || !input) return { html: input, previewed, unavailable };
  const list = Array.isArray(catalog) ? catalog : [];
  const byId = new Map(list.map((a) => [a.id, a]));
  const byIndustrySlot = new Map(list.map((a) => [a.industry + "." + a.slot, a]));

  const originalFooter = extractCreditsFooter(input);
  let html = stripCreditsFooter(input);
  const docText = html.replace(/<[^>]+>/g, " ");
  const edits = [];
  const seen = new Set();
  const markedEmbedded = [];
  let legacyEmbedded = false;

  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    const slot = attrValue(tag, "data-slot");
    const src = attrValue(tag, "src");
    if (isEmbeddedRaster(src)) {
      const marked = byId.get(attrValue(tag, ASSET_MARKER_ATTRIBUTE));
      if (marked && !seen.has(marked.industry + "." + marked.slot)) {
        seen.add(marked.industry + "." + marked.slot);
        markedEmbedded.push(marked);
        edits.push(...pictureSourceEdits(html, match.index));
      } else if (slot && !marked) {
        legacyEmbedded = true;
      }
      continue; // committed photo or local image: preview as-is
    }
    if (!slot) continue;
    const subject = attrValue(tag, "data-subject");
    const alt = attrValue(tag, "alt");
    const industry = detectCuratedIndustry(subject + " " + alt) ?? detectCuratedIndustry(docText);
    if (!industry) continue; // illustration stays, as on the server
    const asset = byIndustrySlot.get(industry + "." + slot);
    if (!asset) continue;
    const key = industry + "." + slot;
    if (seen.has(key)) {
      unavailable.push({ industry, slot, reason: "duplicate slot" });
      edits.push({ index: match.index, length: tag.length, replacement: "" });
      edits.push(...pictureSourceEdits(html, match.index));
      continue;
    }
    if (!curatedSubjectMatches(subject, asset) || !curatedAltMatches(alt, asset)) {
      unavailable.push({ industry, slot, reason: "subject mismatch" });
      edits.push({ index: match.index, length: tag.length, replacement: "" });
      edits.push(...pictureSourceEdits(html, match.index));
      continue;
    }
    const embed = safeEmbed(embedMap.get(asset.id));
    if (!embed) continue; // no Worker embed: illustration stays, never /photos
    seen.add(key);
    previewed.push({ industry, slot, id: asset.id, title: asset.title });
    edits.push(...pictureSourceEdits(html, match.index));
    let cleaned = stripAttributes(tag, [
      "srcset",
      "src",
      "width",
      "height",
      ASSET_MARKER_ATTRIBUTE,
    ]);
    if (!subject.trim() && !alt.trim()) cleaned = setAlt(cleaned, illustrativeStockAlt(asset));
    const dims =
      (embed.width ? ` width="${embed.width}"` : "") +
      (embed.height ? ` height="${embed.height}"` : "");
    const replacement = cleaned.replace(
      /\s*\/?>$/,
      ` src="${embed.src}"${dims} ${ASSET_MARKER_ATTRIBUTE}="${asset.id}">`,
    );
    edits.push({ index: match.index, length: tag.length, replacement });
  }

  if (!previewed.length && !unavailable.length && !edits.length) {
    return { html: input, previewed, unavailable }; // byte-identical no-op
  }
  const uniqueEdits = [...new Map(edits.map((e) => [e.index, e])).values()];
  uniqueEdits.sort((a, b) => b.index - a.index);
  for (const edit of uniqueEdits) {
    html = html.slice(0, edit.index) + edit.replacement + html.slice(edit.index + edit.length);
  }
  const rebuilt = curatedCreditsFooter([
    ...markedEmbedded,
    ...previewed.map((p) => byId.get(p.id)).filter(Boolean),
  ]);
  const footer = legacyEmbedded && originalFooter ? originalFooter + rebuilt : rebuilt;
  return { html: appendCreditsFooter(html, footer), previewed, unavailable };
}

// Export/commit guard for the hard boundary above. Returns one entry
// per leaked preview reference: { src, assetId, reason }. An empty
// array means the document carries no preview-only photo and is safe
// to commit/export/publish as far as this boundary is concerned.
// Callers fail closed on a non-empty result (block the write, or
// re-resolve server-side) — this never throws and never rewrites.
//
// Two leak shapes:
// - "static-photo-path": an img src/srcset entry pointing at the
//   static catalog path (root-relative as preview emits it, relative
//   or ./-prefixed if export tooling relativized it, or an absolute
//   URL whose pathname is that path). Committed documents embed
//   data URIs only, so any such reference is preview output.
// - "marked-not-embedded": an img carrying the asset marker whose src
//   is not an embedded raster. The server adapter only ever marks
//   data-URI embeds, so a marked non-embed came from preview (or
//   corruption) even if its src was rewritten to something else.
// User uploads and unmarked external images are not this guard's
// business and are not flagged.
function staticPhotoPath(value) {
  if (typeof value !== "string" || !value) return null;
  // Browsers treat backslashes as slashes in URLs, and export tooling
  // can relativize to ../ or drop the scheme (//host/...); normalize
  // all of those before matching so they cannot slip the guard. The
  // same goes for the encodings a browser or static server resolves
  // before fetching: HTML entities in the attribute (&#47; is "/"),
  // tab/newline characters (stripped from URLs), percent-encoding
  // (%2f), and dot segments (/./, /x/../) — each reaches the same
  // /photos/... file, so each must match here. Decoding is bounded
  // and fail-soft: a malformed escape just stops decoding, and the
  // undecoded remainder simply will not match the safe-path shape.
  const codePoint = (n) => (n <= 0x10ffff ? String.fromCodePoint(n) : "");
  let path = value
    .trim()
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, dec) => codePoint(parseInt(dec, 10)))
    .replace(/&sol;/gi, "/")
    .replace(/&bsol;/gi, "\\")
    .replace(/[\t\r\n]/g, "")
    .replace(/\\/g, "/");
  if (/^(?:https?:)?\/\//i.test(path)) {
    try {
      path = new URL(path.startsWith("//") ? "https:" + path : path).pathname;
    } catch {
      return null;
    }
  }
  path = path.split(/[?#]/)[0];
  for (let i = 0; i < 3 && path.includes("%"); i++) {
    try {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded.replace(/\\/g, "/");
    } catch {
      break;
    }
  }
  const segments = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  path = segments.join("/");
  return SAFE_PHOTO_PATH.test(path) ? path : null;
}

export function previewLeaks(input) {
  const leaks = [];
  if (typeof input !== "string" || !input) return leaks;
  // <source> too: export tooling that wraps the preview img in a
  // <picture> moves the reference there, marker or not.
  for (const match of input.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    const tag = match[0];
    const assetId = attrValue(tag, ASSET_MARKER_ATTRIBUTE) || null;
    const src = attrValue(tag, "src");
    const candidates = [src];
    const srcset = attrValue(tag, "srcset");
    if (srcset) {
      for (const entry of srcset.split(",")) {
        candidates.push(entry.trim().split(/\s+/)[0]);
      }
    }
    let flagged = false;
    for (const candidate of candidates) {
      if (staticPhotoPath(candidate)) {
        leaks.push({ src: candidate, assetId, reason: "static-photo-path" });
        flagged = true;
      }
    }
    // A marked img whose src is missing/empty, or present only via a
    // non-embedded srcset, is still preview output: the server only
    // marks data-URI embeds.
    if (!flagged && assetId && !isEmbeddedRaster(src)) {
      const shown = src || candidates.find((c) => c) || null;
      leaks.push({ src: shown, assetId, reason: "marked-not-embedded" });
    }
  }
  return leaks;
}
