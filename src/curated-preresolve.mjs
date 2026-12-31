// #165 slice-2 pre-resolve adapter (local prep, 2026-12-15).
//
// Bridges the async ASSETS resolver (photo-resolver.mjs, returns embeds
// aligned to selections) to the synchronous shape main's
// resolveCuratedPhotos returns today ({ html, used, unavailable },
// public/curated-photos.js on main 863a0c84), so design.js can become
// repairDocument(input, curated = null) and the Worker pre-resolves
// before repair (see issue165-detection-split-preresolve-design note).
//
// Decision order mirrors main: strip old credits footer; validate
// already-embedded curated photos; first (industry, slot) wins,
// duplicates and subject mismatches are REMOVED and recorded (never
// left for the illustration fallback); no-industry / no-asset slots are
// left untouched for that fallback; generic slots get the illustrative
// stock alt; credits footer rebuilt for what is actually used.
//
// Two deliberate deltas from main, both needing sign-off awareness:
// 1. Already-embedded recognition: main matches the exact data URI
//    against the bundled catalog (dataUriToAsset). After the ASSETS
//    switch there is no bundled base64 to match, so embeds made here
//    carry data-liveward-asset="<asset id>" and recognition/strip key
//    on that marker plus the same slot/subject/alt label validation.
//    Legacy pre-switch embeds (no marker) are treated as local images:
//    left untouched, never stripped or relabeled.
// 2. Variant/budget choice: main's planCuratedEmbeds is a global
//    optimum (most slots, then largest) with no per-variant cap;
//    resolvePhotoEmbeds is greedy in page order with per-variant caps
//    and the 110k page ceiling. Tight-budget pages can therefore pick
//    different variants, and fallback reasons pass through from the
//    resolver (over-budget / over-cap / fetch-failed ...) instead of
//    main's single "document size budget".
//
// Picked photos (Dec 31): the model writes data-liveward-asset="<photo name>"
// with no src. That name is the choice: the exact asset is embedded and its own
// title becomes the alt text, so the label always describes the photo. An
// unknown name, or a data-slot no industry matches, takes an unused photo from
// the group the page already uses, or a neutral "general" one. A picked photo
// that can't be shown is removed, never replaced with artwork.
//
// Local prep only: no GitHub write, no inference, no spend. Assets are
// injected (env.ASSETS at wiring, a mock in tests).
import {
  MAX_DOCUMENT_CHARS,
  attrValue,
  curatedAltMatches,
  curatedSubjectMatches,
  detectCuratedIndustry,
  illustrativeStockAlt,
  pictureSourceEdits,
  stripAttributes,
} from "../public/curated-detection.js";
import {
  appendCreditsFooter,
  curatedCreditsFooter,
  extractCreditsFooter,
  stripCreditsFooter,
} from "../public/curated-credits.js";
import { MAX_PHOTOS_PER_PAGE, resolvePhotoEmbeds } from "./photo-resolver.mjs";
import { curatedPhotoBudgetChars } from "./photo-budget.mjs";

export const ASSET_MARKER_ATTRIBUTE = "data-liveward-asset";

// Kept free of photos and fonts, so small edits, the site icon and the
// "Made with Liveward" line still fit when the page is saved and published.
export const PAGE_ROOM_CHARS = 6000;

// The name the model picks a photo by, such as "jars-of-honey" for "Jars of
// honey". The embedded photo carries its catalog id instead.
export const photoName = (asset) =>
  asset.title
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/[^a-z0-9]+/g, "-");

const escapeHtml = (v) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// Shared with the Studio preview resolver so preview and shipped
// disclosure are byte-identical (public/curated-credits.js).
export { curatedCreditsFooter };

const isEmbeddedDataUri = (v) => /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(v);

// An already-embedded marked tag is kept as-is, so anything riding
// alongside the validated first src must go: browsers prefer srcset
// over src, so a leftover external/embedded srcset would display a
// non-curated image under curated credits (or leak embedded bytes),
// and a duplicate src carries bytes the report never accounted for.
function sanitizeMarkedTag(tag) {
  let seenSrc = false;
  const deduped = tag.replace(/\s+src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, (m) =>
    seenSrc ? "" : ((seenSrc = true), m),
  );
  return stripAttributes(deduped, ["srcset"]);
}

function setAlt(tag, value) {
  const replacement = ` alt="${escapeHtml(value)}"`;
  if (/\salt\s*=/i.test(tag))
    return tag.replace(/\salt\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, replacement);
  return tag.replace(/\s*\/?>$/, (m) => replacement + m);
}

// Refine strip by marker (delta 1 above): removes only the src and
// dimensions this adapter derived; slot/subject/alt/marker stay so the
// slot re-resolves to the same asset. Unmarked images are untouched.
export function stripCuratedPhotosByMarker(input, catalog) {
  const stripped = [];
  if (typeof input !== "string" || !input) return { html: input, stripped };
  const byId = new Map((catalog ?? []).map((a) => [a.id, a]));
  const originalFooter = extractCreditsFooter(input);
  let legacyEmbedded = false;
  let html = stripCreditsFooter(input);
  // <picture> <source> siblings of a marked img go too: an embedded
  // source would ride the refinement payload, and an external one
  // would override the re-resolved photo under its credits.
  const sourceEdits = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    if (byId.get(attrValue(m[0], ASSET_MARKER_ATTRIBUTE)))
      sourceEdits.push(...pictureSourceEdits(html, m.index));
  }
  for (const e of [...new Map(sourceEdits.map((e) => [e.index, e])).values()].sort(
    (a, b) => b.index - a.index,
  ))
    html = html.slice(0, e.index) + html.slice(e.index + e.length);
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const asset = byId.get(attrValue(tag, ASSET_MARKER_ATTRIBUTE));
    if (!asset) {
      if (attrValue(tag, "data-slot") && isEmbeddedDataUri(attrValue(tag, "src"))) {
        legacyEmbedded = true;
      }
      return tag;
    }
    stripped.push({ industry: asset.industry, slot: asset.slot, id: asset.id });
    // srcset too: an embedded data: candidate there would otherwise ride
    // the refinement payload the strip exists to keep photo bytes out of.
    // Marker too: re-resolution picks by industry+slot and never reads
    // a src-less marker, but leaving it made the stripped slot a
    // marked-not-embedded leak — publish illustrated it while keeping
    // the asset claim and dropping the credits footer (composition
    // rehearsal 2026-12-16, #165). Alt stays: it drives detection.
    return stripAttributes(tag, ["srcset", "src", "width", "height", ASSET_MARKER_ATTRIBUTE]);
  });
  // Re-resolution rebuilds credits for identified photos; a legacy
  // unmarked embed's credit only exists in the original footer, so it
  // rides through the strip verbatim (resolveCuratedPhotosAsync then
  // preserves it again — see legacyEmbedded there).
  if (legacyEmbedded && originalFooter) html = appendCreditsFooter(html, originalFooter);
  return { html, stripped };
}

export async function resolveCuratedPhotosAsync(input, { catalog, assets, baseUrl } = {}) {
  const used = [];
  const unavailable = [];
  if (typeof input !== "string" || !input) return { html: input, used, unavailable };
  const list = Array.isArray(catalog) ? catalog : [];
  const byId = new Map(list.map((a) => [a.id, a]));
  const byName = new Map(list.map((a) => [photoName(a), a]));
  const byIndustrySlot = new Map(list.map((a) => [a.industry + "." + a.slot, a]));

  const originalFooter = extractCreditsFooter(input);
  let legacyEmbedded = false;
  let html = stripCreditsFooter(input);
  const docText = html.replace(/<[^>]+>/g, " ");
  const found = [];
  const alreadyUsed = [];
  const removals = [];
  const sanitizations = [];
  const sourceEdits = [];
  const seenEmbedded = new Set();
  const tagPattern = /<img\b[^>]*>/gi;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const tag = match[0];
    const slot = attrValue(tag, "data-slot");
    const src = attrValue(tag, "src");
    const marked = byId.get(attrValue(tag, ASSET_MARKER_ATTRIBUTE));
    if (marked && src && isEmbeddedDataUri(src)) {
      const alt = attrValue(tag, "alt");
      const labelsMatch =
        (!slot || slot === marked.slot) &&
        curatedSubjectMatches(attrValue(tag, "data-subject"), marked) &&
        (alt === escapeHtml(marked.title) || curatedAltMatches(alt, marked));
      if (!labelsMatch) {
        unavailable.push({
          industry: marked.industry,
          slot: slot || marked.slot,
          reason: "subject mismatch",
        });
        removals.push({ index: match.index, length: tag.length });
        sourceEdits.push(...pictureSourceEdits(html, match.index));
        continue;
      }
      if (seenEmbedded.has(marked.id)) {
        unavailable.push({
          industry: marked.industry,
          slot: marked.slot,
          reason: "duplicate slot",
        });
        removals.push({ index: match.index, length: tag.length });
        sourceEdits.push(...pictureSourceEdits(html, match.index));
        continue;
      }
      seenEmbedded.add(marked.id);
      sourceEdits.push(...pictureSourceEdits(html, match.index));
      const sanitized = sanitizeMarkedTag(tag);
      if (sanitized !== tag)
        sanitizations.push({
          index: match.index,
          length: tag.length,
          replacement: sanitized,
        });
      alreadyUsed.push(marked);
      used.push({
        industry: marked.industry,
        slot: marked.slot,
        id: marked.id,
        title: marked.title,
      });
      continue;
    }
    const wanted = attrValue(tag, ASSET_MARKER_ATTRIBUTE);
    if (wanted && !(src && isEmbeddedDataUri(src))) {
      found.push({
        tag,
        index: match.index,
        picked: true,
        asset: marked ?? byName.get(wanted.toLowerCase()) ?? null,
        wanted,
      });
      continue;
    }
    if (!slot) continue;
    // Browser-held image (an upload or inserted artwork): put back by Studio.
    if (/^data:image\/svg\+xml,.*liveward-local-/i.test(src)) continue;
    if (src && isEmbeddedDataUri(src)) {
      // Local/legacy image: untouched. A legacy curated embed (data-slot,
      // no marker) cannot be identified from the metadata catalog, so its
      // original credits footer is preserved verbatim below instead of
      // being stripped and rebuilt without it.
      legacyEmbedded = true;
      continue;
    }
    const subject = attrValue(tag, "data-subject");
    const alt = attrValue(tag, "alt");
    // This resolver only runs under the validated ASSETS option
    // (src/generation.mjs), so it uses expanded detection to match the
    // guidance that option selected; bundled paths keep legacy.
    const industry =
      detectCuratedIndustry(subject + " " + alt, { expanded: true }) ??
      detectCuratedIndustry(docText, { expanded: true });
    found.push({ tag, index: match.index, slot, subject, alt, industry });
  }

  const seen = new Set(alreadyUsed.map((a) => a.industry + "." + a.slot));
  const candidates = [];
  const remove = (item, entry) => {
    unavailable.push(entry);
    removals.push({ index: item.index, length: item.tag.length });
    sourceEdits.push(...pictureSourceEdits(html, item.index));
  };
  // Picks first, so a substitute never takes a photo the page asked for.
  // A kind of business instead of a photo name means any photo from it.
  const unmatched = [];
  for (const item of found) {
    if (!item.picked) continue;
    if (!item.asset) {
      unmatched.push(item);
      continue;
    }
    if (seen.has(item.asset.id)) {
      const { industry, slot } = item.asset;
      remove(item, { industry, slot, reason: "duplicate slot" });
      continue;
    }
    seen.add(item.asset.id);
    candidates.push({ item, asset: item.asset });
  }
  for (const item of found) {
    if (item.picked) continue;
    if (!item.industry) {
      unmatched.push(item);
      continue;
    }
    const key = item.industry + "." + item.slot;
    if (seen.has(key)) {
      unavailable.push({
        industry: item.industry,
        slot: item.slot,
        reason: "duplicate slot",
      });
      removals.push({ index: item.index, length: item.tag.length });
      sourceEdits.push(...pictureSourceEdits(html, item.index));
      continue;
    }
    const asset = byIndustrySlot.get(key);
    if (!asset) continue;
    if (!curatedSubjectMatches(item.subject, asset) || !curatedAltMatches(item.alt, asset)) {
      unavailable.push({
        industry: item.industry,
        slot: item.slot,
        reason: "subject mismatch",
      });
      removals.push({ index: item.index, length: item.tag.length });
      sourceEdits.push(...pictureSourceEdits(html, item.index));
      continue;
    }
    seen.add(key);
    candidates.push({ item, asset });
  }

  // Page order decides which photos fit the page (at most four), so the hero
  // comes first.
  const group =
    candidates[0]?.asset.industry ??
    alreadyUsed[0]?.industry ??
    detectCuratedIndustry(docText, { expanded: true });
  for (const item of unmatched) {
    const asset =
      candidates.length + alreadyUsed.length < MAX_PHOTOS_PER_PAGE
        ? [item.wanted, group, "general"]
            .flatMap((name) => list.filter((a) => a.industry === name))
            .find((a) => !seen.has(a.id))
        : null;
    if (asset) {
      seen.add(asset.id);
      candidates.push({ item: { ...item, picked: true }, asset });
    } else if (item.picked) {
      remove(item, { industry: "photo", slot: item.wanted, reason: "unknown photo" });
    }
  }
  candidates.sort((a, b) => a.item.index - b.item.index);

  const edits = [...removals.map((r) => ({ ...r, replacement: "" })), ...sanitizations];
  if (candidates.length) {
    const footerReserve =
      curatedCreditsFooter([...alreadyUsed, ...candidates.map((c) => c.asset)]).length +
      (legacyEmbedded ? originalFooter.length : 0);
    const budgetChars = curatedPhotoBudgetChars({
      htmlLength: html.length,
      footerReserveChars: footerReserve,
      safetyChars: PAGE_ROOM_CHARS,
    });
    const { embeds } = await resolvePhotoEmbeds({
      catalog: list,
      selections: candidates.map((c) => ({
        slot: c.asset.slot,
        assetId: c.asset.id,
      })),
      assets,
      baseUrl,
      budgetChars,
    });
    candidates.forEach((candidate, i) => {
      sourceEdits.push(...pictureSourceEdits(html, candidate.item.index));
      const embed = embeds[i];
      if (!embed?.src) {
        unavailable.push({
          industry: candidate.asset.industry,
          slot: candidate.asset.slot,
          reason: embed?.reason ?? "fetch-failed",
        });
        if (candidate.item.picked) {
          edits.push({
            index: candidate.item.index,
            length: candidate.item.tag.length,
            replacement: "",
          });
          return;
        }
        // Missing/bad/over-budget bytes: keep the slot tag (alt and
        // subject intact, any src/marker stripped) so repairDocument's
        // illustration fallback renders artwork instead of deleting
        // the hero outright (#187 Dot review a95acfb). The slot stays
        // retryable on refine; no marker or credits claim a photo
        // that is not there, and `unavailable` records the reason.
        // Duplicate/subject-mismatch removals above stay deletions.
        edits.push({
          index: candidate.item.index,
          length: candidate.item.tag.length,
          replacement: stripAttributes(candidate.item.tag, [
            "srcset",
            "src",
            "width",
            "height",
            ASSET_MARKER_ATTRIBUTE,
          ]),
        });
        return;
      }
      used.push({
        industry: candidate.asset.industry,
        slot: candidate.asset.slot,
        id: candidate.asset.id,
        title: candidate.asset.title,
      });
      let cleaned = stripAttributes(candidate.item.tag, [
        "srcset",
        "src",
        "width",
        "height",
        ASSET_MARKER_ATTRIBUTE,
      ]);
      if (candidate.item.picked) {
        cleaned = setAlt(stripAttributes(cleaned, ["data-subject"]), candidate.asset.title);
        // The slot label belongs to the asset, never to where the model put it.
        cleaned = stripAttributes(cleaned, ["data-slot"]);
      } else if (!candidate.item.subject.trim() && !candidate.item.alt.trim()) {
        cleaned = setAlt(cleaned, illustrativeStockAlt(candidate.asset));
      }
      const replacement = cleaned.replace(
        /\s*\/?>$/,
        ` src="${embed.src}" width="${embed.width}" height="${embed.height}" ${ASSET_MARKER_ATTRIBUTE}="${candidate.asset.id}">`,
      );
      edits.push({
        index: candidate.item.index,
        length: candidate.item.tag.length,
        replacement,
      });
    });
  }

  // Collected across marked/candidate/removal paths above; deduped
  // in case two imgs share one (invalid) picture.
  edits.push(...new Map(sourceEdits.map((e) => [e.index, e])).values());
  edits.sort((a, b) => b.index - a.index);
  for (const edit of edits) {
    html = html.slice(0, edit.index) + edit.replacement + html.slice(edit.index + edit.length);
  }
  const footerForUsed = () => {
    const rebuilt = curatedCreditsFooter(used.map((u) => byId.get(u.id)).filter(Boolean));
    // Mixed legacy + new: original footer (legacy credit) plus rebuilt
    // footer (identified photos). Two footers only in that transitional
    // case; credits are never dropped to save the duplication.
    return legacyEmbedded && originalFooter ? originalFooter + rebuilt : rebuilt;
  };
  html = appendCreditsFooter(html, footerForUsed());

  // Final size guard (simplified vs main: no variant downgrade, since
  // the resolver already chose; omit largest marked embed, rebuild
  // footer, record it — never truncate arbitrary content).
  while (html.length > MAX_DOCUMENT_CHARS) {
    let largest = null;
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const asset = byId.get(attrValue(m[0], ASSET_MARKER_ATTRIBUTE));
      if (asset && (!largest || m[0].length > largest.tag.length)) {
        largest = { tag: m[0], index: m.index, asset };
      }
    }
    if (!largest) {
      const withoutFooter = stripCreditsFooter(html);
      if (withoutFooter !== html) {
        html = withoutFooter;
        continue;
      }
      break;
    }
    html = html.slice(0, largest.index) + html.slice(largest.index + largest.tag.length);
    const i = used.findIndex((u) => u.id === largest.asset.id);
    if (i >= 0) used.splice(i, 1);
    unavailable.push({
      industry: largest.asset.industry,
      slot: largest.asset.slot,
      reason: "document size budget",
    });
    html = appendCreditsFooter(stripCreditsFooter(html), footerForUsed());
  }
  return { html, used, unavailable };
}
