// #165 slice-2 ASSETS switch, step 2b (detection expansion, flag off).
// Step 1 split this file out inert; step 2b expands detection to the 10
// Pixabay catalog industries (strong keywords, ambiguity => null),
// slot order for all 12 industries, subject phrases for the 30 Pixabay
// assets, and an ss-guard in singularize(). Expanded detection is
// opt-in only ({ expanded: true }, selected by the validated ASSETS
// option in src/generation.mjs): the default call preserves exact
// legacy bundled-catalog detection, so flag-off prompts and matching
// are unchanged. ASSETS_PHOTOS_ENABLED stays off; switch-on is a
// later founder gate (#165).
// Verbatim extraction of the data-free parts of public/curated-photos.js
// (main 98295316: lines 34-53, 150-294, 383-408, 752-789), so callers that
// only need industry/subject detection or local-image hold/restore do not
// transitively pull the 386 KB curated-photos-data.js bundle. Only
// deviations from verbatim: this header, `export` added to
// curatedAltMatches / attrValue / stripAttributes (resolver-side callers
// in curated-photos.js import them from here after the split), and the
// escapeHtml helper copied verbatim from curated-photos.js (curatedAltMatches
// depends on it; the resolver keeps its own copy for credits/alt writing).
// No imports; no catalog data; no behavior change. The Worker ASSETS
// pre-resolution wiring and data-file deletion are later slices (#165).

// Mirrors MAX_HTML in src/worker.mjs and the 160000 limit in
// src/generation.mjs. The preflight is computed against this cap.
export const MAX_DOCUMENT_CHARS = 160000;
// Kept free after the preflight, for the data-URI prefixes and any
// rounding in the footer. The preflight itself is exact; this is defense.
export const CURATED_SAFETY_CHARS = 1000;
export const DATA_URI_PREFIX = "data:image/webp;base64,";
export const CREDITS_ATTRIBUTE = "data-liveward-credits";

// Slots per industry, in fill priority order (hero first).
export const CURATED_SLOT_ORDER = {
  "dessert-cafe": ["hero", "product-1", "product-2", "product-3"],
  florist: ["hero", "product-1", "product-2"],
  events: ["hero", "product-1", "product-2"],
  hotel: ["hero", "product-1", "product-2"],
  "real-estate": ["hero", "product-1", "product-2"],
  fitness: ["hero", "product-1", "product-2"],
  "beauty-wellness": ["hero", "product-1", "product-2"],
  "home-services": ["hero", "product-1", "product-2"],
  education: ["hero", "product-1", "product-2"],
  professional: ["hero", "product-1", "product-2"],
  retail: ["hero", "product-1", "product-2"],
  "creative-studio": ["hero", "product-1", "product-2"],
};

const INDUSTRY_KEYWORDS = {
  "dessert-cafe":
    /dessert|patisserie|pastry|cake|cupcake|macaron|donut|chocolate|sakura|bakery|caf\u00e9|cafe|coffee|cookie|baked/i,
  florist: /flower|florist|bouquet|floral/i,
  events:
    /\b(wedding (venue|planner|planning|consultant|coordinator)|event planner|events? venue|banquet|party (planner|venue)|celebration venue)\b/i,
  hotel:
    /\b(hotel|motel|bed (and|&) breakfast|b&b|inn|resort|lodging|guest ?house|hostel|extended stay)\b/i,
  "real-estate":
    /\b(real estate|realtor|realty|property management|homes for sale|listing agent)\b/i,
  fitness:
    /\b(gym|fitness|yoga|pilates|crossfit|personal train(er|ing)|workout studio|martial arts|karate|dojo)\b/i,
  "beauty-wellness":
    /\b(salon|spa|barber|massage|nail studio|beauty|wellness|skincare|hair studio)\b/i,
  "home-services":
    /\b(plumber|plumbing|electrician|hvac|handyman|roofing|roofer|landscaping|landscaper|((house|home) cleaning|cleaning (service|company))|home repair|contractor)\b/i,
  education:
    /\b(tutoring|tutor|(elementary|middle|high|private|public|language|music) school|(language|music|tutoring) academy|music lessons?|language class(es)?|learning center|preschool|kindergarten|coding bootcamp)\b/i,
  professional:
    /\b(law firm|lawyer|attorney|legal services|accountant|accounting|bookkeeping|(business|management|financial|marketing) consult(ant|ing)|consulting firm|financial advisor|tax advisor|insurance (agency|agent))\b/i,
  retail:
    /\b((boutique (clothing|gift|jewelry|furniture))|((clothing|gift|jewelry|furniture) boutique)|clothing (store|shop)|retail store|gift shop|bookstore|jewelry store|furniture store)\b/i,
  "creative-studio":
    /\b(photography studio|photographer|graphic design(er)?|art studio|video production|videographer|creative agency)\b/i,
};

// and does not match. A slot with no declared subject (both fields
// empty) makes no specific claim and matches generically; the resolver
// then uses an explicit illustrative-stock alt with the asset's own
// title, and the visible footer discloses every curated photo as
// illustrative stock, never the business's actual product/premises.
export const CURATED_SUBJECT_PHRASES = {
  "dessert-cafe.hero": [
    "coffee croissant",
    "coffee counter croissant wooden",
    "coffee",
    "croissant",
  ],
  "dessert-cafe.product-1": ["cookie", "cookie homemade"],
  "dessert-cafe.product-2": ["cake", "cake chocolate"],
  "dessert-cafe.product-3": ["cupcake", "cupcake strawberry"],
  "florist.hero": [
    "flower shop",
    "flower shop storefront",
    "flower shop vespa",
    "exterior flower shop",
    "florist",
    "flower",
    "shop",
    "vespa",
  ],
  "florist.product-1": [
    "exterior flower shop",
    "exterior shop",
    "shop storefront",
    "flower shop",
    "shop",
    "storefront",
  ],
  "florist.product-2": [
    "bouquet",
    "bouquet flower",
    "bouquet pink",
    "bouquet flower pink",
    "flower",
  ],
  "home-services.hero": ["kitchen plumber tap", "kitchen tap", "plumber"],
  "home-services.product-1": ["electrical electrician panel", "electrical panel", "electrician"],
  "home-services.product-2": ["pipe plumbing tool", "plumbing tool", "pipe tool"],
  "professional.hero": ["bright meeting room", "meeting room"],
  "professional.product-1": ["accounting calculator laptop", "calculator laptop", "accounting"],
  "professional.product-2": ["advisor client document", "advisor client", "client document"],
  "beauty-wellness.hero": ["bright hair salon", "hair salon", "interior salon"],
  "beauty-wellness.product-1": ["candle spa stone towel", "spa towel", "candle stone"],
  "beauty-wellness.product-2": ["cream jar skincare", "cream skincare", "cream jar"],
  "fitness.hero": ["city equipment gym window", "equipment gym", "gym"],
  "fitness.product-1": ["kettlebell row", "kettlebell"],
  "fitness.product-2": ["class fitness group", "fitness group", "fitness"],
  "retail.hero": ["boutique handbag", "handbag"],
  "retail.product-1": ["clothing rack shirt", "clothing rack", "shirt"],
  "retail.product-2": ["basket market woven", "basket market", "basket woven"],
  "real-estate.hero": ["dusk exterior house", "exterior house", "house"],
  "real-estate.product-1": ["interior living room", "living room"],
  "real-estate.product-2": ["island kitchen modern", "island kitchen", "kitchen modern"],
  "creative-studio.hero": ["designer photo studio wall", "designer studio", "photo wall"],
  "creative-studio.product-1": ["paintbrush pot", "paintbrush"],
  "creative-studio.product-2": ["paint painting watercolor", "paint watercolor", "watercolor"],
  "hotel.hero": ["bed hotel room", "hotel room", "hotel"],
  "hotel.product-1": ["hotel lobby lounge", "hotel lobby", "lobby lounge"],
  "hotel.product-2": ["hotel pool sea", "hotel pool", "pool sea"],
  "events.hero": ["event long table venue", "event venue", "long table"],
  "events.product-1": ["aisle ceremony wedding", "aisle wedding", "ceremony wedding"],
  "events.product-2": ["reception table wedding", "reception wedding", "reception table"],
  "education.hero": ["desk student tutor", "student tutor", "tutor"],
  "education.product-1": ["book open study", "book open", "book study"],
  "education.product-2": ["apple book stack", "apple book", "book stack"],
};

// Singularize one word for subject matching: strip a trailing "s" so
// "cookies" matches keyword "cookie" and "croissants" matches
// "croissant". Only strips when the word stays a word afterwards; this
// is a heuristic, not stemming.
function singularize(word) {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

// Generic connector words dropped before phrase matching. Articles,
// prepositions and conjunctions carry no product claim; every other word
// (flavors, colors, materials, scene nouns) is content and must be
// asset-grounded.
const SUBJECT_CONNECTORS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "on",
  "in",
  "at",
  "of",
  "with",
  "for",
  "to",
  "from",
  "by",
]);

// Canonical phrase key for one declared-subject field (data-subject or
// alt, checked independently). Returns "" when the field makes no claim
// (empty or whitespace-only); null when the field makes a claim that
// cannot be parsed — non-empty raw text that tokenizes to no Latin
// words (e.g. a non-Latin label), or a mixed-script claim whose Latin
// fragment would otherwise match on its own ("抹茶 cake" must not pass
// as "cake": the non-Latin words are part of the claim and are not
// asset-grounded). Either is a specific-unknown claim, not a pass.
// Otherwise the sorted content words joined with spaces. Non-ASCII
// punctuation and spacing are ignored like ASCII punctuation; any other
// non-ASCII character (letters, marks, numbers, symbols/emoji) makes
// the claim unparseable rather than silently dropping part of it.
function subjectPhraseKey(text) {
  if (typeof text !== "string") return "";
  if (!text.trim()) return "";
  if (/[^\p{ASCII}\p{P}\p{Z}]/u.test(text)) return null;
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map(singularize)
    .filter((w) => !SUBJECT_CONNECTORS.has(w));
  if (!words.length) return null;
  return [...words].sort().join(" ");
}

// Does one declared-subject field describe the photo this asset holds?
// True when the field makes no claim (empty), or when its normalized
// phrase is exactly one of the asset's allowlisted phrases. False when
// the field names a specific product the photo does not show, when it
// contradicts the asset (a flavor or product word outside the
// allowlist), or when it cannot be parsed (non-Latin, mixed-script or
// empty tokenization): that is a subject mismatch, and the slot must be
// omitted, never filled with the wrong photo under a false label.
// The caller checks data-subject and alt INDEPENDENTLY — a field that
// fails on its own fails the slot, even if the other field would match
// (a subject naming one product with an alt naming another is a
// contradiction, not a match).
export function curatedSubjectMatches(fieldText, asset) {
  const phrases = CURATED_SUBJECT_PHRASES[asset.id] ?? [];
  const key = subjectPhraseKey(fieldText);
  if (key === "") return true;
  if (key === null) return false;
  return phrases.includes(key);
}

// The exact machine-generated alt for a generic match. It is a disclosure,
// not a product claim, so the resolver recognizes this canonical value only
// when it is tied to the same asset. That keeps a generic photo alive across
// the refine strip/re-resolve roundtrip without letting the generated
// prefix/title pass the subject phrase matcher for any other asset. Any
// genuinely changed alt is not canonical and is validated independently
// against the allowlisted phrases below.
export function illustrativeStockAlt(asset) {
  return `Illustrative stock photo: ${asset.title}`;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function curatedAltMatches(fieldText, asset) {
  const canonical = illustrativeStockAlt(asset);
  return (
    fieldText === canonical ||
    fieldText === escapeHtml(canonical) ||
    curatedSubjectMatches(fieldText, asset)
  );
}

// Bundled-catalog industries served while the ASSETS switch is off.
const LEGACY_INDUSTRIES = ["dessert-cafe", "florist"];

export function detectCuratedIndustry(text, options) {
  if (typeof text !== "string" || !text) return null;
  if (options?.expanded !== true) {
    // Exact legacy behavior: first bundled industry that matches, in
    // declaration order, even when the text also names another
    // industry. Expanded keywords must not change flag-off prompts.
    for (const industry of LEGACY_INDUSTRIES)
      if (INDUSTRY_KEYWORDS[industry].test(text)) return industry;
    return null;
  }
  const hits = Object.entries(INDUSTRY_KEYWORDS)
    .filter(([, pattern]) => pattern.test(text))
    .map(([industry]) => industry);
  return hits.length === 1 ? hits[0] : null;
}

export const attrValue = (tag, name) => {
  const match = tag.match(
    new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"),
  );
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : "";
};

// A photo the Worker embedded from its catalog (src/curated-preresolve.mjs):
// { id, industry, slot, title }, or null. The browser has no copy of that
// catalog; the title is the alt text the Worker wrote.
export function pickedPhoto(tag) {
  const id = attrValue(tag, "data-liveward-asset");
  const m = id.match(/^([a-z-]+)\.([a-z0-9-]+)$/);
  if (!m || !attrValue(tag, "src").startsWith(DATA_URI_PREFIX)) return null;
  const title = attrValue(tag, "alt")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
  return { id, industry: m[1], slot: m[2], title };
}

// Remove the named attributes (with any leading whitespace) from an img
// tag. The resolver uses this so a model-emitted src/width/height/srcset
// never survives next to the curated values: in HTML the FIRST occurrence
// of a duplicated attribute wins, so a leftover src="https://..." would
// beat the appended data URI and the slot would show an external image
// (or the illustration fallback) despite the report saying the photo was
// used. The refine strip uses the same helper for src/width/height.
export function stripAttributes(tag, names) {
  let out = tag;
  for (const name of names) {
    out = out.replace(
      new RegExp("\\s+" + name + "\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", "gi"),
      "",
    );
  }
  return out;
}

// Set the alt attribute on an img tag, replacing an existing alt or

// Personal and embedded images never leave the browser during a whole-site
// refinement (LW121 ChatGPT). Before the draft is sent, every embedded
// data: image (img/source src, srcset, video poster, CSS url(data:…))
// gets a tiny numbered placeholder instead; the returned candidate has
// them put back locally. The placeholder is itself a valid embedded SVG, so the
// Worker's repair keeps it, and if a model ever drops or garbles one the
// worst case is a blank image, never a leaked or wrong photo.
export function pictureSourceEdits(html, imgIndex) {
  if (typeof html !== "string" || typeof imgIndex !== "number") return [];
  let open = null;
  for (const m of html.matchAll(/<picture\b[^>]*>/gi)) {
    if (m.index >= imgIndex) break;
    open = m;
  }
  if (!open) return [];
  const openEnd = open.index + open[0].length;
  if (/<\/picture\s*>/i.test(html.slice(openEnd, imgIndex))) return [];
  const close = /<\/picture\s*>/i.exec(html.slice(imgIndex));
  if (!close) return [];
  const blockEnd = imgIndex + close.index;
  const edits = [];
  for (const m of html.slice(openEnd, blockEnd).matchAll(/<source\b[^>]*>/gi)) {
    edits.push({
      index: openEnd + m.index,
      length: m[0].length,
      replacement: "",
    });
  }
  return edits;
}

export const localImagePlaceholder = (n) =>
  "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20id%3D%22liveward-local-" +
  n +
  "%22%2F%3E";

export function holdLocalImages(input) {
  const held = [];
  if (typeof input !== "string" || !input) return { html: input, held };
  const hold = (value) => {
    held.push(value);
    return localImagePlaceholder(held.length);
  };
  // Embedded images also ride in srcset, <source>/<video poster> and CSS
  // url(data:…) (style elements and style attributes). Those bytes used
  // to be sent as written: they could leak a personal photo and blow the
  // 48,000-char refine cap into a silent invalid_input. Hold them too.
  // A srcset containing any data: candidate is held as one whole value —
  // srcset grammar cannot reliably split data URIs (they contain commas),
  // and whole-value hold/restore is exact.
  let html = input.replace(/<(?:img|source|video|input)\b[^>]*>/gi, (tag) => {
    let out = tag;
    for (const name of ["src", "poster", "srcset"]) {
      const value = attrValue(out, name);
      if (!value || !/data:/i.test(value)) continue;
      if (name !== "srcset" && !/^\s*data:/i.test(value)) continue;
      const placeholder = hold(value);
      const bare = stripAttributes(out, [name]);
      const end = bare.endsWith("/>") ? bare.length - 2 : bare.length - 1;
      out = bare.slice(0, end).trimEnd() + ` ${name}="${placeholder}"` + bare.slice(end);
    }
    return out;
  });
  // CSS url(data:…): quoted form may contain spaces/parentheses inside
  // the quotes; unquoted data URIs end at whitespace or the closing paren
  // (base64 never contains either). The placeholder is a valid data URI,
  // so the candidate's CSS stays well-formed until restore.
  html = html.replace(
    /url\(\s*(?:"(data:[^"]*)"|'(data:[^']*)'|(data:[^\s)]+))\s*\)/gi,
    (match, doubleQuoted, singleQuoted, bare) => {
      const value = doubleQuoted ?? singleQuoted ?? bare;
      if (!value) return match;
      return `url("${hold(value)}")`;
    },
  );
  return { html, held };
}

export function restoreLocalImages(input, held) {
  if (typeof input !== "string" || !held?.length) return input;
  let html = input;
  // Highest number first, so placeholder 1 never matches inside 10.
  for (let n = held.length; n >= 1; n--)
    html = html.split(localImagePlaceholder(n)).join(held[n - 1]);
  return html;
}
