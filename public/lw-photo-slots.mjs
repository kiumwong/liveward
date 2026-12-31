// Photo slot representation (Job, photos owner, #165). Canonical state lives
// in the saved HTML itself so export/publish/reopen carry it exactly:
//   <img data-lw-photo-id="hero" data-lw-photo-source="catalog:cafe-hero"
//        data-lw-frame-desktop="20,30,1.50" data-lw-frame-phone="80,70,2.50"
//        alt="..." style="object-position:20% 30%;transform:scale(1.5)">
// Legacy images (no data-lw-photo-id) get a stable id from slot/position on
// first edit; reads never mutate. Framing is per-viewport and independent.
// Phone framing is emitted into the saved HTML as one generated block:
//   <style data-lw-photo-frames>@media(max-width:600px){
//     img[data-lw-photo-id="hero"]{object-position:80% 70%!important;
//       transform:scale(2.50)!important}}</style>
// !important is required to beat the inline desktop style. The block is a
// pure function of the slot data attributes (emitPhoneFrameCss), so export,
// publish and reopen render phone framing with no editor code present, and
// the server can verify canonical form byte-for-byte instead of rewriting
// client HTML (which would break receipt-hash == current-HTML).
//
// Alt text has THREE truthful states, never conflated (Dec 28 alt lane):
//   described  alt="Cafe counter"                       -> read to visitors
//   decorative alt="" data-lw-photo-decorative="true" role="presentation"
//              (explicit user toggle only; empty alt alone is NOT proof the
//              photo was meant to be decorative)
//   missing    no alt, alt="" unmarked, or whitespace-only alt
//              -> warning only, never blocks Apply/Save (legacy/imported
//              pages must not be trapped), but never claimed accessible.
// A decorative marker next to a non-empty alt is contradictory: the alt wins
// on read (described), the server rejects the pair on save, and the next
// edit through applySlotEdit normalizes it away.
const IMG = /<img\b[^>]*>/gi;
const attr = (tag, name) => {
  const m = tag.match(
    new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"),
  );
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const esc = (v) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
const unesc = (v) =>
  String(v ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
export const DEFAULT_FRAME = Object.freeze({ x: 50, y: 50, zoom: 1 });
export function parseFrame(v) {
  const p = String(v ?? "")
    .split(",")
    .map(Number);
  if (p.length !== 3 || p.some((n) => !Number.isFinite(n))) return { ...DEFAULT_FRAME };
  return {
    x: Math.min(100, Math.max(0, p[0])),
    y: Math.min(100, Math.max(0, p[1])),
    zoom: Math.min(3, Math.max(1, p[2])),
  };
}
export const formatFrame = (f) =>
  `${Math.round(f.x)},${Math.round(f.y)},${Number(f.zoom).toFixed(2)}`;
// Single source of truth for the three alt states. hasAlt distinguishes a
// present-but-empty alt="" from no alt attribute at all; both are "missing"
// unless the explicit decorative marker is also present.
export function photoAltState({ alt = "", hasAlt = true, decorative = false } = {}) {
  if (String(alt ?? "").trim()) return "described";
  return hasAlt && decorative ? "decorative" : "missing";
}
export const missingAltSlots = (html) =>
  listPhotoSlots(html).filter((s) => s.altState === "missing");
export function listPhotoSlots(html) {
  const out = [],
    seen = new Map();
  for (const m of String(html ?? "").matchAll(IMG)) {
    const tag = m[0],
      src = unesc(attr(tag, "src") ?? ""),
      slot = attr(tag, "data-slot");
    let id = unesc(attr(tag, "data-lw-photo-id") ?? "") || null;
    if (!id) {
      const base = slot || (out.length === 0 ? "hero" : "photo-" + (out.length + 1));
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      id = n === 1 ? base : base + "-" + n;
    }
    const rawAlt = attr(tag, "alt"),
      alt = unesc(rawAlt ?? "");
    const decorativeMarker = attr(tag, "data-lw-photo-decorative") === "true";
    const altState = photoAltState({ alt, hasAlt: rawAlt !== null, decorative: decorativeMarker });
    out.push({
      id,
      position: out.length,
      index: m.index,
      tag,
      src,
      alt,
      hasAlt: rawAlt !== null,
      decorative: altState === "decorative",
      decorativeMarker,
      altState,
      source:
        unesc(attr(tag, "data-lw-photo-source") ?? "") ||
        (src.startsWith("data:") ? "embedded" : "external"),
      frameDesktop: parseFrame(attr(tag, "data-lw-frame-desktop")),
      framePhone: parseFrame(attr(tag, "data-lw-frame-phone")),
    });
  }
  return out;
}
function setAttr(tag, name, value) {
  const re = new RegExp("\\s" + name + "\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", "i");
  const a = ` ${name}="${esc(value)}"`;
  return re.test(tag) ? tag.replace(re, () => a) : tag.replace(/\s*\/?>$/, () => a + ">");
}
function removeAttr(tag, name) {
  // Global: a duplicated attribute's first occurrence wins in HTML, so
  // leaving a second copy behind would keep the removed value in effect.
  return tag.replace(
    new RegExp("\\s" + name + "\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", "gi"),
    "",
  );
}
function frameStyle(tag, f) {
  let style = attr(tag, "style") ?? "";
  style = style
    .replace(/object-position\s*:[^;]+;?/gi, "")
    .replace(/transform\s*:[^;]+;?/gi, "")
    .trim();
  const add = `object-position:${Math.round(f.x)}% ${Math.round(f.y)}%;transform:scale(${Number(f.zoom).toFixed(2)})`;
  return setAttr(tag, "style", (style ? style.replace(/;?$/, () => ";") : "") + add);
}
export const PHONE_MEDIA = "(max-width:600px)";
const FRAME_STYLE = /<style\b[^>]*\bdata-lw-photo-frames\b[^>]*>[\s\S]*?<\/style>/i;
const sameFrame = (a, b) => formatFrame(a) === formatFrame(b);
// Regenerate (or remove) the phone-frame <style> block from slot data attrs.
// Deterministic: document order, only slots whose phone frame differs from
// desktop get a rule; no differing slots => no block. Idempotent.
export function emitPhoneFrameCss(html) {
  const src = String(html ?? "");
  const rules = listPhotoSlots(src)
    .filter((s) => !sameFrame(s.framePhone, s.frameDesktop))
    .map(
      (s) =>
        `img[data-lw-photo-id="${s.id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]{object-position:${Math.round(s.framePhone.x)}% ${Math.round(s.framePhone.y)}%!important;transform:scale(${Number(s.framePhone.zoom).toFixed(2)})!important}`,
    );
  const block = rules.length
    ? `<style data-lw-photo-frames>@media${PHONE_MEDIA}{${rules.join("")}}</style>`
    : "";
  if (FRAME_STYLE.test(src)) return src.replace(FRAME_STYLE, () => block);
  if (!block) return src;
  if (/<\/head>/i.test(src)) return src.replace(/<\/head>/i, () => block + "</head>");
  if (/<\/body>/i.test(src)) return src.replace(/<\/body>/i, () => block + "</body>");
  return src + block;
}
export const isCanonicalPhotoHtml = (html) => emitPhoneFrameCss(html) === String(html ?? "");
// Apply one slot edit; other slots' <img> tags byte-identical (the generated
// phone-frame block is regenerated).
// edit:{src?,alt?,decorative?,source?,frameDesktop?,framePhone?}
// Alt resolution: decorative:true forces alt="" + marker + role=presentation
// (any edit.alt is discarded — the editor keeps the typed text in its draft
// so un-toggling before Apply restores it). decorative:false, or a
// non-empty alt with decorative unspecified, clears marker+role. An empty
// alt with decorative unspecified preserves a previously-decorative slot and
// otherwise stays truthfully "missing" (alt="" written, no marker).
// Whitespace-only alt normalizes to "" (missing/decorative, never described).
export function applySlotEdit(html, id, edit) {
  const slot = listPhotoSlots(html).find((s) => s.id === id);
  if (!slot) return { ok: false, reason: "no_photo" };
  let tag = slot.tag;
  tag = setAttr(tag, "data-lw-photo-id", edit.id ?? id);
  if (edit.src !== undefined) tag = setAttr(tag, "src", edit.src);
  const wantAlt =
    edit.alt === undefined ? slot.alt : String(edit.alt).trim() ? String(edit.alt) : "";
  const wantDecorative =
    edit.decorative !== undefined ? !!edit.decorative : wantAlt.trim() ? false : slot.decorative;
  const finalAlt = wantDecorative ? "" : wantAlt;
  if (edit.alt !== undefined || edit.decorative !== undefined || slot.decorativeMarker) {
    tag = setAttr(tag, "alt", finalAlt);
    if (wantDecorative) {
      tag = setAttr(tag, "data-lw-photo-decorative", "true");
      tag = setAttr(tag, "role", "presentation");
    } else {
      tag = removeAttr(tag, "data-lw-photo-decorative");
      if (attr(tag, "role") === "presentation") tag = removeAttr(tag, "role");
    }
  }
  if (edit.source !== undefined) tag = setAttr(tag, "data-lw-photo-source", edit.source);
  if (edit.source === "upload:local") {
    // The person's own photo must not keep the replaced curated photo's
    // identity markers: data-slot/data-subject would let a later resolver
    // pass treat the upload as a stock slot, and data-liveward-asset
    // (with a WebP upload src) would still identify it as the catalog
    // photo it replaced — in the Studio credits status and anywhere else
    // pickedPhoto is consulted. The legacy upload replace stripped the
    // same markers (photo-swap.js replaceWithUpload). Undo restores the
    // exact prior tag, markers included.
    tag = removeAttr(tag, "data-slot");
    tag = removeAttr(tag, "data-subject");
    tag = removeAttr(tag, "data-liveward-asset");
  }
  const fd = edit.frameDesktop ?? slot.frameDesktop,
    fp = edit.framePhone ?? slot.framePhone;
  tag = setAttr(tag, "data-lw-frame-desktop", formatFrame(fd));
  tag = setAttr(tag, "data-lw-frame-phone", formatFrame(fp));
  tag = frameStyle(tag, fd);
  const next = emitPhoneFrameCss(
    html.slice(0, slot.index) + tag + html.slice(slot.index + slot.tag.length),
  );
  if (next.length > 160000) return { ok: false, reason: "does_not_fit" };
  const done = listPhotoSlots(next).find((s) => s.id === (edit.id ?? id));
  return {
    ok: true,
    html: next,
    slot: done ?? {
      ...slot,
      ...edit,
      alt: finalAlt,
      decorative: wantDecorative,
      frameDesktop: fd,
      framePhone: fp,
    },
  };
}
// Remove one placed photo (clickdrag lane): only its <img> tag goes (a
// wrapping <figure> or caption is the page's own markup and is left
// untouched), and the phone-frame block is regenerated so no rule for the
// removed id survives. Removal is a plain HTML edit like any other: the
// editor pushes the exact prior HTML onto its Undo stack, so Undo/Restore
// bring the photo back byte-for-byte. Nothing here deletes any stored asset.
export function removePhotoSlot(html, id) {
  const slot = listPhotoSlots(html).find((s) => s.id === id);
  if (!slot) return { ok: false, reason: "no_photo" };
  const next = emitPhoneFrameCss(
    html.slice(0, slot.index) + html.slice(slot.index + slot.tag.length),
  );
  return { ok: true, html: next, removed: slot };
}

// Insert a NEW placed photo (Add-a-photo, #165 V8 UX). Placement is explicit
// and named, never a surprise append the person must hunt for:
//   "after-selected" — right after the selected photo's tag (anchorId)
//   "top"            — first thing in <body>
//   "end"            — last thing in <body> (only when chosen)
// The new <img> is a canonical slot from birth (id/source/frame attrs), so
// it is immediately selectable/editable and survives Save/reopen/export.
// Framing uses a 4:3 cover frame so position/zoom mean the same thing in
// the editor preview and on the page. Returns {ok,html,id} or
// {ok:false,reason:"does_not_fit"|"no_body"|"no_anchor"}.
export function insertPhotoSlot(
  html,
  {
    src,
    alt = "",
    decorative = false,
    frameDesktop,
    framePhone,
    placement = "end",
    anchorId = null,
  } = {},
) {
  const doc = String(html ?? "");
  if (!src) return { ok: false, reason: "no_photo" };
  const existing = new Set(listPhotoSlots(doc).map((x) => x.id));
  let n = existing.size + 1;
  while (existing.has("photo-" + n)) n++;
  const id = "photo-" + n;
  const fd = frameDesktop ?? DEFAULT_FRAME;
  const fp = framePhone ?? fd;
  const wantAlt = decorative ? "" : String(alt ?? "");
  let tag =
    `<figure style="max-width:1120px;margin:48px auto;padding:0 24px;overflow:hidden">` +
    `<img data-lw-photo-id="${id}" data-lw-photo-source="upload:local"` +
    ` data-lw-frame-desktop="${formatFrame(fd)}" data-lw-frame-phone="${formatFrame(fp)}"` +
    ` alt="${esc(wantAlt)}"` +
    (decorative ? ` data-lw-photo-decorative="true" role="presentation"` : "") +
    ` src="${esc(src)}"` +
    ` style="display:block;width:100%;aspect-ratio:4/3;object-fit:cover;object-position:${Math.round(fd.x)}% ${Math.round(fd.y)}%;transform:scale(${Number(fd.zoom).toFixed(2)})">` +
    `</figure>`;
  let at = -1;
  if (placement === "after-selected") {
    const anchor = listPhotoSlots(doc).find((x) => x.id === anchorId);
    if (!anchor) return { ok: false, reason: "no_anchor" };
    // Land after the anchor's wrapping </figure> when it directly follows,
    // so the new photo is a sibling, not nested inside the old figure.
    at = anchor.index + anchor.tag.length;
    const tail = doc.slice(at).match(/^\s*<\/figure>/i);
    if (tail) at += tail[0].length;
  } else if (placement === "top") {
    const m = doc.match(/<body\b[^>]*>/i);
    if (!m) return { ok: false, reason: "no_body" };
    at = m.index + m[0].length;
  } else {
    const m = doc.match(/<\/body\s*>/i);
    if (!m) return { ok: false, reason: "no_body" };
    at = m.index;
  }
  const next = emitPhoneFrameCss(doc.slice(0, at) + tag + doc.slice(at));
  if (next.length > 160000) return { ok: false, reason: "does_not_fit" };
  return { ok: true, html: next, id };
}

export const slotManifest = (html) =>
  listPhotoSlots(html).map(
    ({ id, source, alt, altState, decorative, frameDesktop, framePhone }) => ({
      id,
      source,
      alt,
      altState,
      decorative,
      frameDesktop,
      framePhone,
    }),
  );
export async function sha256(text) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
