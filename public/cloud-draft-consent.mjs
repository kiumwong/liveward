// Privacy preflight for explicit cloud Save. This is deliberately
// conservative detection, not an HTML sanitizer or authorization boundary.
// Never mutate the bytes being saved. The server document policy still runs.
const named = { colon: ":", Tab: "\t", NewLine: "\n", bsol: "\\", amp: "&" };
const decodeMarkup = (s) =>
  s
    .replace(/&#(?:x([0-9a-f]+)|([0-9]+));?/gi, (_m, hex, dec) => {
      const n = hex === undefined ? Number(dec) : Number.parseInt(hex, 16);
      return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "\ufffd";
    })
    .replace(/&(colon|Tab|NewLine|bsol|amp);/g, (_m, n) => named[n]);
const decodeCss = (s) =>
  s
    .replace(/\\(?:\r\n|[\n\r\f])/g, "")
    .replace(/\\([0-9a-f]{1,6})(?:\r\n|[\t\n\r\f ])?|\\([^\n\r\f])/gi, (_m, hex, char) => {
      if (hex === undefined) return char;
      const n = Number.parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "\ufffd";
    });
export function cloudDraftConsent(html, { includeImages = false } = {}) {
  if (typeof html !== "string") return false;
  // Check original and transformed forms. Four nested entity layers are
  // sufficient for ordinary HTML/CSS; deeper ambiguity is local-only.
  let current = html;
  for (let i = 0; i <= 4; i++) {
    // Equivalent to removing ASCII control/space code units without a
    // control-character regular expression.
    let compact = "";
    for (let offset = 0; offset < current.length; offset++) {
      if (current.charCodeAt(offset) > 0x20) compact += current[offset];
    }
    if (/(?:blob|file):/i.test(compact)) return false;
    if (/data:/i.test(compact) && includeImages !== true) return false;
    // Nested srcdoc is not an approved cloud document resource.
    if (/\bsrcdoc\s*=/i.test(current)) return false;
    const next = decodeCss(decodeMarkup(current));
    if (next === current) return true;
    current = next;
  }
  return false;
}

// Autosave does not grant consent to transfer newly introduced embedded data.
// Literal data URLs must already occur verbatim in the confirmed document.
// Ambiguous or encoded data URLs stay explicit-save-only.
export function cloudAutosaveConsent(html, confirmedHtml) {
  if (typeof confirmedHtml !== "string" || !cloudDraftConsent(html, { includeImages: true }))
    return false;
  if (cloudDraftConsent(html)) return true;
  const literalData = /data:[^\s"'<>\x60)]+/gi;
  const prior = new Set(confirmedHtml.match(literalData) ?? []);
  let permitted = true;
  const withoutKnown = html.replace(literalData, (url) => {
    if (!prior.has(url)) permitted = false;
    return "";
  });
  return permitted && cloudDraftConsent(withoutKnown);
}
