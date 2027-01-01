// Curated photo swap and the person's own photos (#117 item 12; founder
// decisions: swap curated photos in V0.6, and allow photo uploads, Dec 12).
// Pure functions over a document; no network. Uploads are embedded in the
// page as data URIs, never sent anywhere.
//
// Input invariant: documents come from resolveCuratedPhotos / the Studio
// draft, so <img> and <figure> tags are well-formed and captions sit in
// <figcaption> inside the photo's <figure>. Figure lookup is string-based
// and conservative: when in doubt it drops a caption rather than keep one
// that could describe the wrong photo.
//
// A swap never weakens the #43 rules in curated-photos.js: the new photo is
// written with its own slot, no data-subject (no specific product claim) and
// the canonical illustrative-stock alt, then the whole document goes back
// through resolveCuratedPhotos(), which re-validates every label, rebuilds
// the credits footer and enforces the document size cap. Only photos of the
// same industry, not already on the page, are offered.
import {
  CURATED_CATALOG,
  DATA_URI_PREFIX,
  illustrativeStockAlt,
  photoDataUri,
  resolveCuratedPhotos,
} from "./curated-photos.js";
import { MAX_DOCUMENT_CHARS, pickedPhoto } from "./curated-detection.js";
import { removePhotoCredit } from "./curated-credits.js";

const byUri = new Map();
for (const asset of CURATED_CATALOG.assets)
  for (const variant of asset.variants) byUri.set(photoDataUri(asset, variant), asset);

const IMG = /<img\b[^>]*>/gi;
const srcOf = (tag) => {
  const m = tag.match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : "";
};
const escapeAttr = (v) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

function curatedTags(html) {
  const out = [];
  if (typeof html !== "string") return out;
  let documentPosition = 0;
  for (const m of html.matchAll(IMG)) {
    const at = documentPosition++;
    const src = srcOf(m[0]);
    // Photos from the Worker's catalog can be removed or replaced with an
    // upload; the browser holds no alternatives for them.
    const picked = pickedPhoto(m[0]);
    const asset = picked ?? (src.startsWith(DATA_URI_PREFIX) ? byUri.get(src) : undefined);
    if (asset)
      out.push({ tag: m[0], index: m.index, documentPosition: at, asset, picked: Boolean(picked) });
  }
  return out;
}

// Rebuilds credits after a change to `target`. The bundled resolver knows only
// bundled photos, so a page with catalog photos just drops the one credit.
function settle(next, tags, target) {
  if (!tags.some((t) => t.picked)) return resolveCuratedPhotos(next);
  const html = removePhotoCredit(next, target.asset.title);
  return html.length > MAX_DOCUMENT_CHARS
    ? { html: "", used: [], unavailable: [] }
    : { html, used: [], unavailable: [] };
}

// Every non-curated image on the page (the person's uploads, artwork,
// anything else), in order. A photo change must never lose one of these:
// the size-cap resolver only evicts curated photos today, but this guard
// doesn't rely on that (LW121 Muse P1).
function otherSources(html) {
  const out = [];
  if (typeof html !== "string") return out;
  for (const m of html.matchAll(IMG)) {
    const src = srcOf(m[0]);
    if (!pickedPhoto(m[0]) && !(src.startsWith(DATA_URI_PREFIX) && byUri.has(src))) out.push(src);
  }
  return out;
}
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// A caption describes the photo it sits with, so it never outlives a change
// of photo: the target's <figure> loses its <figcaption>, and a figure left
// with no image is removed entirely (LW121 Muse P2-1, #43 truthfulness).
function withoutStaleCaption(html, index, removed) {
  const open = html.lastIndexOf("<figure", index);
  if (open < 0) return html;
  const closeBefore = html.lastIndexOf("</figure", index);
  if (closeBefore > open) return html;
  const closeAt = html.indexOf("</figure>", index);
  if (closeAt < 0) return html;
  const end = closeAt + "</figure>".length;
  const figure = html.slice(open, end);
  if (removed && !/<img\b/i.test(figure)) return html.slice(0, open) + html.slice(end);
  const cleaned = figure.replace(/<figcaption\b[\s\S]*?<\/figcaption>/gi, "");
  return html.slice(0, open) + cleaned + html.slice(end);
}

// The curated photos on the page, in document order, each with the photos
// it can be swapped for. Plain data for the Studio. `position` counts
// curated photos only (the swapCuratedPhoto index); `documentPosition`
// counts every <img> on the page, matching listPhotoSlots positions, so a
// caller holding a slot can find its curated entry even when the person's
// own photo sits before it. Indexing this list by a slot position swaps
// the wrong photo.
export function listCuratedPhotos(html) {
  const tags = curatedTags(html);
  const onPage = new Set(tags.map((t) => t.asset.id));
  return tags.map((t, position) => ({
    position,
    documentPosition: t.documentPosition,
    id: t.asset.id,
    slot: t.asset.slot,
    src: srcOf(t.tag),
    title: t.asset.title,
    alternatives: (t.picked ? [] : CURATED_CATALOG.assets)
      .filter((a) => a.industry === t.asset.industry && !onPage.has(a.id))
      .map((a) => ({
        id: a.id,
        title: a.title,
        // Smallest variant, for panel thumbnails only (swap re-resolves).
        src: photoDataUri(a, [...a.variants].sort((x, y) => x.base64.length - y.base64.length)[0]),
      })),
  }));
}

// Swaps the photo at `position` for asset `assetId`, or removes it when
// assetId is null. Returns { ok: true, html, used, unavailable } or
// { ok: false, reason }.
export function swapCuratedPhoto(html, position, assetId) {
  const tags = curatedTags(html);
  const target = Number.isInteger(position) ? tags[position] : undefined;
  if (!target) return { ok: false, reason: "no_photo" };
  let replacement = "";
  if (assetId !== null) {
    const asset = CURATED_CATALOG.assets.find((a) => a.id === assetId);
    if (!asset || target.picked || asset.industry !== target.asset.industry)
      return { ok: false, reason: "not_allowed" };
    if (asset.id !== target.asset.id && tags.some((t) => t.asset.id === asset.id))
      return { ok: false, reason: "already_used" };
    // Keep layout attributes (class, style, loading, id); replace everything
    // that describes the photo.
    const kept = target.tag
      .replace(
        /\s+(?:src|srcset|width|height|alt|data-slot|data-subject|data-liveward-asset)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        "",
      )
      .replace(/\s*\/?>$/, "");
    // Largest variant first; the resolver downgrades if the cap needs it.
    const variant = [...asset.variants].sort((a, b) => b.base64.length - a.base64.length)[0];
    replacement =
      kept +
      ` data-slot="${escapeAttr(asset.slot)}" alt="${escapeAttr(illustrativeStockAlt(asset))}"` +
      ` src="${photoDataUri(asset, variant)}" width="${variant.width}" height="${variant.height}">`;
  }
  const next = withoutStaleCaption(
    html.slice(0, target.index) + replacement + html.slice(target.index + target.tag.length),
    target.index,
    assetId === null,
  );
  const resolved = settle(next, tags, target);
  // Every other photo must survive, in order, next to the requested one:
  // near the size cap the resolver may evict a different image instead
  // (ChatGPT on #121). Then the swap doesn't fit and the draft is kept.
  const expected = tags.map((t) => t.asset.id);
  if (assetId === null) expected.splice(position, 1);
  else expected[position] = assetId;
  const actual = curatedTags(resolved.html).map((t) => t.asset.id);
  if (!sameList(actual, expected) || !sameList(otherSources(resolved.html), otherSources(html)))
    return { ok: false, reason: "does_not_fit" };
  return { ok: true, html: resolved.html, used: resolved.used, unavailable: resolved.unavailable };
}

const UPLOAD_URI = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

// Replaces the curated photo at `position` with the person's own uploaded
// image (a data URI already compressed in the browser). The upload carries
// no data-slot, so the resolver never treats it as stock, and its credit
// leaves the footer. Every other curated photo must survive in order, and
// the page must stay under the cap. Returns { ok, html } or { ok: false,
// reason }.
export function replaceWithUpload(html, position, dataUri, { alt = "", width, height } = {}) {
  const tags = curatedTags(html);
  const target = Number.isInteger(position) ? tags[position] : undefined;
  if (!target) return { ok: false, reason: "no_photo" };
  if (typeof dataUri !== "string" || !UPLOAD_URI.test(dataUri))
    return { ok: false, reason: "invalid_image" };
  const kept = target.tag
    .replace(
      /\s+(?:src|srcset|width|height|alt|data-slot|data-subject|data-liveward-asset)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      "",
    )
    .replace(/\s*\/?>$/, "");
  const size =
    Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
      ? ` width="${width}" height="${height}"`
      : "";
  const label = String(alt).slice(0, 120);
  const replacement = kept + ` alt="${escapeAttr(label)}" src="${dataUri}"${size}>`;
  const next = withoutStaleCaption(
    html.slice(0, target.index) + replacement + html.slice(target.index + target.tag.length),
    target.index,
    false,
  );
  const resolved = settle(next, tags, target);
  const expected = tags.map((t) => t.asset.id);
  expected.splice(position, 1);
  const actual = curatedTags(resolved.html).map((t) => t.asset.id);
  // Non-curated images after the change: the ones before, plus this upload
  // where the curated photo was.
  const before = otherSources(html);
  const after = otherSources(resolved.html);
  const uploadAt = after.indexOf(dataUri);
  if (
    uploadAt < 0 ||
    resolved.html.length > 160000 ||
    !sameList(actual, expected) ||
    !sameList(
      after.filter((_, i) => i !== uploadAt),
      before,
    )
  )
    return { ok: false, reason: "does_not_fit" };
  return { ok: true, html: resolved.html, used: resolved.used, unavailable: resolved.unavailable };
}
