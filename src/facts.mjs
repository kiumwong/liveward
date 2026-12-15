// Invented-fact guard for generated websites (v0.5.8, founder decision
// Dec 15 2026: fix the residual invented details before release).
//
// The brief already tells the model never to invent addresses, postcodes
// or times, but the 4-attempt pilot on 2a218e8 still produced
// "Suite 4 City Centre, EX1 1AA" and "order before 12:00 PM". This is the
// deterministic safety net behind that rule. It runs only on model output
// in generateText, never on a document the user edited and publishes.
//
// It looks only at visible text (not tags, attributes, <style>, <script>
// or comments), and it keeps anything that also appears in the user's own
// messages (the prompt, and the current page when refining), so details
// the owner gave are never touched.
//
// - A text run with a postcode, ZIP code, numbered street address or a
//   suite/unit number the user never gave becomes "Address: add yours".
// - A text run with two or more clock times the user never gave (opening
//   hours such as "Mon–Fri: 8am–6pm") becomes "Hours: add yours"; a single
//   invented time ("order before 12 PM") becomes "(add time)".
// - A copyright year older than the current year is updated.

export const ADDRESS_PLACEHOLDER = "Address: add yours";
export const TIME_PLACEHOLDER = "(add time)";
export const HOURS_PLACEHOLDER = "Hours: add yours";

const STREET_TYPES =
  "Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Drive|Dr|Way|Place|Pl|Court|Ct|Square|Sq|Terrace|Close|Crescent|Parade|High Street";

const ADDRESS_PATTERNS = [
  // UK postcode: EX1 1AA, SW1A 2AA, M1 1AE.
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/g,
  // US state + ZIP: CA 94110, NY 10001-1234.
  /\b[A-Z]{2},? \d{5}(?:-\d{4})?\b/g,
  // Canadian postal code: K1A 0B1.
  /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/g,
  // Numbered street address: 12 Market Street, 221B Baker St.
  // Not a copyright year: "© 2023 Ledger Lane" is a name, not an address.
  new RegExp(
    String.raw`(?<!(?:©|&copy;|&#169;|\(c\)|[Cc]opyright|COPYRIGHT)\s*)\b\d{1,5}[A-Za-z]?,? (?:[A-Z][\w'’-]*\.? ){1,3}(?:${STREET_TYPES})\b\.?`,
    "g",
  ),
  // Suite, unit or floor number: Suite 4, Unit 12B.
  /\b(?:Suite|Unit|Floor)\s+\d+[A-Z]?\b/g,
];

// 9:00, 12:30 pm, 9am, 9 a.m., 17:00. Not ratios inside words or numbers.
const TIME_PATTERN =
  /(?<![\w:./])(?:(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[AaPp]\.?[Mm]\.?)?|(?:1[0-2]|0?[1-9])\s?[AaPp]\.?[Mm]\.?)(?![\w:])/g;

const COPYRIGHT_PATTERN =
  /((?:©|&copy;|&#169;|\(c\)|Copyright)\s*(?:\d{4}\s*(?:[–-]|&ndash;)\s*)?)(\d{4})/gi;

function normalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/[^a-z0-9:]+/g, " ")
    .trim();
}

function normalizeTime(text) {
  const m = /(\d{1,2})(?::(\d{2}))?\s?([ap])?/i.exec(text);
  if (!m) return text;
  let hour = Number(m[1]);
  const minute = m[2] ?? "00";
  const half = m[3]?.toLowerCase();
  if (half === "p" && hour < 12) hour += 12;
  if (half === "a" && hour === 12) hour = 0;
  return `${hour}:${minute}`;
}

function userTimes(source) {
  const times = new Set();
  for (const match of source.matchAll(TIME_PATTERN)) times.add(normalizeTime(match[0]));
  return times;
}

// Apply fn to each visible text run of the document, leaving tags,
// comments and the contents of <style>, <script>, <noscript> and
// <template> untouched.
function mapText(html, fn) {
  const parts = html.split(
    /(<!--[\s\S]*?-->|<(style|script|noscript|template)\b[^>]*>[\s\S]*?<\/\2\s*>|<[^>]*>)/gi,
  );
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    // split() with capture groups interleaves the inner tag-name group;
    // skip it (it is the bare name that follows a captured block).
    if (i % 3 === 2) continue;
    out += i % 3 === 0 && part ? fn(part) : part;
  }
  return out;
}

export function scrubInventedFacts(html, sourceText = "", year = new Date().getUTCFullYear()) {
  const report = { addresses: 0, times: 0, years: 0 };
  if (typeof html !== "string" || !html) return { html, report };
  const source = typeof sourceText === "string" ? sourceText : "";
  const sourceNorm = " " + normalize(source) + " ";
  const allowedTimes = userTimes(source);
  const given = (text) => {
    const n = normalize(text);
    return n !== "" && sourceNorm.includes(" " + n + " ");
  };

  const out = mapText(html, (text) => {
    if (!text.trim()) return text;
    for (const pattern of ADDRESS_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        if (!given(match[0])) {
          report.addresses++;
          const lead = text.match(/^\s*/)[0];
          const tail = text.match(/\s*$/)[0];
          return lead + ADDRESS_PLACEHOLDER + tail;
        }
      }
    }
    const invented = [...text.matchAll(TIME_PATTERN)].filter(
      (m) => !allowedTimes.has(normalizeTime(m[0])),
    ).length;
    if (invented >= 2) {
      report.times += invented;
      const lead = text.match(/^\s*/)[0];
      const tail = text.match(/\s*$/)[0];
      return lead + HOURS_PLACEHOLDER + tail;
    }
    let next = text.replace(TIME_PATTERN, (time) => {
      if (allowedTimes.has(normalizeTime(time))) return time;
      report.times++;
      return TIME_PLACEHOLDER;
    });
    next = next.replace(COPYRIGHT_PATTERN, (all, prefix, found) => {
      if (Number(found) >= year || Number(found) < 1990) return all;
      report.years++;
      return prefix + year;
    });
    return next;
  });
  return { html: out, report };
}

// The text the user supplied in a generation request: every user message
// (the prompt, and the current page when refining). System instructions
// are not the user's facts and are excluded.
export function userSourceText(messages) {
  if (!Array.isArray(messages)) return "";
  return messages
    .filter((m) => m && m.role === "user")
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n")
          : "",
    )
    .join("\n");
}
