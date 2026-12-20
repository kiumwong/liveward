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
// - Schedules are checked per entry (a day/time pair, a range, or a claim
//   such as "seven days" or "daily"). An entry the user's own text does not
//   support becomes "Hours: add yours"; supported entries are kept, and
//   adjacent unsupported entries collapse into one placeholder.
// - A delivery, shipping or same-day sentence the user never mentioned
//   becomes "Delivery: add your details".
// - A phone number or email address the user never gave becomes a plain
//   labelled placeholder, and a tel: or mailto: link to one is neutralised.

export const ADDRESS_PLACEHOLDER = "Address: add yours";
export const TIME_PLACEHOLDER = "(add time)";
export const HOURS_PLACEHOLDER = "Hours: add yours";
export const DELIVERY_PLACEHOLDER = "Delivery: add your details";
export const PHONE_PLACEHOLDER = "Phone: add yours";
export const EMAIL_PLACEHOLDER = "Email: add yours";
const PHONE_TOKEN = "(add phone)";
const EMAIL_TOKEN = "(add email)";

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

const DAY_WORD =
  "(?:mon(?:day)?s?|tue(?:s|sday)?s?|wed(?:nesday)?s?|thu(?:r|rs|rsday)?s?|fri(?:day)?s?|sat(?:urday)?s?|sun(?:day)?s?)";
const DAY_RE = new RegExp(String.raw`\b${DAY_WORD}\b`, "gi");
const DAY_RANGE_RE = new RegExp(
  String.raw`\b(${DAY_WORD})\s*(?:[–—-]|to|through|thru|until)\s*(${DAY_WORD})\b`,
  "gi",
);
const ALL_DAYS_RE = /\b(?:daily|every\s?day|seven days|7 days(?: a week)?|all week|7\/7)\b/i;
const WEEKDAYS_RE = /\bweekdays\b/i;
const WEEKENDS_RE = /\bweekends?\b/i;
// An entry that talks about opening or closing is a schedule claim even
// without a time. Prose such as "We bake daily." is not.
const CLAIM_RE = /\b(?:open\w*|closed|hours?)\b/i;
const DELIVERY_RE =
  /\b(?:deliver(?:y|ies|s|ed|ing)?|shipping|ships?|same[- ]day|next[- ]day|courier)\b/i;
// Explicit dialing prefixes must stay attached even after a label colon.
const PHONE_RE =
  /(?<![\w$@./+-])(?:\+|00)\(?\d[\d\s().\u2010\u2011-]{5,}\d(?![\w@])|(?<![\w$@./:+-])\(?\d[\d\s().\u2010\u2011-]{5,}\d(?![\w@])/g;
const SOURCE_PHONE_RE =
  /(?<![\w$@./+-])\+?\(?\d[\d \t().-]{5,}\d(?![\w@])(?:(?:;ext=|[ \t]+(?:ext(?:ension)?\.?|x)[ \t]*[:=]?[ \t]*)\d{1,8}(?!\d))?/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const dayIndex = (word) =>
  ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(word.slice(0, 3).toLowerCase());

function daysOf(text) {
  const days = new Set();
  const add = (i) => i >= 0 && days.add(i);
  for (const m of text.matchAll(DAY_RANGE_RE)) {
    let from = dayIndex(m[1]);
    const to = dayIndex(m[2]);
    if (from < 0 || to < 0) continue;
    for (let n = 0; n < 7; n++) {
      add(from);
      if (from === to) break;
      from = (from + 1) % 7;
    }
  }
  for (const m of text.matchAll(DAY_RE)) add(dayIndex(m[0]));
  if (ALL_DAYS_RE.test(text)) for (let i = 0; i < 7; i++) days.add(i);
  if (WEEKDAYS_RE.test(text)) for (let i = 0; i < 5; i++) days.add(i);
  if (WEEKENDS_RE.test(text)) {
    days.add(5);
    days.add(6);
  }
  return days;
}

const digitsOf = (text) => String(text).replace(/\D/g, "");
// Explicit destinations require one complete source phone token, not a
// digit substring of a different country number or multiple source facts.
// The only inferred country prefix remains +1 for a standalone, plausible
// ten-digit North American local number. Unprefixed output retains legacy
// suffix matching; this is not a general international number validator.
const explicitPhone = (number) => /^\s*(?:\+|00)/.test(number);
// Normalize only horizontal presentation separators; never merge source
// lines. Ordinary hyphen/nonbreaking hyphen are equivalent, not a range dash.
const phoneSpacing = (text) =>
  text
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/[\u2010\u2011]/g, "-");
const phoneIdentity = (number, source = false) => {
  const value = phoneSpacing(number).trim();
  // URI extension must be exact. A source may also spell it out adjacent to
  // the number; the visible/link destination never inherits unrelated digits.
  const match = source
    ? /^(\+?\(?\d[\d \t().-]*\d)(?:(?:;ext=|[ \t]+(?:ext(?:ension)?\.?|x)[ \t]*[:=]?[ \t]*)(\d{1,8}))?$/i.exec(
        value,
      )
    : /^(\+?\(?\d[\d \t().-]*\d)(?:;ext=(\d{1,8}))?$/i.exec(value);
  if (!match) return null;
  const digits = digitsOf(match[1]);
  const full = value.startsWith("00") ? digits.slice(2) : digits;
  return full.length >= 7 && full.length <= 15 ? { full, extension: match[2] ?? "" } : null;
};
const extensionKey = (full, extension) => (extension ? full + ";ext=" + extension : full);

function sourcePhones(source) {
  const exact = new Set();
  const northAmericanLocal = new Set();
  const add = (number) => {
    const identity = phoneIdentity(number, true);
    if (identity === null) return;
    const { full, extension } = identity;
    exact.add(full);
    if (extension) exact.add(extensionKey(full, extension));
    if (!explicitPhone(number) && /^[2-9]\d{2}[2-9]\d{6}$/.test(full)) {
      northAmericanLocal.add(full);
      if (extension) northAmericanLocal.add(extensionKey(full, extension));
    }
  };
  // An adjacent parenthesized time range is a separate source fact, never
  // part of a phone. Keep (0), (415), etc. untouched.
  const normalized = phoneSpacing(source).replace(
    /\([ \t]*\d{1,2}(?::\d{2})?[ \t]*(?:am|pm)?[ \t]*[-–—][ \t]*\d{1,2}(?::\d{2})?[ \t]*(?:am|pm)?[ \t]*\)/gi,
    ";",
  );
  for (const match of normalized.matchAll(SOURCE_PHONE_RE)) add(match[0]);
  // Refinement includes the previously supplied HTML. Preserve a complete
  // percent-encoded tel: target as well as visible/ordinary source numbers.
  for (const match of source.matchAll(/\bhref\s*=\s*(["'])tel:([^"']*)\1/gi)) {
    const decoded = safeDecode(match[2].split("?")[0]);
    if (decoded !== null) add(decoded);
  }
  return { exact, northAmericanLocal };
}
const phoneGiven = (number, sourceDigits, phones) => {
  const digits = digitsOf(number);
  if (digits === "") return false;
  if (explicitPhone(number)) {
    const identity = phoneIdentity(number);
    if (identity === null) return false;
    const { full, extension } = identity;
    if (phones.exact.has(extensionKey(full, extension))) return true;
    return (
      full.length === 11 &&
      full.startsWith("1") &&
      phones.northAmericanLocal.has(extensionKey(full.slice(1), extension))
    );
  }
  return sourceDigits.includes(digits.length > 10 ? digits.slice(-10) : digits);
};
const isPhone = (token) => {
  const digits = digitsOf(token);
  if (digits.length < 7 || digits.length > 15) return false;
  if (/^\d{4}\s*[–—-]\s*\d{4}$/.test(token.trim())) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(token.trim())) return false;
  return true;
};

// Splits a text run into schedule entries: on ";", line breaks, " | ", at a
// sentence end (not inside "9 a.m."), and on a comma that is followed by a
// day name or by "open"/"closed" ("Mon 9am, Tue 8am", "Mon–Fri 9–5, closed Sun").
// The separators are kept, at the odd indexes of the result.
function splitEntries(text) {
  return text.split(
    new RegExp(
      String.raw`(;|\n|\s[|•·]\s|,(?=\s*(?:${DAY_WORD}|open|closed)\b)|(?<!\b[ap]\.m)(?<=[.!?])\s+)`,
      "i",
    ),
  );
}

// Which days the user's text opens, closes, and which day/time pairs it gives.
function scheduleFacts(source) {
  const text = source
    .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "\n");
  const pairs = new Set();
  const openDays = new Set();
  const closedDays = new Set();
  const parts = splitEntries(text);
  for (let i = 0; i < parts.length; i += 2) {
    const entry = parts[i] ?? "";
    const days = daysOf(entry);
    if (!days.size) continue;
    if (/\bclosed\b/i.test(entry)) {
      for (const d of days) closedDays.add(d);
      continue;
    }
    const times = [...entry.matchAll(TIME_PATTERN)].map((m) => normalizeTime(m[0]));
    for (const d of days) {
      openDays.add(d);
      for (const t of times) pairs.add(d + ":" + t);
    }
  }
  return { pairs, openDays, closedDays };
}

// Delivery the user's text actually offers: a mention that is not negated
// ("no delivery", "pickup only"), and the specific terms it names.
const NEGATED_DELIVERY_RE =
  /\b(?:no|without|not|never|don'?t|doesn'?t|do not|does not|can'?t|cannot)\b[^.;\n]{0,25}\b(?:deliver\w*|ship\w*|courier)\b|\b(?:pick-?up|collection|in[- ]store|walk-?in)s?\s+only\b/gi;
const DELIVERY_TERMS = [
  ["same-day", /\bsame[- ]day\b/i],
  ["next-day", /\bnext[- ]day\b/i],
  ["shipping", /\b(?:ship\w*|courier)\b/i],
  ["free", /\bfree\s+(?:local\s+)?(?:deliver\w*|ship\w*)\b/i],
  ["express", /\b(?:express|overnight|nationwide|worldwide|international)\b/i],
];
function deliveryFacts(source) {
  const positive = source.replace(NEGATED_DELIVERY_RE, " ");
  return {
    offered: DELIVERY_RE.test(positive),
    terms: new Set(DELIVERY_TERMS.filter(([, re]) => re.test(positive)).map(([name]) => name)),
  };
}
const deliverySupported = (sentence, facts) =>
  facts.offered &&
  DELIVERY_TERMS.every(([name, re]) => !re.test(sentence) || facts.terms.has(name));

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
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
  const report = { addresses: 0, times: 0, years: 0, contact: 0, claims: 0 };
  if (typeof html !== "string" || !html) return { html, report };
  const raw = typeof sourceText === "string" ? sourceText : "";
  // Placeholders we wrote on an earlier turn are not user facts.
  const source = raw.split(DELIVERY_PLACEHOLDER).join("").split(HOURS_PLACEHOLDER).join("");
  const sourceNorm = " " + normalize(source) + " ";
  const sourceLower = source.toLowerCase();
  const sourceDigits = digitsOf(source);
  const phones = sourcePhones(source);
  const allowedTimes = userTimes(source);
  const schedule = scheduleFacts(source);
  const delivery = deliveryFacts(source);
  const sourceHasSchedule =
    schedule.openDays.size > 0 || schedule.closedDays.size > 0 || allowedTimes.size > 0;
  const given = (text) => {
    const n = normalize(text);
    return n !== "" && sourceNorm.includes(" " + n + " ");
  };
  const edges = (text) => [text.match(/^\s*/)[0], text.match(/\s*$/)[0]];
  const inventedTimes = (text) =>
    [...text.matchAll(TIME_PATTERN)].filter((m) => !allowedTimes.has(normalizeTime(m[0]))).length;

  // One schedule entry: keep it if the user's text supports it. Days are
  // checked against the days and day/time pairs the user gave, and a day the
  // user closed can't become an opening.
  function scrubEntry(entry) {
    const found = [...entry.matchAll(TIME_PATTERN)].map((m) => normalizeTime(m[0]));
    const days = daysOf(entry);
    const closedEntry = /\bclosed\b/i.test(entry);
    const claim = CLAIM_RE.test(entry);
    const scheduleLike = found.length > 0 || claim || DAY_RANGE_RE.test(entry);
    DAY_RANGE_RE.lastIndex = 0;
    if (!scheduleLike) return { text: entry, changed: false };
    const invented = inventedTimes(entry);
    let unsupported = false;
    if (days.size) {
      for (const d of days) {
        if (closedEntry) {
          if (!schedule.closedDays.has(d)) unsupported = true;
        } else if (schedule.closedDays.has(d) && !schedule.openDays.has(d)) {
          unsupported = true;
        } else if (found.length) {
          if (found.some((t) => !schedule.pairs.has(d + ":" + t))) unsupported = true;
        } else if (!schedule.openDays.has(d)) {
          unsupported = true;
        }
      }
    } else if (invented) {
      unsupported = true;
    } else if (claim && !/hours\s*:/i.test(entry) && !sourceHasSchedule) {
      unsupported = true;
    }
    if (!unsupported) return { text: entry, changed: false };
    // A lone invented time in plain copy ("order before 12 PM") is marked in place.
    if (invented === 1 && found.length === 1 && days.size === 0 && !claim) {
      report.times++;
      return { text: entry.replace(TIME_PATTERN, TIME_PLACEHOLDER), changed: true, token: true };
    }
    if (invented) report.times += invented;
    else report.claims++;
    const [lead, tail] = edges(entry);
    return { text: lead + HOURS_PLACEHOLDER + tail, changed: true };
  }

  function scrubSchedule(text) {
    const parts = splitEntries(text);
    let out = "";
    let lastWasPlaceholder = false;
    let pendingSep = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i] ?? "";
      if (i % 2 === 1) {
        pendingSep = part;
        continue;
      }
      const res = scrubEntry(part);
      const placeholder = res.changed && !res.token;
      if (placeholder && lastWasPlaceholder) {
        pendingSep = "";
        continue;
      }
      out += pendingSep + res.text;
      pendingSep = "";
      lastWasPlaceholder = placeholder;
    }
    return out + pendingSep;
  }

  const out = mapText(html, (text) => {
    if (!text.trim()) return text;
    for (const pattern of ADDRESS_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        if (!given(match[0])) {
          report.addresses++;
          const [lead, tail] = edges(text);
          return lead + ADDRESS_PLACEHOLDER + tail;
        }
      }
    }
    let next = text;
    // Contact details the user never gave.
    const whole = next.trim();
    next = next.replace(EMAIL_RE, (email) => {
      if (sourceLower.includes(email.toLowerCase())) return email;
      report.contact++;
      return email === whole ? EMAIL_PLACEHOLDER : EMAIL_TOKEN;
    });
    next = next.replace(PHONE_RE, (phone) => {
      if (!isPhone(phone) || phoneGiven(phone, sourceDigits, phones)) return phone;
      report.contact++;
      return phone === whole ? PHONE_PLACEHOLDER : PHONE_TOKEN;
    });
    // Delivery, shipping and same-day claims the user never mentioned.
    if (DELIVERY_RE.test(next)) {
      next = next
        .split(/((?<=[.!?])\s+)/)
        .map((sentence, i) => {
          if (i % 2 === 1 || !DELIVERY_RE.test(sentence) || deliverySupported(sentence, delivery))
            return sentence;
          report.claims++;
          const [lead, tail] = edges(sentence);
          const punctuation = /[.!?]\s*$/.test(sentence) ? "." : "";
          return lead + DELIVERY_PLACEHOLDER + punctuation + tail.replace(/^[.!?]/, "");
        })
        .join("");
    }
    // Opening hours and other schedule claims.
    next = scrubSchedule(next);
    next = next.replace(COPYRIGHT_PATTERN, (all, prefix, found) => {
      if (Number(found) >= year || Number(found) < 1990) return all;
      report.years++;
      return prefix + year;
    });
    return next;
  });
  // A tel: or mailto: link to a number or address the user never gave.
  const linked = out.replace(
    /(\bhref\s*=\s*)(["'])(tel|mailto):([^"']*)\2/gi,
    (all, attr, quote, scheme, value) => {
      const decoded = safeDecode(value.split("?")[0]);
      const target = decoded === null ? null : decoded.trim();
      // A malformed link target is neutralised, not allowed to throw.
      const ok =
        target !== null &&
        (scheme.toLowerCase() === "tel"
          ? phoneGiven(target, sourceDigits, phones)
          : sourceLower.includes(target.toLowerCase()));
      if (ok || target === "") return all;
      report.contact++;
      return attr + quote + "#" + quote;
    },
  );
  return { html: linked, report };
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
