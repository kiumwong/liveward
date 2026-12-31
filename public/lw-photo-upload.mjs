// Upload downscale (Job #165 lane B, local candidate). Uploads are embedded
// in the saved HTML as data URIs, so an unscaled phone photo (several MB)
// can never fit the 160,000-char page limit. Downscale in the browser
// before the draft is touched: never upscale, preserve aspect ratio, cap
// the longest side, then step quality/dimensions down until the data URI
// fits the budget the current page actually has left. If even the smallest
// acceptable encode does not fit, refuse truthfully — never hand Apply a
// draft that is guaranteed to fail, and never silently mangle to a thumbnail.
export const PAGE_LIMIT_CHARS = 160000;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_DIMENSION = 1600;
export const MIN_UPLOAD_DIMENSION = 320;
// Leave headroom for later edits even on a near-empty page.
export const MAX_UPLOAD_URI_CHARS = 120000;
export const MAX_UPLOAD_PIXELS = 40000000;
export const UPLOAD_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

// iPhone photos are often HEIC. Safari can usually decode them (so the
// upload then works and is re-encoded to WebP/JPEG); browsers that cannot
// decode HEIC get a plain explanation instead of a silent failure. Some
// pickers report an empty type for HEIC, so the file name counts too.
export function isHeicFile(file) {
  return (
    !!file &&
    (file.type === "image/heic" ||
      file.type === "image/heif" ||
      /\.(?:heic|heif)$/i.test(file.name ?? ""))
  );
}
export function isSupportedUpload(file) {
  return !!file && (UPLOAD_TYPES.includes(file.type) || isHeicFile(file));
}
const MIN_BUDGET_CHARS = 12000;

export function planDownscale(width, height, maxDimension = MAX_UPLOAD_DIMENSION) {
  const w = Math.floor(width),
    h = Math.floor(height);
  if (!(w > 0) || !(h > 0)) return null;
  const scale = Math.min(1, maxDimension / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    resized: scale < 1,
  };
}

// Chars available for this slot's new src: page limit minus everything else
// already on the page (current src is being replaced), minus slack for the
// slot attributes Apply adds. Capped so one photo cannot eat the whole page.
export function uploadBudgetChars(htmlLength, currentSrcLength) {
  return Math.min(MAX_UPLOAD_URI_CHARS, PAGE_LIMIT_CHARS - (htmlLength - currentSrcLength) - 512);
}

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to <img> decode */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

let webpEncodeOk = null;
function canEncodeWebp() {
  if (webpEncodeOk === null) {
    const probe = document.createElement("canvas");
    probe.width = probe.height = 1;
    webpEncodeOk = probe.toDataURL("image/webp", 0.8).startsWith("data:image/webp");
  }
  return webpEncodeOk;
}
const encode = (canvas, quality) =>
  canvas.toDataURL(canEncodeWebp() ? "image/webp" : "image/jpeg", quality);

// Returns {ok:true, src, width, height, originalWidth, originalHeight,
// resized, chars} or {ok:false, reason:"too_large"|"unsupported_type"|
// "heic_unreadable"|"unreadable"|"too_many_pixels"|"does_not_fit"|
// "page_too_full"}. Touches no draft state.
export async function downscaleUpload(file, { budgetChars }) {
  if (!file || file.size > MAX_UPLOAD_BYTES) return { ok: false, reason: "too_large" };
  if (!isSupportedUpload(file)) return { ok: false, reason: "unsupported_type" };
  if (!(budgetChars >= MIN_BUDGET_CHARS)) return { ok: false, reason: "page_too_full" };
  let bitmap;
  try {
    bitmap = await decode(file);
  } catch {
    return { ok: false, reason: isHeicFile(file) ? "heic_unreadable" : "unreadable" };
  }
  const originalWidth = bitmap.naturalWidth ?? bitmap.width;
  const originalHeight = bitmap.naturalHeight ?? bitmap.height;
  if (originalWidth * originalHeight > MAX_UPLOAD_PIXELS) {
    bitmap.close?.();
    return { ok: false, reason: "too_many_pixels" };
  }
  const plan = planDownscale(originalWidth, originalHeight);
  if (!plan) {
    bitmap.close?.();
    return { ok: false, reason: "unreadable" };
  }
  try {
    // Already small enough: keep the person's exact bytes (no re-encode
    // quality loss, PNG transparency preserved).
    const originalUriChars = Math.ceil(file.size / 3) * 4 + 32;
    // Never embed HEIC bytes as-is: only Safari displays them, so an
    // uploaded HEIC is always re-encoded to WebP/JPEG below.
    if (!plan.resized && !isHeicFile(file) && originalUriChars <= budgetChars) {
      const src = await readAsDataUrl(file);
      return {
        ok: true,
        src,
        width: originalWidth,
        height: originalHeight,
        originalWidth,
        originalHeight,
        resized: false,
        chars: src.length,
      };
    }
    // Prefer keeping dimensions and stepping quality down to 0.58 before
    // shrinking further; then shrink ~20% at a time. First fit wins.
    let { width, height } = plan;
    for (;;) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      // JPEG has no transparency: flatten onto white instead of black.
      if (!canEncodeWebp()) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      for (const quality of [0.82, 0.7, 0.58, 0.46]) {
        const src = encode(canvas, quality);
        if (src.length <= budgetChars) {
          return {
            ok: true,
            src,
            width,
            height,
            originalWidth,
            originalHeight,
            resized: width !== originalWidth || height !== originalHeight,
            chars: src.length,
          };
        }
      }
      if (Math.max(width, height) <= MIN_UPLOAD_DIMENSION) break;
      const next = planDownscale(
        width,
        height,
        Math.max(MIN_UPLOAD_DIMENSION, Math.floor(Math.max(width, height) * 0.8)),
      );
      if (next.width === width && next.height === height) break;
      ({ width, height } = next);
    }
    return { ok: false, reason: "does_not_fit" };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    bitmap.close?.();
  }
}
