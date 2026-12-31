// Adapter: PR #177 Pixabay catalog module -> slice-2 resolver catalog (#165).
// Local prep only; nothing is wired or switched on. Fail-closed: any asset
// that does not exactly match the #177 scheme/provenance rules is dropped
// with a reason, never repaired into eligibility. At head b0b94803 the
// catalog is the PIXABAY_PHOTO_CATALOG array in public/pixabay-photos.js
// with plan-scheme paths photos/<industry>/<slot>-<sourceId>-<sha8>-<width>.webp
// (P1-2 fixed by rename; the old industry.slot directory scheme is gone).
import { capForVariant, base64CharsForBytes, isSafePhotoPath } from "./photo-resolver.mjs";

// Group names are free-form slugs: the generator picks photos by id from the
// menu in src/generation.mjs, so a new group needs no code change.
const GROUP = /^[a-z]+(?:-[a-z]+)*$/;
const SLOTS = new Set(["hero", "product-1", "product-2", "product-3"]);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

export function adaptPixabayCatalog(catalog) {
  const list = Array.isArray(catalog) ? catalog : catalog?.assets;
  const assets = [],
    dropped = [];
  if (!Array.isArray(list)) return { assets, dropped: [{ id: null, reason: "catalog-not-array" }] };
  const seenIds = new Set(),
    seenSourceIds = new Set(),
    seenPaths = new Set();
  for (const a of list) {
    const drop = (reason) => dropped.push({ id: a?.id ?? null, reason });
    if (typeof a?.industry !== "string" || !GROUP.test(a.industry) || !SLOTS.has(a?.slot)) {
      drop("unknown-industry-or-slot");
      continue;
    }
    if (a.id !== `${a.industry}.${a.slot}` || seenIds.has(a.id)) {
      drop("id-mismatch-or-duplicate");
      continue;
    }
    if (!Number.isInteger(a.sourceId) || a.sourceId <= 0 || seenSourceIds.has(a.sourceId)) {
      drop("source-id");
      continue;
    }
    if (a.source !== "pixabay" || a.license !== "Pixabay Content License") {
      drop("license");
      continue;
    }
    if (
      !nonEmpty(a.title) ||
      !nonEmpty(a.displayTitle) ||
      !nonEmpty(a.creator) ||
      !nonEmpty(a.attribution) ||
      !a.attribution.includes(a.creator) ||
      !/pixabay/i.test(a.attribution)
    ) {
      drop("attribution");
      continue;
    }
    if (a.screening?.type !== "photo" || a.screening?.aiGeneratedTag !== false) {
      drop("screening");
      continue;
    }
    if (
      !/^https:\/\/pixabay\.com\/photos\/[a-z0-9-]*-?\d+\/$/.test(a.sourceUrl ?? "") ||
      !a.sourceUrl.includes(String(a.sourceId))
    ) {
      drop("source-url");
      continue;
    }
    const variants = [];
    let bad = false;
    for (const v of a.variants ?? []) {
      const shaOk = typeof v?.sha256 === "string" && /^[0-9a-f]{64}$/.test(v.sha256);
      const expected = shaOk
        ? `photos/${a.industry}/${a.slot}-${a.sourceId}-${v.sha256.slice(0, 8)}-${v.width}.webp`
        : null;
      if (
        !shaOk ||
        v.path !== expected ||
        seenPaths.has(v.path) ||
        !isSafePhotoPath(v.path) ||
        !Number.isInteger(v.bytes) ||
        v.bytes <= 0 ||
        !Number.isInteger(v.height) ||
        v.height <= 0 ||
        v.base64Chars !== base64CharsForBytes(v.bytes) ||
        v.base64Chars > capForVariant(a.slot, v.width) ||
        (v.capBase64Chars !== undefined && v.capBase64Chars !== capForVariant(a.slot, v.width))
      ) {
        bad = true;
        break;
      }
      variants.push({
        width: v.width,
        height: v.height,
        bytes: v.bytes,
        base64Chars: v.base64Chars,
        sha256: v.sha256,
        path: v.path,
      });
    }
    if (bad || variants.length === 0) {
      drop("variant");
      continue;
    }
    seenIds.add(a.id);
    seenSourceIds.add(a.sourceId);
    for (const v of variants) seenPaths.add(v.path);
    assets.push({
      id: a.id,
      industry: a.industry,
      slot: a.slot,
      title: a.displayTitle,
      displayTitle: a.displayTitle,
      subjectKeywords: [],
      creator: a.creator,
      attribution: a.attribution,
      license: a.license,
      licenseVersion: nonEmpty(a.licenseVersion) ? a.licenseVersion : null,
      source: a.source,
      sourceId: a.sourceId,
      sourceUrl: a.sourceUrl,
      variants,
    });
  }
  return { assets, dropped };
}
