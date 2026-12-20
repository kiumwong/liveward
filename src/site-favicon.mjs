// Trusted default site icon. No renderer, export, or publish caller yet.
const size = 32;
const fallbackColors = ["#214d41", "#405c8e", "#8e413d", "#674980", "#92602c", "#28636c"];
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const be32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function pngChunk(type, data) {
  const bytes = [...type].map((ch) => ch.charCodeAt(0)).concat(data);
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return [...be32(data.length), ...bytes, ...be32((crc ^ -1) >>> 0)];
}
function storedZlib(bytes) {
  const len = bytes.length;
  let a = 1,
    b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return [
    0x78,
    0x01,
    1,
    len & 255,
    len >>> 8,
    ~len & 255,
    (~len >>> 8) & 255,
    ...bytes,
    ...be32((b << 16) + a),
  ];
}
function colorChannels(hex) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}
function markColor(background) {
  const linear = background.map((byte) => {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  return luminance > 0.179 ? [0, 0, 0] : [255, 255, 255];
}
// A stable geometric mark from bounded text. The text is never embedded.
function seedOf(value) {
  const normalized = typeof value === "string" ? value.slice(0, 256).normalize("NFC").trim() : "";
  let seed = 2166136261;
  for (const ch of normalized) seed = Math.imul(seed ^ ch.codePointAt(0), 16777619) >>> 0;
  return seed;
}
export function makeDefaultSiteFavicon({ siteName, accent } = {}) {
  const seed = seedOf(siteName);
  const color =
    typeof accent === "string" && /^#[0-9a-f]{6}$/i.test(accent)
      ? accent
      : fallbackColors[seed % fallbackColors.length];
  const background = colorChannels(color);
  const rows = new Array(size * (size / 8 + 1)).fill(0); // filter byte + packed palette indices
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 2; x++) {
      if (!(seed & (1 << (y * 2 + x))) && !(y === 1 && x === 1)) continue;
      for (const col of [x, 3 - x]) {
        for (let py = 6 + y * 5; py < 11 + y * 5; py++) {
          for (let px = 6 + col * 5; px < 11 + col * 5; px++) {
            rows[py * 5 + 1 + (px >>> 3)] |= 128 >>> (px & 7);
          }
        }
      }
    }
  }
  const bytes = [
    ...signature,
    ...pngChunk("IHDR", [...be32(size), ...be32(size), 1, 3, 0, 0, 0]),
    ...pngChunk("PLTE", [...background, ...markColor(background)]),
    ...pngChunk("IDAT", storedZlib(rows)),
    ...pngChunk("IEND", []),
  ];
  return {
    rel: "icon",
    type: "image/png",
    sizes: "32x32",
    href: "data:image/png;base64," + btoa(String.fromCharCode(...bytes)),
  };
}

// This is an artifact step, NOT a sanitizer. Only pass the exact, trusted
// post-repair HTML of the selected revision. An unrecognized prefix never
// becomes eligible merely because it contains something resembling a head.
const knownPrefix =
  /^[\t\n\f\r ]*<!doctype html>[\t\n\f\r ]*<html(?:[\t\n\f\r ]+(?:lang=(?:"[a-z0-9-]{1,35}"|'[a-z0-9-]{1,35}')|dir=(?:"(?:ltr|rtl|auto)"|'(?:ltr|rtl|auto)'))){0,2}[\t\n\f\r ]*>[\t\n\f\r ]*<head[\t\n\f\r ]*>/i;
const firstCharset = /^[\t\n\f\r ]*<meta charset=(?:"utf-8"|'utf-8')\s*\/?>/i;
export function finalizeNormalizedSiteFavicon(
  html,
  { revisionId, intent, maxBytes, maxChars } = {},
) {
  if (
    typeof html !== "string" ||
    typeof revisionId !== "string" ||
    !revisionId ||
    intent?.revisionId !== revisionId ||
    intent?.mode !== "default" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    !Number.isSafeInteger(maxChars) ||
    maxChars < 1 ||
    html.length > Math.min(maxChars, maxBytes)
  )
    return html;
  const prefix = knownPrefix.exec(html.slice(0, 512));
  if (!prefix || !/<\/head\s*>[\t\n\f\r ]*<body(?:[\s>])/i.test(html)) return html;
  // Preserve an early charset declaration before the embedded data.
  const start = prefix[0].length;
  const afterCharset = firstCharset.exec(html.slice(start, start + 128));
  const index = start + (afterCharset?.[0].length ?? 0);
  const { href } = makeDefaultSiteFavicon(intent);
  const link =
    '\n<link rel="icon" type="image/png" sizes="32x32" data-liveward-favicon="v1" href="' +
    href +
    '">';
  // No existing links are removed or promoted, including lookalike markers.
  if (html.startsWith(link, index) || /<link\b/i.test(html)) return html;
  const finalized = html.slice(0, index) + link + html.slice(index);
  if (finalized.length > maxChars || new TextEncoder().encode(finalized).length > maxBytes)
    return html;
  return finalized;
}
