// Worker-side curated-photo resolver (issue #165, ASSETS slice 2 prep).
//
// Switch design (Dec 15 plan): photo bytes live as static files under
// public/photos/ and are read through the existing ASSETS binding only for
// the variants a page actually uses. The chosen variant is embedded inline
// as a data: URI, so generated-page CSP (img-src data:) and export/publish
// parity are unchanged. This module is pure Worker code: no Node APIs, no
// credentials, no network beyond env.ASSETS.fetch().
//
// Guarantees, all enforced BEFORE any fetch (skip-before-read):
//   - at most MAX_PHOTOS_PER_PAGE (4) variants are ever fetched;
//   - per-variant caps (hero 800 <=45k base64 chars, else <=28k) and the
//     page photo budget (<=110k chars, or a smaller caller budget) are
//     checked from catalog metadata; an over-cap/over-budget variant is
//     never fetched, and a smaller variant of the same asset is tried in
//     preflight instead;
//   - catalog paths must be safe relative photos/.../*.webp paths.
// Fetching: preflighted variants are fetched in parallel, exactly one
// attempt each (no retries). Any failure — missing binding, non-200,
// timeout, byte-size / WebP-magic / SHA-256 mismatch with catalog metadata —
// yields an honest editorial fallback entry for that slot, never a broken
// <img> and never a thrown generation.

export const MAX_PHOTOS_PER_PAGE = 4;
export const MAX_PHOTO_CHARS_PER_PAGE = 110000;
export const DATA_URI_PREFIX = "data:image/webp;base64,";
export const CAPS = { heroLarge: 45000, standard: 28000 };
export const DEFAULT_TIMEOUT_MS = 3000;
// Panel thumbnails (#177 guard / Dot 7773725093): /photos/... is never a
// public URL, so alternatives are embedded like page photos, smallest
// variant first. Separate, tighter surface than a generated page.
export const MAX_THUMBNAILS = 8;
export const MAX_THUMBNAIL_CHARS = 140000;

export function capForVariant(slot, width) {
  return slot === "hero" && width > 600 ? CAPS.heroLarge : CAPS.standard;
}

export function base64CharsForBytes(n) {
  return 4 * Math.ceil(n / 3);
}

// Catalog paths are relative to public/ (slice 1 layout). Reject anything
// that could escape the photos tree or point at a non-photo asset.
export function isSafePhotoPath(path) {
  return (
    typeof path === "string" &&
    /^photos\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/.test(path) &&
    !path.includes("..")
  );
}

function fallback(selection, reason) {
  return {
    slot: selection?.slot ?? null,
    assetId: selection?.assetId ?? null,
    fallback: "editorial",
    reason,
  };
}

// Preflight one selection against catalog metadata. Returns either
// { plan } (asset + chosen variant + char cost) or { fallback }.
// `remainingChars` is the page budget left after earlier selections.
export function preflightSelection(
  catalog,
  selection,
  remainingChars,
  { smallestFirst = false } = {},
) {
  const asset = (catalog ?? []).find((a) => a.id === selection?.assetId);
  if (!asset) return { fallback: fallback(selection, "missing-asset") };
  if (selection.slot && asset.slot !== selection.slot) {
    return { fallback: fallback(selection, "slot-mismatch") };
  }
  const variants = [...(asset.variants ?? [])]
    .filter(
      (v) =>
        Number.isInteger(v?.bytes) &&
        v.bytes > 0 &&
        Number.isInteger(v?.width) &&
        v.width > 0 &&
        Number.isInteger(v?.height) &&
        v.height > 0 &&
        (v.sha256 === undefined || /^[0-9a-f]{64}$/.test(v.sha256)),
    )
    .sort((a, b) =>
      smallestFirst
        ? a.width - b.width || a.height - b.height
        : b.width - a.width || b.height - a.height,
    );
  if (variants.length === 0) return { fallback: fallback(selection, "no-variants") };

  let sawOverCap = false;
  let sawOverBudget = false;
  for (const variant of variants) {
    if (!isSafePhotoPath(variant.path)) continue;
    // Metadata must be self-consistent; a lying catalog is not fetched.
    const chars = base64CharsForBytes(variant.bytes);
    if (variant.base64Chars !== undefined && variant.base64Chars !== chars) continue;
    if (chars > capForVariant(asset.slot, variant.width)) {
      sawOverCap = true;
      continue; // try a smaller variant before giving up
    }
    const cost = DATA_URI_PREFIX.length + chars;
    if (cost > remainingChars) {
      sawOverBudget = true;
      continue;
    }
    return { plan: { asset, variant, cost, slot: asset.slot } };
  }
  const reason =
    sawOverBudget && !sawOverCap
      ? "over-budget"
      : sawOverCap && !sawOverBudget
        ? "over-cap"
        : sawOverCap || sawOverBudget
          ? "over-cap-or-budget"
          : "invalid-metadata";
  return { fallback: fallback(selection, reason) };
}

function bytesToBase64(bytes) {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function isWebp(bytes) {
  return (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  );
}

async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Read a response body with a hard byte cap: the catalog metadata states
// the exact expected size, so anything larger is a mismatch and must not
// be buffered whole before the size check. Returns { bytes } or { reason }.
async function readBoundedBody(response, expectedBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > expectedBytes) {
    return { reason: "size-mismatch" };
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length > expectedBytes ? { reason: "size-mismatch" } : { bytes };
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > expectedBytes) {
      await reader.cancel().catch(() => {});
      return { reason: "size-mismatch" };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes };
}

// One attempt, bounded by timeout. Returns { bytes } or { reason }.
async function fetchVariantOnce(assets, plan, { baseUrl, timeoutMs }) {
  if (!assets || typeof assets.fetch !== "function") return { reason: "no-assets-binding" };
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer;
  try {
    // Root-relative: baseUrl is the incoming request URL at integration,
    // whose path (e.g. /api/generate) must not prefix the photo path.
    // plan.variant.path already passed isSafePhotoPath in preflight.
    const url = new URL(`/${plan.variant.path}`, baseUrl).toString();
    const request = controller ? new Request(url, { signal: controller.signal }) : new Request(url);
    // The timeout covers the body read too, not just the fetch resolving:
    // a stalled body must not hang generation.
    const result = await Promise.race([
      (async () => {
        const response = await assets.fetch(request);
        if (!response || response.ok !== true) return { reason: "fetch-failed" };
        return readBoundedBody(response, plan.variant.bytes);
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller?.abort();
          reject(new Error("timeout"));
        }, timeoutMs);
      }),
    ]);
    if (!result.bytes) return { reason: result.reason ?? "fetch-failed" };
    const bytes = result.bytes;
    if (bytes.length !== plan.variant.bytes) return { reason: "size-mismatch" };
    if (!isWebp(bytes)) return { reason: "not-webp" };
    if (plan.variant.sha256) {
      const actual = await sha256Hex(bytes);
      // Fail closed: unverifiable is not verified.
      if (!actual || actual !== plan.variant.sha256) return { reason: "hash-mismatch" };
    }
    return { bytes };
  } catch (error) {
    return { reason: error?.message === "timeout" ? "timeout" : "fetch-failed" };
  } finally {
    clearTimeout(timer);
  }
}

// Resolve the selected photos for one page.
//
//   catalog:    CURATED_PHOTO_CATALOG entries (slice 1 metadata module)
//   selections: [{ slot, assetId }] in page order; only these are fetched
//   assets:     env.ASSETS binding (anything with .fetch(Request))
//   baseUrl:    origin to resolve paths against — pass the incoming
//               request URL at integration; host is ignored by ASSETS
//   budgetChars: caller page budget; clamped to MAX_PHOTO_CHARS_PER_PAGE
//
// Returns { embeds, used, fallbacks, photoChars } where embeds[i] aligns
// with selections[i]: { slot, assetId, src (data URI), width, height,
// displayTitle, attribution } or { slot, assetId, fallback:"editorial",
// reason }. The caller renders its editorial illustration for fallbacks.
export async function resolvePhotoEmbeds(args = {}) {
  return resolveEmbeds(args, {
    maxPhotos: MAX_PHOTOS_PER_PAGE,
    maxChars: MAX_PHOTO_CHARS_PER_PAGE,
    smallestFirst: false,
    tooManyReason: "too-many-photos",
  });
}

// Studio panel thumbnails: same ASSETS read + verification as page
// embeds, smallest variant, never a /photos/... URL (the Worker 404s
// that namespace; Dot barred a direct thumbnail route at slice 2
// without a separate license/UX call). Fallbacks render no <img>.
export async function resolvePhotoThumbnails(args = {}) {
  return resolveEmbeds(args, {
    maxPhotos: MAX_THUMBNAILS,
    maxChars: MAX_THUMBNAIL_CHARS,
    smallestFirst: true,
    tooManyReason: "too-many-thumbnails",
  });
}

async function resolveEmbeds(
  {
    catalog,
    selections,
    assets,
    baseUrl = "https://liveward.invalid/",
    budgetChars,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {},
  { maxPhotos, maxChars, smallestFirst, tooManyReason },
) {
  const list = Array.isArray(selections) ? selections : [];
  // Tighten-only: the 3s bound is a contract ceiling, not a default a
  // caller can raise — a stalled ASSETS read must not hang generation
  // for a caller-supplied minute. Invalid values fall back to it.
  timeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, DEFAULT_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS;
  let remaining = Math.max(
    0,
    Math.min(Number.isFinite(budgetChars) ? budgetChars : maxChars, maxChars),
  );

  // Preflight everything first: no fetch happens for a selection that
  // metadata already rules out, and budget is allocated in page order.
  const outcomes = new Array(list.length);
  const plans = [];
  list.forEach((selection, index) => {
    if (index >= maxPhotos) {
      outcomes[index] = fallback(selection, tooManyReason);
      return;
    }
    const { plan, fallback: fb } = preflightSelection(catalog, selection, remaining, {
      smallestFirst,
    });
    if (fb) {
      outcomes[index] = fb;
      return;
    }
    remaining -= plan.cost;
    plans.push({ index, plan });
  });

  // Fetch preflighted variants in parallel (bounded by maxPhotos), one attempt each.
  const fetched = await Promise.all(
    plans.map(({ plan }) => fetchVariantOnce(assets, plan, { baseUrl, timeoutMs })),
  );

  let photoChars = 0;
  plans.forEach(({ index, plan }, i) => {
    const result = fetched[i];
    if (!result.bytes) {
      outcomes[index] = fallback({ slot: plan.slot, assetId: plan.asset.id }, result.reason);
      return;
    }
    const src = DATA_URI_PREFIX + bytesToBase64(result.bytes);
    photoChars += src.length;
    outcomes[index] = {
      slot: plan.slot,
      assetId: plan.asset.id,
      src,
      width: plan.variant.width,
      height: plan.variant.height,
      displayTitle: plan.asset.displayTitle ?? plan.asset.title ?? null,
      attribution: plan.asset.attribution ?? null,
      path: plan.variant.path,
    };
  });

  return {
    embeds: outcomes,
    used: outcomes.filter((o) => o.src),
    fallbacks: outcomes.filter((o) => o.fallback),
    photoChars,
  };
}
