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
    // URL parsers strip leading/trailing C0 controls and space, so a
    // control-char prefix (literal or entity-spelled) still fetches.
    // eslint-disable-next-line no-control-regex -- C0 controls are the point (URL parsers strip them)
    .replace(/^[\x00-\x20]+/, "")
    // eslint-disable-next-line no-control-regex -- C0 controls are the point (URL parsers strip them)
    .replace(/[\x00-\x20]+$/, "")
    .replace(/\\/g, "/");
  // A scheme with fewer than two slashes (https:/photos/...,
  // https:photos/..., https:./photos/...) resolves against the
  // current origin/base, not to a host, so it can still reach the
  // guarded path; drop the scheme and match what remains.
  if (/^https?:(?![/]{2})/i.test(path)) path = path.replace(/^https?:/i, "");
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
  // Round 15: the guarded namespace is every /photos/<segment>, not
  // only the catalog shape photos/<dir>/<file>.webp — the Worker
  // guard (src/worker.mjs) and repairDocument both treat any
  // /photos/... reference as guarded egress, so the smoke detector
  // must flag /photos/x.webp, .png, uppercase and extensionless
  // forms too. Bare /photos (a mention, no segment) stays unflagged,
  // as do /photography and /photoshoot (different first segment).
  // Host-stripped matching above already flags external URLs whose
  // path enters the namespace; generated output carries no external
  // references post-repair, so fail-closed is the right smoke call.
  return segments.length >= 2 && segments[0].split(";")[0].toLowerCase() === "photos" ? path : null;
}

// Carrier escapes a browser/script engine resolves before fetching:
// JS \x2f / \u002f in script strings and CSS hex escapes (\6f = o,
// \70 = p, one following space consumed) in style bodies/attributes.
// Decode a scan-only variant so previewLeaks flags the same shapes
// repairDocument already strips; tab/LF/CR-stripped variants cover
// URL-parser tab removal inside a handler/fill carrier value.
const decodeCarrierEscapes = (s) =>
  s
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) =>
      String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
    )
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) =>
      String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
    )
    .replace(/\\(.)/g, "$1");
// HTML entities are resolved in attribute values before CSS/URL
// parsing, so url(&#47;photos/...) fetches like url(/photos/...);
// the token split on & and ; would otherwise shred the entity before
// staticPhotoPath ever sees a path. Decode a scan-only variant too.
const decodeEntities = (s) =>
  s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) =>
      String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
    )
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&sol;/gi, "/")
    .replace(/&bsol;/gi, "\\")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
const carrierVariants = (s) => {
  const decoded = decodeCarrierEscapes(decodeEntities(s));
  // Round 16: a script string split across concatenation
  // ("/pho" + "tos/...") fetches the joined path; scan a joined
  // variant too. Template literals are split on backtick below.
  const joined = decoded.replace(/["'`]\s*\+\s*["'`]/g, "");
  // Round 17: a CSS comment inside url() is whitespace-equivalent
  // (url(/*c*//photos/...) fetches; /ph/**/otos rejoins under a
  // comment-stripping parser), so scan a comment-removed variant.
  const uncommented = decoded.replace(/\/\*[\s\S]*?\*\//g, "");
  return [
    s,
    decoded,
    joined,
    uncommented,
    s.replace(/[\t\r\n]/g, ""),
    decoded.replace(/[\t\r\n]/g, ""),
    joined.replace(/[\t\r\n]/g, ""),
  ];
};

export function previewLeaks(input) {
  const leaks = [];
  if (typeof input !== "string" || !input) return leaks;
  // <source> too: export tooling that wraps the preview img in a
  // <picture> moves the reference there, marker or not.
  // Any tag: background= can sit on body/table/td, href on a/area/link.
  // Round 17: a trailing incomplete tag at EOF (no closing ">", or an
  // unclosed quoted value) still carries its attributes; scan to EOF.
  for (const match of input.matchAll(/<[a-z](?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)/gi)) {
    const tag = match[0];
    const assetId = attrValue(tag, ASSET_MARKER_ATTRIBUTE) || null;
    const src = attrValue(tag, "src");
    // Same fetched-image shapes repairDocument strips: href/xlink:href
    // (SVG image/use, area), background, and social-card meta content.
    const candidates = [
      src,
      attrValue(tag, "href"),
      attrValue(tag, "xlink:href"),
      attrValue(tag, "background"),
      attrValue(tag, "content"),
    ];
    // Fail-closed: scan every attribute value token (dynsrc, ping,
    // formaction, SMIL values, cite, ...) for the static-photo shape,
    // not only the known fetched-image attributes above.
    for (const m of tag.matchAll(/([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const value = m[2] ?? m[3] ?? m[4] ?? "";
      // & in the split: an entity-escaped carrier (srcdoc="&lt;img
      // src=/photos/...&gt;") otherwise glues &gt; to the path token.
      candidates.push(value); // entity forms contain ";" the split eats
      for (const variant of carrierVariants(value)) {
        for (const token of variant.split(/[\s;,'"()=&`:]+/)) {
          if (token) candidates.push(token);
        }
      }
    }
    // Round 16: an entity-spelled attribute name defeats the
    // name=value scan above; scan every quoted segment in the tag as
    // a candidate too, like repair's round-6 sweep.
    for (const m of tag.matchAll(/"([^"]*)"|'([^']*)'/g)) {
      const value = m[1] ?? m[2] ?? "";
      candidates.push(value);
      for (const variant of carrierVariants(value)) {
        for (const token of variant.split(/[\s;,'"()=&`:]+/)) {
          if (token) candidates.push(token);
        }
      }
    }
    const srcset = attrValue(tag, "srcset");
    if (srcset) {
      for (const entry of srcset.split(",")) {
        candidates.push(entry.trim().split(/\s+/)[0]);
      }
    }
    // A base/codebase/archive value pointing into the guarded
    // namespace may carry no photo file itself, so the safe-path
    // shape misses it, but it re-roots relative references (or
    // fetches archives) there. Resolve dot segments first:
    // /z/../photos/x/ reaches the same directory as /photos/x/.
    // archive is a whitespace-separated list; each entry is its own
    // root, so a guarded entry after a clean one still counts.
    const archive = attrValue(tag, "archive");
    const rootValues = [
      /^<base\b/i.test(tag) ? attrValue(tag, "href") : null,
      attrValue(tag, "codebase"),
      ...(archive ? archive.split(/\s+/) : []),
    ];
    for (const value of rootValues) {
      if (!value) continue;
      let rooted = decodeEntities(value)
        .replace(/[\t\r\n]/g, "")
        // URL parsers strip leading/trailing C0 controls and space.
        // eslint-disable-next-line no-control-regex -- C0 controls are the point (URL parsers strip them)
        .replace(/^[\x00-\x20]+/, "")
        // eslint-disable-next-line no-control-regex -- C0 controls are the point (URL parsers strip them)
        .replace(/[\x00-\x20]+$/, "")
        .replace(/\\/g, "/")
        // A one-slash scheme resolves same-origin (above).
        .replace(/^https?:(?![/]{2})/i, "")
        .replace(/^(?:https?:)?\/\/[^/]+/i, "")
        .split(/[?#]/)[0];
      // Percent-encoded roots reach the same directory once the
      // server decodes them (encoded p, encoded slash, encoded dot
      // segments); decode bounded like staticPhotoPath before the
      // segment resolution below.
      for (let i = 0; i < 3 && rooted.includes("%"); i++) {
        try {
          const decoded = decodeURIComponent(rooted);
          if (decoded === rooted) break;
          rooted = decoded.replace(/\\/g, "/");
        } catch {
          break;
        }
      }
      const segments = [];
      for (const segment of rooted.split("/")) {
        if (!segment || segment === ".") continue;
        if (segment === "..") segments.pop();
        else segments.push(segment);
      }
      rooted = segments.join("/");
      if (/^photos(?:[;/]|$)/i.test(rooted) && !leaks.some((leak) => leak.src === value)) {
        leaks.push({ src: value, assetId, reason: "static-photo-path" });
      }
    }
    let flagged = false;
    for (const candidate of candidates) {
      if (staticPhotoPath(candidate) && !leaks.some((leak) => leak.src === candidate)) {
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
  // Comments, CSS and script bodies (image-set string candidates,
  // unquoted style is an attribute and already scanned above) can carry
  // the same reference outside any tag attribute; a script string is a
  // fetch carrier (new Image().src = ...), not plain text.
  for (const m of input.matchAll(
    /<!--[\s\S]*?(?:-->|$)|<!DOCTYPE[\s\S]*?\]\s*>|<!DOCTYPE[^>]*>|<(?:style|script)\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/(?:style|script)\s*\/?>|$)/gi,
  )) {
    // {} in the split: a CSS-escaped function (u\72l(/photos/...))
    // otherwise leaves the path glued to the closing brace and the
    // token never matches the static-photo shape.
    for (const variant of carrierVariants(m[0])) {
      for (const token of variant.split(/[\s;,'"()=<> {}&`:]+/)) {
        if (token && staticPhotoPath(token) && !leaks.some((leak) => leak.src === token)) {
          leaks.push({ src: token, assetId: null, reason: "static-photo-path" });
        }
      }
    }
  }
  return leaks;
}
