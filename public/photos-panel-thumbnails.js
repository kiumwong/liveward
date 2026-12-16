// Studio Photos-panel thumbnails (issue #165, ASSETS slice 2 prep).
//
// Thumbnails are embedded data: URIs resolved Worker-side through the
// ASSETS binding (resolvePhotoThumbnails in src/photo-resolver.mjs),
// never direct /photos/... URLs: PR #177's Worker guard 404s that
// namespace so merging never starts standalone serving, and Dot's
// #177 review (7773725093) barred a direct thumbnail route at slice 2
// without a separate license/UX disposition. Pure string helpers so
// the panel markup is unit-testable without a DOM; app.js/design.js
// wire the click handler at integration (see INTEGRATION.md).
//
// Studio CSP img-src data: already covers these; no 'self' widening.

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Only a resolver-produced WebP data URI may render. Anything else —
// a /photos/... path, an external URL, another media type, malformed
// base64 — fails closed and the alternative is skipped, not broken.
const SAFE_THUMBNAIL_SRC = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;

export function isSafeThumbnailSrc(src) {
  return typeof src === "string" && SAFE_THUMBNAIL_SRC.test(src);
}

export function photoAlternatives(catalog, industry, slot) {
  return (catalog ?? []).filter((a) => a.industry === industry && a.slot === slot);
}

// Render the alternative-picker for one slot. `thumbnails` is the
// resolvePhotoThumbnails result list (or a Map assetId -> src);
// entries without a safe embedded src — including editorial
// fallbacks — are skipped. Buttons carry data-asset-id; the selected
// alternative is marked aria-pressed.
export function renderPhotoAlternatives(catalog, { industry, slot, selectedId, thumbnails } = {}) {
  const srcById = new Map();
  if (thumbnails instanceof Map) {
    for (const [id, src] of thumbnails) srcById.set(id, src);
  } else {
    for (const entry of thumbnails ?? []) {
      if (entry?.assetId && entry.src) srcById.set(entry.assetId, entry.src);
    }
  }
  const items = photoAlternatives(catalog, industry, slot)
    .map((asset) => {
      const src = srcById.get(asset.id);
      if (!isSafeThumbnailSrc(src)) return "";
      const title = asset.displayTitle ?? asset.title ?? asset.id;
      const selected = asset.id === selectedId;
      return [
        `<button type="button" class="photo-alternative" data-asset-id="${escapeHtml(asset.id)}"`,
        ` aria-pressed="${selected}" title="${escapeHtml(title)}">`,
        `<img src="${escapeHtml(src)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async">`,
        `<span>${escapeHtml(title)}</span></button>`,
      ].join("");
    })
    .join("");
  return `<div class="photo-alternatives" data-slot="${escapeHtml(slot)}">${items}</div>`;
}
