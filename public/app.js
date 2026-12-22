import { previewDocument, embedArtwork, repairDocument, repairSummary } from "/design.js";
import { analyzeProjection } from "/reference-visual.js";
import { STARTER_PREVIEWS } from "/starter-previews.js";
import { FEATURE_LABELS, LIBRARY_FEATURES } from "/feature-labels.js";
import { MAX_LIBRARY_FEATURES, tooClose } from "/feature-labels.js";
import { holdLocalImages, restoreLocalImages, stripCuratedPhotos } from "/curated-photos.js";
import * as editor from "/section-editor.js";
import { listCuratedPhotos, swapCuratedPhoto, replaceWithUpload } from "/photo-swap.js";
import { createPublicAuthClient, mountPublicAccount } from "/studio-public-auth.js";
const $ = (id) => document.getElementById(id);
const SAMPLE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunday Studio</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#2c352e;font:16px/1.6 Georgia,serif}nav{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5d8cd}main{padding:12% 7%;max-width:900px}h1{font-size:clamp(42px,8vw,88px);letter-spacing:-.06em;line-height:1;margin:20px 0}p{max-width:500px;color:#526052}small{font-family:system-ui;letter-spacing:.18em;text-transform:uppercase}.tag{display:inline-block;background:#c9d8b3;padding:12px 20px;border-radius:40px;color:#2c352e;font-family:system-ui}footer{padding:28px 7%;border-top:1px solid #d5d8cd}</style></head><body><nav><strong>Sunday Studio</strong><small>Design with intention</small></nav><main><small>Independent creative studio</small><h1>Make room for beautiful things.</h1><p>Thoughtful digital experiences for brands, people and ideas that deserve to be seen.</p><span class="tag">Explore our work</span><figure style="margin:48px 0 0"><img src="liveward-asset:botanical" alt="Original botanical illustration" style="display:block;width:100%;border-radius:4px"></figure></main><footer>Sunday Studio · A sample website</footer></body></html>';
const BLANK_DOC =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Untitled</title></head><body></body></html>';
// The twelve R8.2 starter prompts (PR #66 head 6ecbac92). `{name}` is replaced
// with the user's business name. Gallery thumbnails come from the pinned R8.2
// artifact (public/starter-previews.js, extracted verbatim from the R8.2
// prototype's `starterPreviews`); they are illustrated concept thumbnails,
// not photographs of the example businesses. Keywords drive the deterministic
// clarification heuristic — no inference is involved.
const STARTERS = [
  {
    type: "Restaurants & cafés",
    example: "Crumb & Craft",
    headline: "A café worth visiting",
    note: "Warm editorial · menu & location",
    prompt:
      "Create a warm, premium website for {name}, an independent caf\u00e9 and bakery. Palette: cream background, espresso brown text, terracotta accent. Headings in Fraunces. Hero with a Visit us button and a large coffee photo. Sections: signature drinks and pastries as a two-column menu with prices, a bakery photo gallery, our story, opening hours with the address, and a closing visit-us band. Never invent reviews or awards. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "cafe",
      "café",
      "coffee",
      "bakery",
      "restaurant",
      "food",
      "menu",
      "pizza",
      "brunch",
      "diner",
      "bistro",
      "barista",
      "pastry",
    ],
  },
  {
    type: "Design & portfolios",
    example: "Studio North",
    headline: "A portfolio that stands out",
    note: "Minimal editorial · selected work",
    prompt:
      "Create a sophisticated portfolio for {name}, an independent creative studio. Palette: off-white, near-black and one muted accent. Headings in Syne, set large. Hero with a one-line positioning statement, a View work button and a wide image. Sections: three selected projects with short context, services, a numbered process, about the studio, and a contact band with email and phone. Do not invent clients, results or awards. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "portfolio",
      "studio",
      "designer",
      "photograph",
      "artist",
      "creative",
      "agency",
      "illustrat",
      "freelance",
    ],
  },
  {
    type: "Local services",
    example: "Evergreen",
    headline: "A trusted local business",
    note: "Clean & approachable · service leads",
    prompt:
      "Create a trustworthy local-service website for {name}. Palette: white, deep green and a warm yellow accent. Headings in Space Grotesk. Hero with the main service promise, a Request a quote button, three quick facts and a photo. Sections: services grid, service areas, a three-step process, upfront pricing or what affects the price, FAQs, hours and contact. Write for mobile visitors who need answers fast. Do not invent testimonials or ratings. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "plumb",
      "electric",
      "cleaning",
      "handyman",
      "repair",
      "landscap",
      "moving",
      "contractor",
      "service",
      "home care",
      "roof",
    ],
  },
  {
    type: "Beauty & wellness",
    example: "Stillwater",
    headline: "A calm wellness destination",
    note: "Soft luxury · treatments & bookings",
    prompt:
      "Create a serene beauty and wellness website for {name}. Palette: warm ivory, muted rose and deep plum text. Headings in Instrument Serif with one italic accent. Calm centered hero with a Book an appointment button. Sections: treatments with durations and prices, the practitioner, what to expect at a first visit, opening hours and contact. Avoid health claims and invented testimonials. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "salon",
      "spa",
      "beauty",
      "wellness",
      "massage",
      "nail",
      "hair",
      "skincare",
      "yoga",
      "meditat",
      "therap",
    ],
  },
  {
    type: "Fitness & studios",
    example: "Form Studio",
    headline: "A studio that moves people",
    note: "Bold modern · classes & schedules",
    prompt:
      "Create an energetic fitness studio website for {name}. Palette: near-black background, white text and a bright lime accent. Headings in Anton, uppercase. Hero with a Book a free class button and a bold one-line promise. Sections: class types, a weekly schedule table, coaches, membership options, first-visit FAQs and contact. Do not invent results or qualifications. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "gym",
      "fitness",
      "yoga studio",
      "pilates",
      "crossfit",
      "workout",
      "training",
      "dance studio",
      "martial",
    ],
  },
  {
    type: "Retail & boutiques",
    example: "Field & Found",
    headline: "A boutique with personality",
    note: "Product-led · curated collections",
    prompt:
      "Create a refined boutique retail website for {name}. Palette: warm neutrals with a deep olive accent. Headings in DM Serif Display. Seasonal hero with a Visit the shop button. Sections: curated collections, three featured products with short descriptions, the brand story, store hours and location. Treat online checkout as coming soon. Do not invent stock or prices the owner did not give. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "boutique",
      "shop",
      "store",
      "retail",
      "clothing",
      "fashion",
      "jewelry",
      "gift shop",
      "market",
    ],
  },
  {
    type: "Florists",
    example: "Petal House",
    headline: "Flowers for every occasion",
    note: "Botanical · arrangements & inquiries",
    prompt:
      "Create a beautiful floral studio website for {name}. Palette: blush, cream and deep green. Headings in DM Serif Display. Hero with an Order flowers button and a large shop photo. Sections: seasonal arrangements gallery, occasions (weddings, events, everyday), how custom orders work, delivery and pickup, FAQs and contact. Do not invent prices or availability. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: ["florist", "flower", "bouquet", "floral", "wedding flowers", "arrangement"],
  },
  {
    type: "Professional services",
    example: "Oak Advisory",
    headline: "Professional services, made clear",
    note: "Confident · expertise & consultations",
    prompt:
      "Create a polished professional-services website for {name}. Palette: ivory, navy and a deep green accent. Headings in Newsreader with one italic accent. Hero stating who we help, with a Book a consultation button. Sections: services as a numbered list, how we work, fees or engagement options, the team, FAQs and a contact band. Do not invent credentials, clients or outcomes. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "consult",
      "account",
      "lawyer",
      "legal",
      "advisor",
      "coaching",
      "accounting",
      "tax",
      "financial",
      "professional service",
    ],
  },
  {
    type: "Real estate",
    example: "Haven Homes",
    headline: "Find a place to call home",
    note: "Architectural · listings & inquiries",
    prompt:
      "Create an elegant real estate website for {name}. Palette: warm stone, charcoal and a brass accent. Headings in Bodoni Moda. Hero naming the area served, with a Book a valuation button and a home photo. Sections: three featured homes marked as examples, neighborhoods, buying and selling services, the agent, and contact. Never invent current listings, prices or sales figures. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "real estate",
      "realtor",
      "property",
      "homes for sale",
      "apartment",
      "broker",
      "listing",
    ],
  },
  {
    type: "Hotels & hospitality",
    example: "Harbor House",
    headline: "A memorable stay",
    note: "Immersive · rooms & local experiences",
    prompt:
      "Create an inviting boutique hotel website for {name}. Palette: sand, white and coastal blue. Headings in Cormorant Garamond with one italic accent. Atmospheric hero with a Check availability button and a large photo. Sections: room types with key details, amenities, things to do nearby, location and check-in information, FAQs and contact. Do not invent reviews, awards or rates. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "hotel",
      "hostel",
      "bnb",
      "bed and breakfast",
      "inn",
      "lodging",
      "stay",
      "resort",
      "guesthouse",
    ],
  },
  {
    type: "Events & weddings",
    example: "Gather Studio",
    headline: "Celebrate something special",
    note: "Romantic editorial · events & inquiries",
    prompt:
      "Create a romantic events and wedding planning website for {name}. Palette: champagne, blush and deep plum. Headings in Cormorant Garamond with one italic accent. Emotional hero with a Plan your event button. Sections: planning services, an inspiration gallery, a four-step planning process, about the planner, FAQs and a consultation band. Do not invent past clients or quotes. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: ["wedding", "event", "party", "celebrat", "planner", "venue", "cater"],
  },
  {
    type: "Education & tutoring",
    example: "Bright Path",
    headline: "Make learning feel achievable",
    note: "Bright & accessible · programs & enrollment",
    prompt:
      "Create a welcoming education and tutoring website for {name}. Palette: white, deep blue and a sunny yellow accent. Headings in Plus Jakarta Sans. Hero with a clear learning promise and a Book a free assessment button. Sections: programs by subject or age, the teaching approach, tutors, how enrollment works, FAQs and contact. Do not invent student results. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
    keywords: [
      "tutor",
      "school",
      "education",
      "learn",
      "course",
      "teach",
      "class",
      "student",
      "academy",
      "lesson",
    ],
  },
];
// Read-only palette presets shown in the Design tab (theme editing is #68).
const PALETTES = [
  ["Matcha", "#f6f0e4", "#344b34", "#71865d"],
  ["Minimal", "#fafaf7", "#242424", "#777777"],
  ["Ocean", "#eff5f7", "#173c52", "#397a95"],
  ["Terracotta", "#fff3e8", "#733f2d", "#b76e50"],
  ["Midnight", "#202722", "#f2e9d6", "#adc69d"],
];
const CLARIFY_MIN_LENGTH = 40;
// V0.5.2 publish boundary (#124): review/publish is temporarily unavailable
// in this frontend-only slice. Every state transition and handler must keep
// it disabled — generation, refine, sample/import, candidate Apply/Discard,
// undo/reopen and busy reset included. The legacy publish code below stays
// dormant for V0.6 (#78); nothing here may dispatch publish/unpublish.
const PUBLISHING_AVAILABLE = false;
const PUBLISHING_UNAVAILABLE_COPY =
  "Publishing isn't available yet — this is a temporary workspace for this session only.";
function enforcePublishBoundary() {
  if (PUBLISHING_AVAILABLE) return;
  for (const id of ["reviewButton", "flowReview", "publish", "publishConfirm"]) {
    const el = $(id);
    if (!el) continue;
    el.disabled = true;
    el.setAttribute("aria-disabled", "true");
    el.title = PUBLISHING_UNAVAILABLE_COPY;
  }
  $("publishDialog").hidden = true;
  $("reviewStage").hidden = true;
  pinnedPublish = null;
}
function publishBoundaryBlocked() {
  enforcePublishBoundary();
  status(PUBLISHING_UNAVAILABLE_COPY);
  return true;
}
let html = embedArtwork(SAMPLE),
  busy = false;
let references = [];
// Section editor (#117 item 11): open only after an editable-sections
// generation, and only while the draft is exactly what it produced.
let sectionEditingAvailable = false;
let sectionRefineAvailable = false;
let sectionDraft = null; // { revision, sections, html }
let selectedSection = null;
let pendingSection = null; // { revision, sections, html } awaiting Apply
let sectionNotice = ""; // why the editor just closed, appended to the next status
let sectionNoticeAt = 0;
const SECTION_NOTICE_MS = 120000; // long enough for a generation to finish
let sectionProblemShown = false;
// Websites that could not be analyzed. They stay visible in the reference
// list (with the failure reason) until dismissed or added successfully, so a
// failed add is not lost after the transient status line changes.
let failedReferences = [];
// Feature Library picks (catalog ids), used with or without a reference site.
let libraryPicks = [];
// At most one failed entry per attempted page (the 3-reference cap bounds
// the list); the generation shortfall is capped so a long failure reason
// cannot blow up the generation message.
const MAX_FAILED_REFERENCES = 3;
const SHORTFALL_MAX_LENGTH = 500;
const SHORTFALL_MESSAGE_MAX_LENGTH = 120;
// Four-state model (#59 owns the UI distinction; #60 owns storage). All four
// states are in-memory/session-only in this slice.
// 1. Pending field buffer: text typed but not yet saved as a working input.
// 2. Saved project working inputs: savedBrief / business name / references.
// 3. Committed site draft revision: html + draftRevision (+ history).
// 4. Published immutable revision: liveRevision / liveUrl / livePublishedAt.
let savedBrief = "";
// draftRevision is the history cursor (what the editor shows). revisionSeq is
// the monotonic per-project counter that mints committed revision IDs; it only
// ever increases, so undo + a new edit can never reuse a published revision
// ID with different HTML.
let draftRevision = 0;
let revisionSeq = 0;
let draftHistory = [];
let draftFuture = [];
let liveRevision = null;
let liveUrl = "";
let livePublishedAt = "";
// Confirmed releases, oldest first. A publish always creates a NEW public
// URL; earlier releases stay live at their own links until removed. This
// list is the session's record of them.
let publishedReleases = [];
let candidate = null;
let lastGoodHtml = html;
let committedHtml = html;
// Raw uncommitted code-editor text (null = no pending edit). Typing never
// mutates the committed document; the pending buffer is previewed only, and
// lastGood is never marked from it.
let pendingCode = null;
let pendingStarter = -1;
// Monotonic fencing counter for async mutations: a result that arrives after
// the user switched projects (or a newer operation started) is discarded
// instead of being committed into the wrong project.
let operationSeq = 0;
// Two-step destructive confirmation for project deletion (project id or null).
let deleteArmedId = null;
// Two-step destructive confirmation for release removal (release id or null).
let unpublishArmedId = null;
let clarificationFor = "";
let clarificationDismissedFor = "";
let lastSubmittedInstruction = "";
let pinnedPublish = null;
// Publish outcomes the server never confirmed, by revision: the release may
// or may not have been created. Any entry blocks publishing for the whole
// project until the outcome is known — there is no endpoint to confirm it in
// this slice, and a newer revision does not lift the block. Keyed by
// revision so the dialog can name the unresolved one. Stored per project.
let unknownPublishes = {};
function markUnknownPublish(projectId, revision) {
  const at = new Date().toISOString();
  if (projectId === currentProjectId) unknownPublishes[revision] = at;
  const stored = projects.find((p) => p.id === projectId);
  if (stored) {
    stored.unknownPublishes = stored.unknownPublishes ?? {};
    stored.unknownPublishes[revision] = at;
  }
}
// Any unresolved publish outcome blocks publishing for the WHOLE project,
// not just the revision that failed: a newer revision could be a second
// release of the same site, and this session cannot tell whether the first
// one exists. Deterministic editing stays available. The block is
// session-only by design — neither a reload nor a fresh revision is
// reconciliation; durable publish recovery belongs to #62.
function hasUnknownPublish() {
  return Object.keys(unknownPublishes).length > 0;
}
function firstUnknownPublishRevision() {
  const revisions = Object.keys(unknownPublishes)
    .map(Number)
    .sort((a, b) => a - b);
  return revisions.length ? revisions[0] : null;
}
// A publish is confirmed only when the worker's acknowledgment matches
// the current API's contract exactly: terminal status 201 plus {id, url},
// where the id is the canonical release ID the worker mints with
// crypto.randomUUID() (lowercase, version-4) and the URL is that same
// release at /s/<id> on the exact expected origin — no credentials, query
// or fragment. A canonical body on any other successful status (200, 202,
// ...) is not the documented terminal acknowledgment, so api() and
// readProgress() preserve the successful status for this check instead of
// discarding it. The expected origin comes from trusted configuration,
// never from the returned URL: the API is same-origin (api() fetches
// "/api/..." and the worker builds the release URL from the request
// origin), so today it is the Studio page origin. A future separately
// configured public origin (#62) is supplied through
// RELEASE_ACKNOWLEDGMENT as one exact origin together with its path shape
// and ID pattern — the three swap as a unit, never the origin alone, so a
// #62-shaped acknowledgment cannot half-confirm under today's contract.
// Production origins are HTTPS; plain HTTP is accepted only for the
// explicitly local fixture (loopback), where the browser tests run. Any
// other success-shaped response (an undocumented status, missing fields,
// a non-canonical ID, a link for a different release, or a valid ID on a
// foreign host or alternate port) is an unknown outcome, not a confirmed
// release and not a safe resend.
const RELEASE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RELEASE_ACKNOWLEDGMENT = {
  origin: null,
  path: (id) => "/s/" + id,
  idPattern: RELEASE_ID_PATTERN,
};
function normalizeOrigin(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      return url.origin;
    return null;
  } catch {
    return null;
  }
}
function expectedReleaseOrigin() {
  return normalizeOrigin(RELEASE_ACKNOWLEDGMENT.origin ?? globalThis.location?.origin);
}
function isConfirmedPublish(result, expectedOrigin = expectedReleaseOrigin()) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  if (result.status !== 201) return false;
  if (typeof result.id !== "string" || !RELEASE_ACKNOWLEDGMENT.idPattern.test(result.id))
    return false;
  if (typeof result.url !== "string") return false;
  const expected = normalizeOrigin(expectedOrigin);
  if (!expected) return false;
  let url;
  try {
    url = new URL(result.url);
  } catch {
    return false;
  }
  return (
    url.origin === expected &&
    !url.username &&
    !url.password &&
    url.pathname === RELEASE_ACKNOWLEDGMENT.path(result.id) &&
    !url.search &&
    !url.hash
  );
}
// Removal is confirmed only by its documented terminal acknowledgment:
// status 200 plus an explicit {removed: true}. The same body on another
// successful status, or an empty 204, proves nothing about the DELETE.
function isConfirmedRemoval(result) {
  return Boolean(
    result &&
      typeof result === "object" &&
      !Array.isArray(result) &&
      result.status === 200 &&
      result.removed === true,
  );
}
// A mutation failure is a known pre-write rejection only when it is one of
// the exact envelopes the worker handler answers before writing anything
// (verified against src/worker.mjs handle()):
// - publish: 401 auth and 400 invalid/oversized JSON, invalid request, or
//   invalid HTML, each exactly {error: <handler message>}; 422 exactly
//   {error, code: "quality_gate", quality: <repair report>}. Publish has
//   no 403 path and no quota — 429 pilot_limit binds generation only — so
//   neither proves anything here.
// - unpublish: 401 auth and 400 invalid/oversized JSON, invalid request,
//   or invalid site ID, each exactly {error: <handler message>}. There is
//   no quality gate, quota or 403 on removal.
// An envelope that merely resembles these — an arbitrary message, an extra
// field, a code on the wrong status, a malformed quality report — is not
// one the handler emitted, so it proves no such thing. Every other
// failure (an unmatched 4xx, a 5xx, a non-JSON response, or no server
// answer at all) may follow a write, so the outcome is unknown. If a
// handler message changes, this table must change with it; until then the
// mismatch fails safe as unknown, never as a safe resend.
const AUTH_REJECTION = { status: 401, error: "Pilot authorization required" };
const REQUEST_REJECTIONS = [
  { status: 400, error: "Invalid or oversized JSON request" },
  { status: 400, error: "Invalid request" },
];
const PUBLISH_PRE_WRITE_REJECTIONS = [
  AUTH_REJECTION,
  ...REQUEST_REJECTIONS,
  { status: 400, error: "Supply a complete HTML document under 160000 characters" },
];
const UNPUBLISH_PRE_WRITE_REJECTIONS = [
  AUTH_REJECTION,
  ...REQUEST_REJECTIONS,
  { status: 400, error: "Invalid site ID" },
];
const QUALITY_GATE_ERROR = "Review unsupported content and document size before publishing.";
const QUALITY_REPORT_FIELDS = ["images", "navigation", "embeds", "styles", "unsupported", "total"];
function isQualityReport(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).length !== QUALITY_REPORT_FIELDS.length) return false;
  let total = 0;
  for (const field of QUALITY_REPORT_FIELDS) {
    if (!Number.isSafeInteger(value[field]) || value[field] < 0) return false;
    if (field !== "total") total += value[field];
  }
  return value.total === total;
}
function isKnownPreWriteRejection(error, rejections, allowQualityGate = false) {
  if (!error || typeof error.status !== "number") return false;
  const details = error.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  if (allowQualityGate && error.status === 422)
    return (
      Object.keys(details).length === 3 &&
      details.error === QUALITY_GATE_ERROR &&
      details.code === "quality_gate" &&
      isQualityReport(details.quality)
    );
  return (
    Object.keys(details).length === 1 &&
    rejections.some(
      (rejection) => rejection.status === error.status && rejection.error === details.error,
    )
  );
}
// Mark an unpublish outcome unknown on the originating project's stored
// release as well as the in-memory copy, so the unknown state survives a
// project switch and reopen.
function markUnpublishUnknown(projectId, targetRelease) {
  if (projectId === currentProjectId) targetRelease.unpublishUnknown = true;
  const origin = projects.find((p) => p.id === projectId);
  const stored = origin?.publishedReleases?.find((r) => r.id === targetRelease.id);
  if (stored) stored.unpublishUnknown = true;
}
let currentStage = "landing";
let currentProjectId = null;
let projects = [];
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function businessName() {
  return $("title").value.trim();
}
function pilotTokenPresent() {
  return Boolean($("token").value.trim());
}
// Normalized identity for a submitted or evidence URL: the same
// normalization the server applies in websiteSource (origin + pathname,
// no query or fragment), with a single trailing slash folded so
// https://example.com/page/ and https://example.com/page are the same
// page after a redirect. websiteSource itself keeps the slash, so this is
// a client-side matching convenience only; the raw submitted URL is still
// what is displayed. Returns null when the value is not a parseable URL.
function canonicalReferenceIdentity(value) {
  try {
    const u = new URL(value);
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/$/, "") : u.pathname;
    return u.origin + path;
  } catch {
    return null;
  }
}
function clearFailedReferences(...values) {
  const identities = new Set(values.map((v) => canonicalReferenceIdentity(v) ?? v));
  failedReferences = failedReferences.filter((f) => !identities.has(f.identity ?? f.source));
}
// Record a failed add, keyed by normalized identity. A repeat failure for
// the same page updates the stored reason to the latest one instead of
// keeping the first (or adding a second entry), and the list is bounded to
// MAX_FAILED_REFERENCES, dropping the oldest entry when exceeded.
function recordFailedReference(url, message) {
  const identity = canonicalReferenceIdentity(url) ?? url;
  const existing = failedReferences.find((f) => (f.identity ?? f.source) === identity);
  if (existing) {
    existing.message = message;
    return;
  }
  failedReferences = [...failedReferences, { source: url, message, identity }].slice(
    -MAX_FAILED_REFERENCES,
  );
}
const studioSession = crypto.randomUUID();
// A draft is valid when it is a complete standalone document within the
// 160 KB cap. Anything else is a corrupt draft: never render it silently.
function validateDraft(value) {
  if (typeof value !== "string" || !value.trim())
    return { ok: false, reason: "the document is empty" };
  if (value.length > 160000) return { ok: false, reason: "the document is over the 160 KB limit" };
  if (!complete(value))
    return { ok: false, reason: "the document is not a complete HTML document" };
  return { ok: true };
}
function complete(v) {
  return (
    typeof v === "string" &&
    v.length <= 160000 &&
    /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(v) &&
    /<\/html>\s*$/i.test(v)
  );
}
function render(report = null) {
  try {
    // The preview shows the pending code buffer when one exists; the
    // committed document is untouched until the buffer is committed.
    const shown = candidate ? candidate.html : (pendingCode ?? html);
    const repaired = repairDocument(shown);
    $("qualityReport").textContent = repairSummary(report ?? repaired.report);
    const curated = (report ?? repaired.report).curated;
    $("curatedStatus").textContent =
      curated && (curated.used.length || curated.unavailable.length)
        ? (curated.used.length
            ? "Illustrative stock photos: " +
              curated.used.map((u) => u.title).join(", ") +
              " (CC0, licensed; not this business's actual products or premises)."
            : "") +
          (curated.unavailable.length
            ? (curated.used.length ? " " : "") +
              "Not included: " +
              curated.unavailable
                .map((u) => u.industry + " " + u.slot + " (" + u.reason + ")")
                .join(", ") +
              "."
            : "")
        : "";
    // Section editing applies only while the committed draft is exactly what
    // the editor produced; any other change (HTML edit, undo, refine,
    // photo, import) ends it.
    if (sectionDraft && html !== sectionDraft.html) closeSectionEditor("elsewhere");
    const outline =
      sectionDraft && selectedSection && !candidate && pendingCode === null
        ? selectedSection
        : null;
    setPreview(
      previewDocument(
        outline
          ? editor.highlightSection(pendingSection?.html ?? repaired.html, outline)
          : repaired.html,
      ),
    );
    if (pendingCode === null && $("code").value !== html) $("code").value = html;
    // lastGood only ever tracks committed documents, never raw typed text.
    if (!candidate && pendingCode === null && complete(html)) lastGoodHtml = html;
    $("discardCode").hidden = pendingCode === null;
    updateLabels();
    renderPhotoSwap();
  } catch (e) {
    showCorrupt("The draft could not be rendered: " + e.message);
  }
}
const SWAP_MESSAGES = {
  already_used: "That photo is already on the page.",
  does_not_fit: "That photo doesn't fit within the page limit of 160,000 characters.",
  invalid_image: "That image couldn't be used. Choose a JPEG, PNG or WebP.",
  not_allowed: "That photo isn't available for this site.",
  no_photo: "That photo is no longer on the page.",
};
// Curated photo swap (#117 item 12): one row per curated photo, with a
// thumbnail and its place on the page, offering the other licensed photos
// for the same kind of business, no photo, or the person's own photo.
const SLOT_LABELS = { hero: "Main photo" };
const slotLabel = (slot) =>
  SLOT_LABELS[slot] ?? (/^product-(\d)$/.test(slot) ? "Product photo " + slot.slice(8) : "Photo");
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
let photoUndo = null; // { before, after } for one-step undo (LW121 Muse P2-5)
let photoFocus = ""; // control to refocus after the list re-renders (P2-3)
// Photo changes edit the committed draft, so they get a revision and the
// Studio's own undo history; uncommitted HTML edits must be settled first.
function photoEditBlocked() {
  // An open section edit with unsaved changes would be discarded by a photo
  // change (the draft changes outside the editor), so it is settled first.
  if (hasUnsavedSectionEdits()) {
    status("Apply or cancel your section edit before changing photos.");
    return true;
  }
  if (pendingCode === null && !candidate) return false;
  status("Commit or discard your HTML edits, or settle the AI candidate, before changing photos.");
  return true;
}
function applyPhotoChange(next, message, focusId, note) {
  photoUndo = { before: html, after: next };
  photoFocus = focusId;
  commitDraft(next, note);
  status(message);
}
// Alt text typed for a photo row but not used yet, kept across re-renders
// (LW121 Muse P3). Keyed by photo position; cleared on use and on a project
// switch or new workspace.
const photoAltDrafts = new Map();
function renderPhotoSwap() {
  const photos = listCuratedPhotos(html);
  $("photoSwap").hidden = !photos.length && !(photoUndo && photoUndo.after === html);
  $("photoUndo").disabled = busy || !(photoUndo && photoUndo.after === html);
  const items = photos.map((photo) => {
    const item = document.createElement("li");
    const id = "photoSwap" + photo.position;
    const thumb = document.createElement("img");
    thumb.className = "photo-thumb";
    thumb.alt = "";
    thumb.src = photo.src;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = slotLabel(photo.slot);
    const select = document.createElement("select");
    select.id = id;
    for (const [value, text] of [
      [photo.id, sentence(photo.title)],
      ...photo.alternatives.map((a) => [a.id, sentence(a.title)]),
      ["", "No photo"],
    ]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = photo.id;
    select.disabled = busy;
    select.onchange = () => {
      if (busy || select.value === photo.id) return;
      if (photoEditBlocked()) {
        select.value = photo.id;
        return;
      }
      const out = swapCuratedPhoto(html, photo.position, select.value || null);
      if (!out.ok) {
        select.value = photo.id;
        return status(SWAP_MESSAGES[out.reason] ?? "That photo change didn't work.");
      }
      applyPhotoChange(
        out.html,
        select.value
          ? "Photo swapped. Review before publishing."
          : "Photo removed. Use Undo to bring it back.",
        select.value ? id : "photoUndo",
        select.value ? "Swapped photo" : "Removed photo",
      );
    };
    // Replace this photo with the person's own, embedded locally. Needs a
    // description (alt text) and the rights confirmation (P2-4, P2-5).
    const altId = id + "Alt";
    const altLabel = document.createElement("label");
    altLabel.htmlFor = altId;
    altLabel.textContent = "Describe your photo (for screen readers)";
    const alt = document.createElement("input");
    alt.id = altId;
    alt.maxLength = 120;
    alt.placeholder = "For example: our front counter";
    alt.disabled = busy;
    alt.value = photoAltDrafts.get(photo.position) ?? "";
    alt.oninput = () => photoAltDrafts.set(photo.position, alt.value);
    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/jpeg,image/png,image/webp";
    file.id = id + "Upload";
    file.hidden = true;
    const upload = document.createElement("button");
    upload.type = "button";
    upload.id = id + "UploadButton";
    upload.className = "photo-upload";
    upload.textContent = "Use my own photo";
    upload.setAttribute("aria-label", "Use my own photo for " + slotLabel(photo.slot));
    upload.disabled = busy;
    upload.onclick = () => {
      if (photoEditBlocked()) return;
      if (!alt.value.trim()) {
        alt.focus();
        return status("Describe your photo first, so screen readers can announce it.");
      }
      if (!$("photoRights").checked) {
        $("photoRights").focus();
        return status("Confirm you have the right to use photos you upload.");
      }
      file.click();
    };
    file.onchange = async () => {
      const chosen = file.files[0];
      if (!chosen || busy) return;
      // The page may change while the photo is processed; apply only to
      // the exact document the row was built from (LW121 Muse P3).
      const startHtml = html;
      setBusy(true);
      let next = null;
      try {
        const image = await compressUpload(chosen);
        if (html !== startHtml || pendingCode !== null || candidate)
          throw Error("The page changed while your photo was processing. Choose it again.");
        const out = replaceWithUpload(html, photo.position, image.src, {
          alt: alt.value.trim(),
          width: image.width,
          height: image.height,
        });
        if (!out.ok) throw Error(SWAP_MESSAGES[out.reason] ?? "That photo change didn't work.");
        next = out.html;
        photoAltDrafts.delete(photo.position);
      } catch (e) {
        status(e.message);
        photoFocus = upload.id;
      } finally {
        file.value = "";
        setBusy(false);
      }
      if (next)
        applyPhotoChange(
          next,
          "Your photo replaced the " +
            slotLabel(photo.slot).toLowerCase() +
            ". It stays in this browser while you edit, and AI refinements never receive the image itself (only its description). It's included when you export or publish. Use Undo to switch back.",
          "photoUndo",
          "Used my own photo",
        );
      else render();
    };
    item.append(thumb, label, select, altLabel, alt, upload, file);
    return item;
  });
  $("photoList").replaceChildren(...items);
  if (photoFocus) {
    const target = $(photoFocus);
    photoFocus = "";
    if (target && !target.disabled) target.focus();
  }
}
$("photoUndo").onclick = () => {
  if (busy || !photoUndo || photoUndo.after !== html) return;
  undo();
  if (html !== photoUndo.before) return; // undo refused; its status explains why
  photoUndo = null;
  photoFocus = "photoSwap0";
  render();
  status("Photo change undone.");
};
function status(message) {
  // A section-editor discard notice is appended to the next status written,
  // even when the action that closed the editor finishes asynchronously
  // (generate, import, artwork), so its own message never hides it. It is
  // used once, and dropped if no status follows within a short window.
  const notice =
    sectionNotice && Date.now() - sectionNoticeAt <= SECTION_NOTICE_MS ? sectionNotice : "";
  sectionNotice = "";
  $("status").textContent = notice ? message + " " + notice : message;
}
function referenceStatus(message) {
  $("referenceStatus").textContent = message;
}
function setBusy(v) {
  busy = v;
  // The publish confirmation stays disabled while any publish outcome for
  // this project is unknown: the release may already exist, so no publish
  // for the project may be offered again. A newer revision does not lift
  // the block. Deterministic editing stays available.
  for (const id of [
    "generate",
    "refine",
    "refineInput",
    "candidateApply",
    "candidateDiscard",
    "undoButton",
    "redoButton",
    "import",
    "sample",
    "download",
    "code",
    "imageUpload",
    "artwork",
    "insertArtwork",
    "model",
    "referenceUrl",
    "referenceTrait",
    "referenceConsent",
    "addReference",
    "clearReferences",
    // Project navigation is disabled during a mutation: a switch mid-flight
    // could commit the result into the wrong project.
    "projectsButton",
    "newProjectButton",
  ])
    $(id).disabled = v;
  for (const control of $("referenceList").querySelectorAll(
    "button, .reference-features input, .reference-trait",
  ))
    control.disabled = v;
  renderFeatureLibrary();
  for (const button of $("projectsList").querySelectorAll("button")) button.disabled = v;
  for (const control of $("sectionEditor").querySelectorAll("button,input,textarea,select"))
    control.disabled = v;
  if (!v) updateSectionButtons();
  for (const control of $("photoSwap").querySelectorAll("select, button, input"))
    control.disabled = v;
  if (!v) $("photoUndo").disabled = !(photoUndo && photoUndo.after === html);
  updateCreationReady();
  enforcePublishBoundary();
}
async function api(path, body, onProgress) {
  if (!PUBLISHING_AVAILABLE && (path === "publish" || path === "unpublish"))
    throw new Error(PUBLISHING_UNAVAILABLE_COPY);
  const token = $("token").value.trim();
  if (!token) throw new Error("Enter the founder pilot token first.");
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      "X-Liveward-Session": studioSession,
      ...(onProgress ? { Accept: "application/x-ndjson" } : {}),
    },
    body: JSON.stringify(body),
  });
  if (onProgress && res.headers.get("content-type")?.includes("application/x-ndjson"))
    return readProgress(res, onProgress);
  // The successful status is preserved on the result (see withStatus) so
  // mutation handlers can require their documented terminal status — a
  // canonical body on an undocumented successful code is unknown, not a
  // confirmation.
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("The server returned an unexpected response (HTTP " + res.status + ").");
  }
  if (!res.ok) {
    const e = new Error(data.error || "Request failed");
    e.details = data;
    // The HTTP status and parsed body are attached so callers can tell a
    // documented pre-write rejection (see isKnownPreWriteRejection) from a
    // failure that may follow a write. A generic failure after a write is
    // not proof the write did not happen.
    e.status = res.status;
    throw e;
  }
  return withStatus(data, res.status);
}
// Attach the terminal HTTP status to a successful result body without
// changing its enumerable shape: callers that only read body fields are
// unaffected, and mutation handlers can verify the exact documented
// status (publish 201, removal 200) before confirming anything.
function withStatus(data, status) {
  if (data && typeof data === "object" && !Array.isArray(data))
    Object.defineProperty(data, "status", { value: status, configurable: true });
  return data;
}

async function readProgress(response, onProgress) {
  if (!response.body) throw Error("The activity stream was unavailable.");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    total = 0,
    result = null;
  function line(value) {
    if (!value.trim()) return;
    const event = JSON.parse(value);
    if (result) throw Error("Unexpected activity after the final result.");
    if (event.type === "progress" && typeof event.message === "string") onProgress(event.message);
    else if (
      event.type === "result" &&
      Number.isInteger(event.status) &&
      event.data &&
      typeof event.data === "object"
    )
      result = event;
    else throw Error("Unexpected activity stream response.");
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 1200000) throw Error("The activity stream exceeded its size limit.");
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    line(buffer);
  } catch {
    await reader.cancel().catch(() => {});
    throw Error("Activity stream interrupted. No automatic retry was made.");
  } finally {
    reader.releaseLock();
  }
  if (!result) throw Error("Connection ended before completion. No automatic retry was made.");
  if (result.status >= 400) {
    const e = new Error(result.data.error || "Request failed");
    e.details = result.data;
    e.status = result.status;
    throw e;
  }
  // Preserve the stream's terminal status exactly like the normal JSON
  // path, so a streamed publish confirms only on 201.
  return withStatus(result.data, result.status);
}
let activityStarted = 0,
  activityTimer = null;
function activity(message) {
  const item = document.createElement("li");
  item.textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s · " + message;
  $("activityLog").append(item);
}
function startActivity(title) {
  $("activityPanel").hidden = false;
  $("activityTitle").textContent = title;
  $("activityLog").replaceChildren();
  $("activityState").textContent = "In progress";
  $("activityProgress").hidden = false;
  activityStarted = Date.now();
  const tick = () => {
    $("activityTime").textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s elapsed";
  };
  tick();
  activityTimer = setInterval(tick, 1000);
  activity("Request submitted.");
}
function endActivity(success, message) {
  clearInterval(activityTimer);
  $("activityTime").textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s elapsed";
  $("activityState").textContent = success ? "Complete" : "Failed";
  $("activityProgress").hidden = true;
  activity(message);
}
function showMetrics(data) {
  const m = data?.metrics;
  const parts = [];
  if (m) {
    if (m.totalTokens != null) parts.push(m.totalTokens.toLocaleString() + " tokens");
    else if (m.inputTokens != null || m.outputTokens != null)
      parts.push(
        "Input " + (m.inputTokens ?? "unknown") + ", output " + (m.outputTokens ?? "unknown"),
      );
    if (m.neurons != null) parts.push(m.neurons.toFixed(1) + " neurons");
    else parts.push("Neuron usage not reported");
    if (m.elapsedMs != null) parts.push((m.elapsedMs / 1000).toFixed(1) + "s");
  }
  if (data?.attemptsRemaining != null)
    parts.push(data.attemptsRemaining + " pilot attempts left today (UTC)");
  $("metrics").textContent = parts.join(" · ");
}
// --- Four-state labels -----------------------------------------------------
function updateLabels() {
  const name = businessName() || "Untitled website";
  $("editorTitle").textContent = name;
  $("draftState").textContent =
    draftRevision > 0
      ? "Draft revision " + draftRevision + " (this session)"
      : "Sample preview — no draft yet";
  $("liveState").textContent =
    liveRevision === null
      ? "Not live"
      : "Live: revision " +
        liveRevision +
        ", published " +
        livePublishedAt +
        // A live release whose removal outcome is unknown is not definitely
        // live: say so instead of presenting it as certain.
        (publishedReleases.find((r) => r.url === liveUrl)?.unpublishUnknown
          ? " — removal outcome unknown, the release may already be gone"
          : "");
  $("undoButton").disabled = busy || !draftHistory.length;
  $("redoButton").disabled = busy || !draftFuture.length;
  $("savedBriefBox").hidden = !savedBrief;
  if (savedBrief) {
    $("savedBriefText").textContent = "Brief used for this draft (this session): " + savedBrief;
    $("savedBriefRefs").textContent =
      references.length === 0
        ? "No inspiration websites in this session."
        : references.length + " inspiration website(s) in this session.";
  }
  $("unsavedBrief").hidden = $("prompt").value === savedBrief;
  $("unsavedRefine").hidden = $("refineInput").value === lastSubmittedInstruction;
  renderHistoryList();
  if (!$("sectionsPanel").hidden) renderSectionsOutline();
  updateFlow();
}
function updateFlow() {
  const hasBrief = Boolean($("prompt").value.trim());
  $("flow").hidden = !hasBrief;
  $("flowCustomize").disabled = draftRevision === 0;
  $("flowReview").disabled = true; // V0.5.2 boundary: never re-enabled by a draft
  enforcePublishBoundary();
  $("flowBrief").classList.toggle("current", currentStage === "landing");
  $("flowCustomize").classList.toggle("current", currentStage === "editor");
  $("flowReview").classList.toggle("current", currentStage === "review");
}
// Chrome can run the sandboxed srcdoc preview in its own process. A frame
// that loads while the preview is hidden (editor stage or code tab not
// shown) may then never paint once revealed, leaving a blank preview even
// though the page is fine. Track that case and, when the preview becomes
// visible, swap in a fresh frame with the same document.
let previewLoadedHidden = false;
const shown = (el) => typeof el.getClientRects !== "function" || el.getClientRects().length > 0;
// Also re-check when the frame finishes loading: the preview may have been
// hidden after srcdoc was set but before the document loaded.
function watchPreviewLoad(frame) {
  frame.onload = () => {
    if (frame === $("preview") && !shown(frame)) previewLoadedHidden = true;
  };
}
function setPreview(doc) {
  const frame = $("preview");
  watchPreviewLoad(frame);
  frame.srcdoc = doc;
  previewLoadedHidden = !shown(frame);
}
function revealPreview() {
  const frame = $("preview");
  if (!previewLoadedHidden || !shown(frame) || typeof frame.replaceWith !== "function") return;
  previewLoadedHidden = false;
  const fresh = frame.cloneNode(false);
  watchPreviewLoad(fresh);
  fresh.srcdoc = frame.srcdoc;
  frame.replaceWith(fresh);
}
function showStage(name) {
  if (!PUBLISHING_AVAILABLE && name === "review") {
    publishBoundaryBlocked();
    name = draftRevision > 0 ? "editor" : "landing";
  }
  currentStage = name;
  $("landing").hidden = name !== "landing";
  $("editor").hidden = name !== "editor";
  $("reviewStage").hidden = name !== "review";
  $("projectsView").hidden = name !== "projects";
  updateFlow();
  revealPreview();
}
// --- Gallery ---------------------------------------------------------------
function renderGallery() {
  const query = $("search").value.trim().toLowerCase();
  const matches = STARTERS.map((s, i) => ({ s, i })).filter(({ s }) =>
    (s.type + " " + s.headline + " " + s.note).toLowerCase().includes(query),
  );
  $("galleryCount").textContent =
    matches.length + (matches.length === 1 ? " template" : " templates");
  const grid = $("gallery");
  grid.replaceChildren();
  if (!matches.length) {
    const p = document.createElement("p");
    p.textContent = "No matching templates.";
    grid.append(p);
    return;
  }
  for (const { s, i } of matches) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "starter";
    // Action-only card: no toggle state (no aria-pressed). The label names
    // the action; the thumbnail is decorative (aria-hidden, empty alt).
    button.setAttribute("aria-label", "Use the " + s.type + " template: " + s.headline);
    button.innerHTML =
      '<span class="starter-art" aria-hidden="true"><img src="' +
      STARTER_PREVIEWS[i] +
      '" alt="" loading="lazy"></span>' +
      '<span class="starter-type">' +
      escapeHtml(s.type) +
      "</span>" +
      '<span class="starter-note">' +
      escapeHtml(s.note) +
      "</span>" +
      '<span class="starter-use">Use prompt ↗</span>';
    button.onclick = () => chooseStarter(i);
    grid.append(button);
  }
}
function chooseStarter(i) {
  if ($("prompt").value.trim()) {
    pendingStarter = i;
    $("galleryReplaceText").textContent =
      "Replace your current brief with the “" +
      STARTERS[i].headline +
      "” starter? Your business name and inspiration links will stay.";
    $("galleryReplace").hidden = false;
    $("galleryReplaceConfirm").focus();
    return;
  }
  applyStarter(i);
}
function applyStarter(i) {
  const name = businessName() || STARTERS[i].example;
  if (!businessName()) $("title").value = name;
  $("prompt").value = STARTERS[i].prompt.replace("{name}", name);
  pendingStarter = -1;
  $("galleryReplace").hidden = true;
  handleBriefInput();
  renderGallery();
  $("prompt").focus();
}
// --- Clarification (deterministic heuristic; no inference) ------------------
function detectBusinessType(brief) {
  const text = brief.toLowerCase();
  for (let i = 0; i < STARTERS.length; i++) {
    if (STARTERS[i].keywords.some((k) => text.includes(k))) return i;
  }
  return -1;
}
function needsClarification(brief) {
  const text = brief.trim();
  return text.length > 0 && (text.length < CLARIFY_MIN_LENGTH || detectBusinessType(text) === -1);
}
function handleBriefInput() {
  const brief = $("prompt").value;
  $("unsavedBrief").hidden = brief === savedBrief;
  updateFlow();
  updateCreationReady();
  const text = brief.trim();
  if (!needsClarification(brief)) {
    $("clarification").hidden = true;
    return;
  }
  if (clarificationFor === text || clarificationDismissedFor === text) return;
  clarificationFor = text;
  $("clarificationQuestion").textContent =
    text.length < CLARIFY_MIN_LENGTH
      ? "Could you say a little more? What kind of business is this?"
      : "What kind of business is this?";
  renderClarificationChips();
  $("clarification").hidden = false;
}
function renderClarificationChips() {
  const box = $("clarificationChips");
  box.replaceChildren();
  STARTERS.forEach((s) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = s.type;
    chip.onclick = () => {
      const base = $("prompt").value.trim();
      $("prompt").value = base + (base ? " " : "") + "Business type: " + s.type + ".";
      handleBriefInput();
      renderGallery();
    };
    box.append(chip);
  });
}
// --- Working inputs / draft revisions --------------------------------------
function saveBrief() {
  savedBrief = $("prompt").value.trim();
  updateLabels();
}
// Accept a new committed draft revision. A no-op (identical HTML) does not
// create a revision. Any accepted change voids a pending publish
// confirmation, because the confirmation names the old revision.
// baseHtml is the pre-change draft (the code editor mutates `html` on input,
// so the change handler passes the last committed value as the base).
function commitDraft(newHtml, note, baseHtml = html) {
  if (newHtml === baseHtml) {
    pendingCode = null;
    render();
    return;
  }
  if (draftRevision > 0) draftHistory.push({ html: baseHtml, revision: draftRevision, note });
  draftFuture = [];
  html = newHtml;
  committedHtml = newHtml;
  pendingCode = null;
  // Mint a fresh monotonic revision ID: undo restores the cursor to an old
  // revision, but a new commit never reuses that ID with different HTML.
  draftRevision = ++revisionSeq;
  voidPublishConfirmation(
    "The draft changed to revision " + draftRevision + " after confirmation.",
  );
  render();
}
function undo() {
  if (busy || !draftHistory.length) return;
  if (pendingCode !== null) {
    status(
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before undoing.",
    );
    return;
  }
  draftFuture.push({ html, revision: draftRevision, note: "Undo point" });
  const prev = draftHistory.pop();
  html = prev.html;
  committedHtml = html;
  draftRevision = prev.revision;
  candidate = null;
  hideCandidate();
  voidPublishConfirmation(
    "The draft changed to revision " + draftRevision + " after confirmation.",
  );
  render();
  status("Restored draft revision " + draftRevision + ".");
}
function redo() {
  if (busy || !draftFuture.length) return;
  if (pendingCode !== null) {
    status(
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before redoing.",
    );
    return;
  }
  draftHistory.push({ html, revision: draftRevision, note: "Redo point" });
  const next = draftFuture.pop();
  html = next.html;
  committedHtml = html;
  draftRevision = next.revision;
  candidate = null;
  hideCandidate();
  voidPublishConfirmation(
    "The draft changed to revision " + draftRevision + " after confirmation.",
  );
  render();
  status("Restored draft revision " + draftRevision + ".");
}
// Explicit restore appends a new revision (it does not rewrite history).
function restoreRevision(index) {
  if (busy) return;
  if (pendingCode !== null) {
    status(
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before restoring a revision.",
    );
    return;
  }
  const entry = draftHistory[index];
  if (!entry) return;
  commitDraft(entry.html, "Restored revision " + entry.revision);
  status("Restored revision " + entry.revision + " as draft revision " + draftRevision + ".");
}
function renderHistoryList() {
  const list = $("historyList");
  list.replaceChildren();
  if (!draftHistory.length) {
    const p = document.createElement("p");
    p.textContent = "No earlier revisions yet.";
    p.className = "hint";
    list.append(p);
    return;
  }
  draftHistory.forEach((entry, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Restore revision " + entry.revision;
    button.onclick = () => restoreRevision(index);
    list.append(button);
  });
}
function renderSectionsOutline() {
  const list = $("sectionsOutline");
  const headings = [];
  const re = /<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match;
  while ((match = re.exec(html))) {
    headings.push(
      match[2]
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim(),
    );
  }
  list.innerHTML = headings.length
    ? headings.map((h) => "<li>" + escapeHtml(h) + "</li>").join("")
    : "<li>No headings found in the draft yet.</li>";
}
function renderPalettes() {
  $("paletteList").innerHTML = PALETTES.map(
    ([name, bg, text, accent]) =>
      '<span class="palette-swatch" title="' +
      escapeHtml(name) +
      ' (preview only)" style="background:' +
      bg +
      ";color:" +
      text +
      ";border-color:" +
      accent +
      '">' +
      escapeHtml(name) +
      "</span>",
  ).join("");
}
// --- Corrupt draft (P0-2) ----------------------------------------------------
function showCorrupt(reason) {
  $("corruptMessage").textContent =
    "Problem: " +
    reason +
    " Choose how to recover — the broken draft stays in memory until you choose.";
  $("corruptRestore").disabled = !complete(lastGoodHtml);
  $("corruptPanel").hidden = false;
  $("corruptRestore").focus();
}
function hideCorrupt() {
  $("corruptPanel").hidden = true;
  $("corruptMessage").textContent = "";
}
function recoverLastGood() {
  if (!complete(lastGoodHtml)) {
    status("No last good draft is available. Load the sample or start fresh.");
    return;
  }
  html = lastGoodHtml;
  committedHtml = html;
  pendingCode = null;
  hideCorrupt();
  render();
  status("Restored the last good draft.");
}
function recoverSample() {
  html = embedArtwork(SAMPLE);
  committedHtml = html;
  pendingCode = null;
  draftRevision = 0;
  draftHistory = [];
  draftFuture = [];
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  hideCorrupt();
  render();
  status("Sample loaded.");
}
function recoverFresh() {
  html = BLANK_DOC;
  committedHtml = html;
  pendingCode = null;
  draftRevision = 0;
  draftHistory = [];
  draftFuture = [];
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  hideCorrupt();
  render();
  status("Started fresh with a blank document.");
}
function hideCandidate() {
  $("candidatePanel").hidden = true;
  $("candidateError").textContent = "";
}
// --- Creation ---------------------------------------------------------------
async function createWebsite() {
  if (busy) return;
  const prompt = $("prompt").value.trim();
  if (!prompt) return status("Describe your idea or the changes you want.");
  if (!pilotTokenPresent()) {
    openPilotAccess();
    return status(
      "Enter the founder pilot token to generate. The Pilot access panel is open (person icon, top right).",
    );
  }
  // The Generate button is hidden after a sectioned result: focus the
  // first section instead (once the controls are enabled again).
  let focusSections = false;
  saveBrief();
  const opProject = currentProjectId;
  const opId = ++operationSeq;
  setBusy(true);
  showMetrics(null);
  startActivity("Generating website");
  status("Generating…");
  try {
    // Catalog picks aren't in the section contract yet; the server keeps
    // such requests on the HTML path, so don't ask for sections with them.
    const structured =
      sectionEditingAvailable && $("editableSections").checked && !libraryPicks.length;
    const data = await api(
      "generate",
      {
        prompt,
        model: $("model").value,
        references,
        libraryFeatures: libraryPicks,
        ...(structured ? { structured: true } : {}),
      },
      activity,
    );
    if (currentProjectId !== opProject || opId !== operationSeq) {
      status(
        "The result arrived after you switched projects, so it was not applied. Your draft is unchanged.",
      );
      endActivity(false, "Result arrived after a project switch; not applied.");
      return;
    }
    const check = validateDraft(data.html);
    if (!check.ok)
      throw new Error(
        "The generated website was invalid (" +
          check.reason +
          "). Your previous draft is unchanged.",
      );
    closeSectionEditor("replaced");
    commitDraft(data.html, "Generated website");
    render(data.quality);
    showMetrics(data);
    const sectioned = structured && data.revision && Array.isArray(data.sections);
    status(
      "Website generated with " +
        data.model +
        "." +
        referenceShortfall() +
        " Review before publishing.",
    );
    endActivity(true, "Preview updated. Review your website." + referenceShortfall());
    showStage("editor");
    if (sectioned) {
      openSectionEditor(data.revision, data.sections, data.html);
      selectTab("Sections");
      focusSections = true;
    }
  } catch (e) {
    showMetrics(e.details);
    status(e.message + " Your previous draft is unchanged.");
    endActivity(false, e.message + " Your previous draft is unchanged.");
  } finally {
    setBusy(false);
    if (focusSections) $("sectionList").querySelector("button")?.focus();
  }
}
// --- Refinement (candidate, never a direct overwrite) -----------------------
async function refineWebsite() {
  if (busy) return;
  const instruction = $("refineInput").value.trim();
  if (!instruction) {
    $("refineError").textContent = "Describe the change you want first.";
    $("refineInput").focus();
    return;
  }
  if (draftRevision === 0) {
    $("refineError").textContent = "Generate a website first, then refine it.";
    return;
  }
  if (candidate) {
    $("refineError").textContent =
      "You already have an unapplied candidate. Apply it or discard it before refining again.";
    return;
  }
  if (!pilotTokenPresent()) {
    $("refineError").textContent = "Enter the founder pilot token to refine.";
    return;
  }
  $("refineError").textContent = "";
  lastSubmittedInstruction = instruction;
  const opProject = currentProjectId;
  const opId = ++operationSeq;
  setBusy(true);
  showMetrics(null);
  startActivity("Refining website");
  status("Refining…");
  // Photos and other embedded images stay in this browser: the model gets
  // numbered placeholders, and the candidate has them put back below.
  const outbound = holdLocalImages(stripCuratedPhotos(html).html);
  try {
    const data = await api(
      "generate",
      {
        prompt: instruction,
        model: $("model").value,
        references,
        libraryFeatures: libraryPicks,
        html: outbound.html,
      },
      activity,
    );
    if (currentProjectId !== opProject || opId !== operationSeq) {
      $("refineError").textContent =
        "The result arrived after you switched projects, so it was not applied. Your draft and instruction are unchanged.";
      endActivity(false, "Result arrived after a project switch; not applied.");
      return;
    }
    const restored = restoreLocalImages(data.html, outbound.held);
    const check = validateDraft(restored);
    if (!check.ok)
      throw new Error(
        "The refinement was invalid (" +
          check.reason +
          "). Your draft and instruction are unchanged.",
      );
    candidate = { html: restored, baseRevision: draftRevision, instruction };
    $("candidateDetail").textContent =
      "Based on draft revision " + draftRevision + ". The draft is unchanged until you apply it.";
    $("candidatePanel").hidden = false;
    $("candidateError").textContent = "";
    render(data.quality);
    showMetrics(data);
    status("Refinement ready to preview. Apply it or discard it.");
    endActivity(true, "Candidate ready. Apply or discard it.");
    $("candidateApply").focus();
  } catch (e) {
    showMetrics(e.details);
    $("refineError").textContent =
      e.message + " Your previous draft and instruction are unchanged.";
    endActivity(false, e.message + " Your previous draft is unchanged.");
  } finally {
    setBusy(false);
  }
}
function applyCandidate() {
  if (!candidate) return;
  if (candidate.baseRevision !== draftRevision) {
    $("candidateError").textContent =
      "The draft changed since this candidate was created (now revision " +
      draftRevision +
      "). Discard it and refine again.";
    return;
  }
  const next = candidate.html;
  candidate = null;
  hideCandidate();
  commitDraft(next, "Applied refinement");
  status("Refinement applied — now draft revision " + draftRevision + ".");
  $("refine").focus();
}
function discardCandidate() {
  if (!candidate) return;
  candidate = null;
  hideCandidate();
  render();
  status("Candidate discarded. Draft revision " + draftRevision + " is unchanged.");
  $("refine").focus();
}
// --- Review & publish (P0-1) -------------------------------------------------
function openReview() {
  if (!PUBLISHING_AVAILABLE) return publishBoundaryBlocked();
  if (pendingCode !== null) {
    $("reviewBlocked").hidden = false;
    $("reviewBlocked").textContent =
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before reviewing.";
    $("code").focus();
    return;
  }
  if (candidate) {
    $("reviewBlocked").hidden = false;
    $("reviewBlocked").textContent =
      "You have an unapplied refinement. Apply it or discard it before reviewing.";
    $("candidateApply").focus();
    return;
  }
  $("reviewBlocked").hidden = true;
  populateReview();
  showStage("review");
}
function populateReview() {
  $("reviewTitle").textContent = businessName() || "Untitled website";
  $("reviewDraftLabel").textContent =
    draftRevision > 0
      ? "Publishing draft revision " + draftRevision + "."
      : "No draft yet — generate a website first.";
  $("reviewLiveLabel").textContent =
    liveRevision === null
      ? "Not live."
      : "Live: revision " +
        liveRevision +
        ", published " +
        livePublishedAt +
        ", " +
        liveUrl +
        // A live release whose removal outcome is unknown is not definitely
        // live: say so instead of presenting it as certain.
        (publishedReleases.find((r) => r.url === liveUrl)?.unpublishUnknown
          ? " — removal outcome unknown, the release may already be gone"
          : "") +
        (publishedReleases.length > 1
          ? " (" +
            (publishedReleases.length - 1) +
            " earlier release(s) also live at their own links — see below.)"
          : "");
  const note = $("reviewCandidateNote");
  note.hidden = false;
  note.textContent =
    "No pending candidate — this review names draft revision " +
    draftRevision +
    " only. A candidate is never published until you apply it.";
  $("reviewSavedBrief").textContent = savedBrief
    ? "Brief used for this draft (this session): " + savedBrief
    : "No draft brief yet in this session.";
}
function openPublishDialog() {
  if (!PUBLISHING_AVAILABLE) return publishBoundaryBlocked();
  if (pendingCode !== null) {
    $("reviewError").textContent =
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before publishing.";
    return;
  }
  if (candidate) {
    $("reviewError").textContent =
      "You have an unapplied refinement. Apply it or discard it before publishing.";
    return;
  }
  if (draftRevision === 0) {
    $("reviewError").textContent = "Generate a website first.";
    return;
  }
  if (!complete(html)) {
    $("reviewError").textContent = "Complete the HTML document first.";
    return;
  }
  if (!pilotTokenPresent()) {
    $("reviewError").textContent = "Enter the founder pilot token to publish.";
    return;
  }
  if (hasUnknownPublish()) {
    // An unresolved publish outcome blocks publishing for the whole
    // project: a newer revision could be a second release of the same site,
    // and this session cannot tell whether the first one exists. Editing
    // stays available, but it does not resolve the earlier publish.
    const blockedRevision = firstUnknownPublishRevision();
    $("publishDialogText").textContent =
      "Publishing is blocked for this project — a publish outcome is still unknown" +
      (blockedRevision !== null ? " (draft revision " + blockedRevision + ")" : "") +
      ". The release may already exist.";
    $("publishDialogMeta").textContent =
      "No revision of this project can be published until the outcome is known. You can keep editing, but that does not resolve the earlier publish — check the published releases first. This session cannot confirm the outcome on its own.";
    $("publishConfirm").textContent = "Publish revision " + draftRevision + " as a new release";
    $("publishConfirm").disabled = true;
    $("publishError").textContent = "Outcome unknown — publishing is blocked for this project.";
    $("publishDialog").hidden = false;
    $("publishCancel").focus();
    return;
  }
  // The confirmation pins the exact project, revision, content and title.
  pinnedPublish = {
    projectId: currentProjectId,
    revision: draftRevision,
    html,
    title: businessName() || "Untitled website",
  };
  $("publishDialogText").textContent =
    "Publish draft revision " +
    draftRevision +
    " (" +
    pinnedPublish.title +
    ") as a new public release. Anyone with the link can view it.";
  $("publishDialogMeta").textContent =
    publishedReleases.length === 0
      ? "This creates a new public URL. There is no live release for this project yet."
      : "This creates a new public URL — it does not change your existing live release (revision " +
        liveRevision +
        ", " +
        liveUrl +
        "). That link stays live until you remove it.";
  $("publishConfirm").textContent = "Publish revision " + draftRevision + " as a new release";
  // Reset the confirmation state: the dialog may have been opened while a
  // different revision was blocked, and that disabled state must not leak
  // into this revision. (Any unknown outcome for this project returns
  // early above, so reaching here means publishing is allowed.)
  $("publishConfirm").disabled = !PUBLISHING_AVAILABLE;
  $("publishError").textContent = "";
  $("publishDialog").hidden = false;
  $("publishConfirm").focus();
}
// A draft change after confirmation voids it: publishing must bind to the
// revision pinned at confirmation, never to a newer draft.
function voidPublishConfirmation(reason) {
  if (!pinnedPublish) return;
  pinnedPublish = null;
  if (!$("publishDialog").hidden) {
    $("publishDialog").hidden = true;
    $("reviewError").textContent = reason + " Review the new draft revision and confirm again.";
  }
}
async function confirmPublish() {
  if (!PUBLISHING_AVAILABLE) return publishBoundaryBlocked();
  if (busy || !pinnedPublish) return;
  if (hasUnknownPublish()) {
    // Defense in depth: the confirmation button is disabled while any
    // publish outcome is unresolved for this project, but never dispatch a
    // publish in that state.
    $("publishError").textContent =
      "Publishing is blocked for this project — a publish outcome is still unknown. The release may already exist; check the published releases first.";
    return;
  }
  if (
    pinnedPublish.projectId !== currentProjectId ||
    pinnedPublish.revision !== draftRevision ||
    pinnedPublish.html !== html
  ) {
    pinnedPublish = null;
    $("publishDialog").hidden = true;
    $("reviewError").textContent =
      "The draft changed after confirmation. Review the new draft revision and confirm again.";
    return;
  }
  const pinned = pinnedPublish;
  const opProject = currentProjectId;
  const opId = ++operationSeq;
  setBusy(true);
  startActivity("Publishing website");
  status("Publishing…");
  try {
    const result = await api("publish", { html: pinned.html, title: pinned.title }, activity);
    // Fence: a result that arrives after a project switch is not applied here.
    if (currentProjectId !== opProject || opId !== operationSeq) {
      // The write may have succeeded for the originating project, so its
      // outcome is unknown there — record it rather than dropping it.
      markUnknownPublish(opProject, pinned.revision);
      status(
        "The publish result arrived after you switched projects, so it was not applied here. The release status is unknown — check the published releases before retrying.",
      );
      endActivity(false, "Result arrived after a project switch; not applied.");
      return;
    }
    if (!isConfirmedPublish(result)) {
      // A success-shaped response whose release id and public URL do not
      // match the worker's canonical contract is not a confirmed release:
      // the release may or may not have been created. Treat it exactly
      // like an ambiguous failure — the dialog
      // stays open with the confirmation pinned, the draft is preserved
      // untouched, and publishing stays blocked for the whole project.
      markUnknownPublish(opProject, pinned.revision);
      $("publishError").textContent =
        "Publish outcome unknown — the server's confirmation did not include a release link. " +
        "The release may or may not have been created. Publishing is blocked for this project until the outcome is known.";
      $("publishConfirm").disabled = true;
      endActivity(false, "Publish outcome unknown. Check the published releases before retrying.");
      return;
    }
    if (result.quality?.total) $("qualityReport").textContent = repairSummary(result.quality);
    // A publish always creates a NEW public URL. Earlier releases stay live
    // at their own links; the new release is appended, never overwriting.
    const release = {
      id: result.id,
      revision: pinned.revision,
      url: result.url,
      title: pinned.title,
      publishedAt: new Date().toLocaleString(),
    };
    publishedReleases = [...publishedReleases, release];
    liveRevision = pinned.revision;
    liveUrl = result.url;
    livePublishedAt = release.publishedAt;
    pinnedPublish = null;
    $("publishDialog").hidden = true;
    unpublishArmedId = null;
    renderPublished();
    render();
    populateReview();
    status("Published as a new release. Open the link to verify.");
    endActivity(true, "Public link available. Open it to verify.");
  } catch (e) {
    // Only an explicitly known pre-write rejection proves the publish did
    // not happen: the worker answers before writing anything for auth
    // (401), validation (400) and the quality gate (422 quality_gate) —
    // and only in the exact envelopes its handler emits.
    // Any other failure (an unmatched 4xx or error envelope, a 5xx, a
    // malformed success, a non-JSON response, or no server answer at all)
    // may follow a write, so the outcome is unknown — the release may
    // already exist. A pre-write refusal proves only that this attempt
    // published nothing — not that any earlier link is currently live —
    // so never claim the live site is unchanged, and never
    // offer any publish for this project again: record the revision as
    // unknown and keep the confirmation pinned with the dialog open.
    const preWriteRejection = isKnownPreWriteRejection(e, PUBLISH_PRE_WRITE_REJECTIONS, true);
    if (preWriteRejection) {
      pinnedPublish = null;
      $("publishDialog").hidden = true;
      $("publishError").textContent = e.message + " Nothing was published by this attempt.";
      endActivity(false, e.message + " Nothing was published by this attempt.");
    } else {
      markUnknownPublish(opProject, pinned.revision);
      $("publishError").textContent =
        "Publish outcome unknown — the release may or may not have been created. " +
        "Publishing is blocked for this project until the outcome is known; you can keep editing, but that does not resolve the earlier publish. " +
        e.message;
      // The confirm stays disabled for this project (setBusy re-applies the
      // block in the finally below); the draft is preserved untouched.
      $("publishConfirm").disabled = true;
      endActivity(false, "Publish outcome unknown. Check the published releases before retrying.");
    }
  } finally {
    setBusy(false);
  }
}
function renderPublished() {
  const container = $("published");
  container.replaceChildren();
  for (const release of publishedReleases) {
    const row = document.createElement("div");
    row.className = "release";
    const label = document.createElement("p");
    label.textContent =
      "Release — revision " + release.revision + ", published " + release.publishedAt;
    const a = document.createElement("a");
    a.href = release.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = release.url;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent =
      unpublishArmedId === release.id ? "Click again to confirm removal" : "Unpublish this release";
    remove.disabled = !PUBLISHING_AVAILABLE;
    remove.title = PUBLISHING_AVAILABLE ? "" : PUBLISHING_UNAVAILABLE_COPY;
    remove.onclick = async () => {
      if (!PUBLISHING_AVAILABLE) return publishBoundaryBlocked();
      if (unpublishArmedId !== release.id) {
        unpublishArmedId = release.id;
        renderPublished();
        return;
      }
      unpublishArmedId = null;
      if (busy) {
        status("Wait for the current operation to finish before removing a release.");
        return;
      }
      remove.disabled = true;
      // Same fencing pattern as publish: capture the originating project and
      // operation, guard navigation while the removal is in flight, and
      // scope the result to that project/release.
      const opProject = currentProjectId;
      const opRelease = release;
      const opId = ++operationSeq;
      setBusy(true);
      status("Removing release…");
      try {
        const result = await api("unpublish", { id: release.id });
        // The worker confirms removal with exactly 200 plus
        // {removed: true}. Any other success-shaped response — including
        // that body on an undocumented status — is an unknown outcome,
        // not a removal: the release stays listed, marked so.
        if (!isConfirmedRemoval(result)) {
          markUnpublishUnknown(opProject, opRelease);
          status(
            "Removal outcome unknown — the server's confirmation did not say the release was removed. " +
              "It stays listed; check its public link before retrying.",
          );
          render();
          renderPublished();
          return;
        }
        if (currentProjectId !== opProject || opId !== operationSeq) {
          // Apply the removal to the originating project's stored releases,
          // never to the currently open project — and re-derive that
          // project's live pointer from its remaining releases, so it does
          // not keep pointing at a removed link.
          const origin = projects.find((p) => p.id === opProject);
          if (origin) {
            origin.publishedReleases = (origin.publishedReleases ?? []).filter(
              (r) => r.id !== opRelease.id,
            );
            if (origin.liveUrl === opRelease.url) {
              const latest = origin.publishedReleases[origin.publishedReleases.length - 1];
              origin.liveRevision = latest ? latest.revision : null;
              origin.liveUrl = latest ? latest.url : "";
              origin.livePublishedAt = latest ? latest.publishedAt : "";
            }
          }
          status(
            "The removal result arrived after you switched projects, so it was applied to the original project. The release status here is unknown — check the published releases.",
          );
          return;
        }
        publishedReleases = publishedReleases.filter((r) => r.id !== release.id);
        if (liveUrl === release.url) {
          const latest = publishedReleases[publishedReleases.length - 1];
          liveRevision = latest ? latest.revision : null;
          liveUrl = latest ? latest.url : "";
          livePublishedAt = latest ? latest.publishedAt : "";
        }
        renderPublished();
        render();
        populateReview();
        status("Release unpublished. Other releases are unaffected.");
      } catch (e) {
        // Only a known pre-write rejection (400 invalid site ID, 401
        // auth — in the exact handler envelopes) proves this attempt did
        // not remove the release; it does not prove the link is currently
        // live. Any other failure (an unmatched 4xx or error envelope, a
        // 5xx, or no answer) may follow the DELETE, so the outcome is
        // unknown: keep the release listed, marked so, and never claim it
        // is definitely still live. Retrying is safe — removal is
        // idempotent server-side — but the user should check the public
        // link first.
        const preWriteRejection = isKnownPreWriteRejection(e, UNPUBLISH_PRE_WRITE_REJECTIONS);
        if (preWriteRejection) {
          status(e.message + " This attempt did not remove the release.");
        } else {
          markUnpublishUnknown(opProject, opRelease);
          status(
            "Removal outcome unknown — the release may or may not have been removed. " +
              "It stays listed; check its public link before retrying. " +
              e.message,
          );
        }
        // Refresh the labels too: the live state must show the removal
        // outcome as unknown instead of presenting the release as live.
        render();
        renderPublished();
      } finally {
        setBusy(false);
      }
    };
    row.append(label, a, remove);
    if (release.unpublishUnknown) {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent =
        "Removal outcome unknown — this release may already be gone. Check its public link before retrying.";
      row.append(note);
    }
    container.append(row);
  }
}
// --- References --------------------------------------------------------------
// How many inspiration websites the user tried to add versus how many were
// actually used, for the generation output. Empty when nothing failed.
// Lists at most MAX_FAILED_REFERENCES failures and caps the rendered string
// so a long failure reason cannot blow up the generation message.
function referenceShortfall() {
  if (!failedReferences.length) return "";
  const total = references.length + failedReferences.length;
  const listed = failedReferences.slice(0, MAX_FAILED_REFERENCES).map((f) => {
    const message =
      f.message.length > SHORTFALL_MESSAGE_MAX_LENGTH
        ? f.message.slice(0, SHORTFALL_MESSAGE_MAX_LENGTH) + "…"
        : f.message;
    return f.source + " could not be analyzed: " + message;
  });
  let text =
    " Generated with " +
    references.length +
    " of " +
    total +
    " inspiration website(s) — " +
    listed.join("; ") +
    ".";
  if (text.length > SHORTFALL_MAX_LENGTH) text = text.slice(0, SHORTFALL_MAX_LENGTH) + "…";
  return text;
}
// Feature Library checkboxes. Built once and then updated in place, so
// focus stays on a box across re-renders. Unticked boxes are disabled at the
// cap so the request never carries more than the server accepts; the count
// line says why and announces reaching or leaving the cap.
function renderFeatureLibrary() {
  const list = $("featureLibraryList");
  if (!list) return;
  if (!list.children.length)
    for (const id of LIBRARY_FEATURES) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = id;
      box.addEventListener("change", () => {
        const picked = new Set(libraryPicks);
        if (box.checked) picked.add(id);
        else picked.delete(id);
        libraryPicks = LIBRARY_FEATURES.filter((x) => picked.has(x));
        renderFeatureLibrary();
      });
      label.append(box, " " + FEATURE_LABELS[id.replace(/-(?=[^-]+$)/, ":")]);
      list.append(label);
    }
  const full = libraryPicks.length >= MAX_LIBRARY_FEATURES;
  for (const box of list.querySelectorAll("input")) {
    box.checked = libraryPicks.includes(box.value);
    box.disabled = busy || (full && !box.checked);
  }
  const count = $("featureLibraryCount");
  const text =
    libraryPicks.length +
    " of " +
    MAX_LIBRARY_FEATURES +
    " picked" +
    (full ? ". Untick one to choose a different feature." : ".");
  if (count && count.textContent !== text) count.textContent = text;
  renderSectionOption();
}
// Catalog picks aren't in the section contract, so a site with picks is
// built as a regular page. While any pick is chosen the editable-sections
// box shows unticked and disabled with a note; removing the last pick puts
// back whatever the person had chosen (Dot #122).
let sectionOptionLocked = false;
let sectionPreference = false;
function renderSectionOption() {
  const box = $("editableSections");
  const note = $("sectionOptionNote");
  if (!box) return;
  const locked = libraryPicks.length > 0;
  if (locked && !sectionOptionLocked) {
    sectionPreference = box.checked;
    box.checked = false;
  } else if (!locked && sectionOptionLocked) box.checked = sectionPreference;
  sectionOptionLocked = locked;
  box.disabled = busy || locked;
  const text = locked
    ? "Not available with library features: they build a regular page without section editing. Untick the features to build editable sections."
    : "";
  if (note && note.textContent !== text) note.textContent = text;
}
function renderReferences() {
  const list = $("referenceList");
  list.replaceChildren();
  for (const [index, e] of references.entries()) {
    const p = document.createElement("p");
    p.textContent =
      (index === 0 ? "Primary: " : "Additional: ") +
      e.source +
      (e.readBy === "browser"
        ? " · Read with Cloudflare's browser (the site blocked a plain request or needed scripts)"
        : "") +
      (e.coverage === "partial"
        ? " · Partial source evidence only — page exceeded the analysis limit"
        : e.observations?.visual
          ? " · Browser layout measured"
          : e.projectionStatus === "signals-only"
            ? " · Source signals only — browser layout not measured"
            : " · Source signals ready");
    const trait = document.createElement("input");
    trait.type = "text";
    trait.className = "reference-trait";
    trait.disabled = busy;
    trait.value = e.trait || "";
    trait.placeholder = "What to borrow…";
    trait.setAttribute("aria-label", "What to borrow from " + e.source);
    trait.addEventListener("input", () => {
      e.trait = trait.value;
    });
    p.append(trait);
    const features = e.observations?.features ?? [];
    if (Array.isArray(e.observations?.features) && !features.length) {
      const none = document.createElement("small");
      none.className = "reference-features-note";
      none.textContent =
        "No specific features were detected on this site. Its overall look will still guide your design.";
      p.append(none);
    }
    if (features.length) {
      // Features detected on this site; ticked ones become sections of the
      // user's site. Labels come from Liveward's own catalog, never the site.
      const group = document.createElement("fieldset");
      group.className = "reference-features";
      const legend = document.createElement("legend");
      legend.textContent = "Features to borrow";
      const note = document.createElement("small");
      note.className = "reference-features-note";
      note.id = "reference-features-note-" + index;
      note.textContent =
        "Detected automatically, so some parts may be missed or mislabelled. Ticks add or reshape sections; your note above guides the look. Ticked features are design requests: check the preview to see how each was built. Forms are layout only until you connect them.";
      group.setAttribute("aria-describedby", note.id);
      group.append(legend, note);
      // Too-close guard: say so when most of this site is ticked. The
      // server applies the same rule (tooClose) when it builds the request.
      const close = document.createElement("small");
      close.className = "reference-close-note";
      close.setAttribute("role", "status");
      const updateClose = () => {
        close.textContent = tooClose((e.borrow ?? []).length, features.length)
          ? "You've picked a lot of this site, so Liveward will aim for different colors, fonts and section order to keep your site your own. Check the preview."
          : "";
      };
      for (const f of features) {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = (e.borrow ?? []).includes(f.id);
        box.disabled = busy;
        box.addEventListener("change", () => {
          const picked = new Set(e.borrow ?? []);
          if (box.checked) picked.add(f.id);
          else picked.delete(f.id);
          e.borrow = features.map((x) => x.id).filter((id) => picked.has(id));
          updateClose();
        });
        label.append(box, " " + (FEATURE_LABELS[f.pattern + ":" + f.variant] ?? f.pattern));
        group.append(label);
      }
      updateClose();
      group.append(close);
      p.append(group);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.disabled = busy;
    remove.setAttribute("aria-label", "Remove inspiration " + e.source);
    remove.onclick = () => {
      if (busy) return;
      references = references.filter((_, i) => i !== index);
      renderReferences();
      referenceStatus("Website removed. You can add another.");
    };
    list.append(p, remove);
  }
  for (const failed of failedReferences) {
    const p = document.createElement("p");
    p.textContent = "Could not add " + failed.source + ": " + failed.message;
    const trait = document.createElement("input");
    trait.type = "text";
    trait.className = "reference-trait";
    trait.disabled = busy;
    trait.value = failed.trait || "";
    trait.placeholder = "What to borrow instead (optional)";
    trait.setAttribute("aria-label", "What to borrow instead from " + failed.source);
    trait.addEventListener("input", () => {
      failed.trait = trait.value;
    });
    p.append(trait);
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.disabled = busy;
    dismiss.setAttribute("aria-label", "Dismiss failed inspiration " + failed.source);
    dismiss.onclick = () => {
      if (busy) return;
      failedReferences = failedReferences.filter((f) => f !== failed);
      renderReferences();
      referenceStatus("Failed website dismissed.");
    };
    list.append(p, dismiss);
  }
  if (!references.length && !failedReferences.length)
    list.textContent = "No inspiration yet — add a website for more tailored design.";
  renderFeatureLibrary();
  updateCreationReady();
}
async function addInspiration() {
  if (busy) return;
  if (references.length >= 3) return referenceStatus("You can add up to three websites.");
  if (!$("referenceConsent").checked) {
    referenceStatus("Confirm permission to use your selected websites.");
    $("referenceConsent").focus();
    return;
  }
  const entered = $("referenceUrl").value.trim();
  const url = entered && !/^[a-z][a-z0-9+.-]*:\/\//i.test(entered) ? "https://" + entered : entered;
  if (!url) {
    referenceStatus("Enter another website link.");
    $("referenceUrl").focus();
    return;
  }
  setBusy(true);
  referenceStatus(
    "Verifying public DNS and analyzing website inspiration… If the site blocks a plain request, this can take up to half a minute.",
  );
  try {
    const data = await api("references", { url, authorized: true });
    if (references.some((e) => e.source === data.evidence.source)) {
      // A retry that lands on an already-added reference still clears the
      // stale failure for that page before reporting the duplicate.
      clearFailedReferences(url, data.evidence.source);
      renderReferences();
      return referenceStatus("This website is already added. Try a different link.");
    }
    if (data.evidence.coverage === "partial") {
      data.evidence.projectionStatus = "signals-only";
    } else if (data.projection) {
      referenceStatus("Measuring desktop and mobile reference layouts…");
      const visual = await analyzeProjection(data.projection);
      if (visual) {
        data.evidence.observations = { ...data.evidence.observations, visual };
        data.evidence.projectionStatus = "measured";
      } else {
        // The browser measurement fell back to static signals; say so on the
        // entry instead of showing the reference as fully measured.
        data.evidence.projectionStatus = "signals-only";
      }
    } else {
      // The API reported projectionStatus "unavailable" (or no projection
      // was supplied at all): source signals only, never measured. A
      // missing or failed projection must never be displayed as measured.
      data.evidence.projectionStatus = "signals-only";
    }
    if (data.readBy === "browser") data.evidence.readBy = "browser";
    // The trait is a working input: what to borrow from this reference.
    data.evidence.trait = $("referenceTrait").value.trim();
    references = [...references, data.evidence];
    // Clear by both the submitted URL and the final evidence source, so a
    // redirect (or query/fragment/trailing-slash normalization) does not
    // leave a stale failure behind after a successful retry.
    clearFailedReferences(url, data.evidence.source);
    $("referenceUrl").value = "";
    $("referenceTrait").value = "";
    // Confirmation applies to the inspiration websites selected in this session.
    renderReferences();
    referenceStatus(
      data.evidence.coverage === "partial"
        ? "Website added with partial source evidence. Browser layout was not measured."
        : references.length === 3
          ? "All three websites added."
          : "Website added. Enter another link to add more inspiration.",
    );
  } catch (e) {
    // Keep the failure on the reference entry, not only in the transient
    // status line, so generation later states how many sites were used.
    recordFailedReference(url, e.message);
    renderReferences();
    referenceStatus(e.message + " Previously added websites are unchanged.");
  } finally {
    setBusy(false);
    if (references.length < 3) $("referenceUrl").focus();
  }
}
// --- Creation readiness & auth gate -----------------------------------------
function updateCreationReady() {
  const hasSummary = Boolean($("prompt").value.trim());
  const auth = pilotTokenPresent();
  // Without the token, Create stays clickable and opens the Pilot access
  // panel, so the gate is discoverable (V0.5.2 hid the token field).
  $("generate").disabled = busy || !hasSummary;
  $("refine").disabled = busy || !hasSummary || !auth || draftRevision === 0;
  $("creationHint").textContent = !hasSummary
    ? "Describe your project first."
    : !auth
      ? "Enter the founder pilot token (person icon, top right) to generate or refine."
      : !references.length
        ? "Ready to generate. Add inspiration to influence the design and outcome."
        : "Ready to generate with your selected website inspiration.";
  $("addReference").textContent = references.length
    ? "Add another (optional)"
    : "Add inspiration (recommended)";
  $("addReference").disabled = busy || references.length >= 3;
  $("referenceUrl").disabled = busy || references.length >= 3;
  $("insertArtwork").disabled = busy || !$("artwork").value;
  $("referenceCount").textContent = references.length + " of 3 websites added";
}
function updateAuthState() {
  $("signinState").textContent = pilotTokenPresent()
    ? "Founder pilot token entered — generation and refinement are enabled. This is not account sign-in."
    : "Founder pilot token not entered — enter it to generate or refine.";
  updateCreationReady();
}
// --- Images, import, export, sample ------------------------------------------
function insertImage(src, alt) {
  // Insert into the pending code buffer when one exists, so typing is not lost.
  const base = pendingCode ?? html;
  if (!complete(base)) throw Error("Complete the HTML document first.");
  const escaped = alt
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  if (!/<\/body\s*>/i.test(base)) throw Error("Add a closing body tag first.");
  const next = base.replace(
    /<\/body\s*>/i,
    '<figure style="max-width:1120px;margin:48px auto;padding:0 24px"><img alt="' +
      escaped +
      '" src="' +
      src +
      '" style="display:block;width:100%;height:auto;object-fit:cover"></figure></body>',
  );
  if (!complete(next))
    throw Error("Image would exceed the 160 KB document limit. Remove another asset first.");
  commitDraft(next, "Added image");
}
function tab(code) {
  $("code").hidden = !code;
  $("preview").hidden = code;
  $("showCode").setAttribute("aria-pressed", String(code));
  $("showPreview").setAttribute("aria-pressed", String(!code));
  revealPreview();
}
function mobile(on) {
  $("preview").classList.toggle("mobile", on);
  $("mobile").setAttribute("aria-pressed", String(on));
  $("desktop").setAttribute("aria-pressed", String(!on));
  $("viewportLabel").textContent = on ? "Viewing mobile preview" : "Viewing desktop preview";
}
function selectTab(name) {
  for (const tabName of ["Design", "Sections", "Refine"]) {
    $("tab" + tabName).setAttribute("aria-selected", String(tabName === name));
    $(tabName.toLowerCase() + "Panel").hidden = tabName !== name;
  }
  if (name === "Sections") renderSectionsOutline();
}
// --- Session projects (UI shell; persistence is #60) -------------------------
function snapshotProject() {
  return {
    id: currentProjectId ?? crypto.randomUUID(),
    name: businessName() || "Untitled website",
    brief: savedBrief,
    businessName: businessName(),
    // Pending (unsaved) working inputs — switching projects must not discard
    // them. A typed-only brief has no saved brief yet, so the pending prompt
    // is what preserves it.
    pendingPrompt: $("prompt").value,
    pendingRefine: $("refineInput").value,
    lastSubmittedInstruction,
    candidate: candidate ? JSON.parse(JSON.stringify(candidate)) : null,
    pendingCode,
    failedReferences: JSON.parse(JSON.stringify(failedReferences)),
    references: JSON.parse(JSON.stringify(references)),
    libraryPicks: [...libraryPicks],
    html,
    revision: draftRevision,
    revisionSeq,
    history: JSON.parse(JSON.stringify(draftHistory)),
    future: JSON.parse(JSON.stringify(draftFuture)),
    liveRevision,
    liveUrl,
    livePublishedAt,
    publishedReleases: JSON.parse(JSON.stringify(publishedReleases)),
    // Revisions whose publish outcome was never confirmed: the release may
    // or may not exist, so no revision of the project may be published
    // while any outcome is unresolved.
    unknownPublishes: JSON.parse(JSON.stringify(unknownPublishes)),
  };
}
function saveCurrentProject() {
  // Save whenever there is anything to keep — including a typed-only brief
  // (no saved brief, no draft, no project id yet).
  if (
    !currentProjectId &&
    draftRevision === 0 &&
    !savedBrief &&
    !$("prompt").value.trim() &&
    !$("refineInput").value.trim() &&
    !candidate &&
    pendingCode === null
  )
    return;
  const snapshot = snapshotProject();
  currentProjectId = snapshot.id;
  const index = projects.findIndex((p) => p.id === snapshot.id);
  if (index >= 0) projects[index] = snapshot;
  else projects.push(snapshot);
}
function loadProject(project) {
  if (busy) {
    status("Wait for the current operation to finish before switching projects.");
    return;
  }
  closeSectionEditor("switched");
  photoAltDrafts.clear();
  saveCurrentProject();
  currentProjectId = project.id;
  savedBrief = project.brief;
  references = JSON.parse(JSON.stringify(project.references));
  failedReferences = JSON.parse(JSON.stringify(project.failedReferences ?? []));
  libraryPicks = (project.libraryPicks ?? []).filter((id) => LIBRARY_FEATURES.includes(id));
  html = project.html;
  committedHtml = html;
  draftRevision = project.revision;
  revisionSeq = project.revisionSeq ?? project.revision;
  draftHistory = JSON.parse(JSON.stringify(project.history));
  draftFuture = JSON.parse(JSON.stringify(project.future));
  liveRevision = project.liveRevision;
  liveUrl = project.liveUrl;
  livePublishedAt = project.livePublishedAt;
  publishedReleases = JSON.parse(JSON.stringify(project.publishedReleases ?? []));
  unknownPublishes = JSON.parse(JSON.stringify(project.unknownPublishes ?? {}));
  candidate = project.candidate ? JSON.parse(JSON.stringify(project.candidate)) : null;
  pendingCode = project.pendingCode ?? null;
  lastGoodHtml = html;
  $("prompt").value = project.pendingPrompt ?? savedBrief;
  $("title").value = project.businessName;
  $("refineInput").value = project.pendingRefine ?? "";
  lastSubmittedInstruction = project.lastSubmittedInstruction ?? "";
  $("code").value = pendingCode ?? html;
  if (candidate) {
    $("candidateDetail").textContent =
      "Based on draft revision " +
      candidate.baseRevision +
      ". The draft is unchanged until you apply it.";
    $("candidatePanel").hidden = false;
    $("candidateError").textContent = "";
  } else {
    hideCandidate();
  }
  unpublishArmedId = null;
  renderPublished();
  renderReferences();
  render();
  showStage(draftRevision > 0 ? "editor" : "landing");
  status("Opened " + project.name + ".");
}
// Blank workspace WITHOUT saving. newProject saves first; deleting the
// current project uses this directly so the deleted project is not saved back.
function resetWorkspace(why = "switched") {
  closeSectionEditor(why);
  photoAltDrafts.clear();
  currentProjectId = null;
  savedBrief = "";
  references = [];
  failedReferences = [];
  libraryPicks = [];
  html = embedArtwork(SAMPLE);
  committedHtml = html;
  pendingCode = null;
  draftRevision = 0;
  revisionSeq = 0;
  draftHistory = [];
  draftFuture = [];
  liveRevision = null;
  liveUrl = "";
  livePublishedAt = "";
  publishedReleases = [];
  unknownPublishes = {};
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  $("prompt").value = "";
  $("title").value = "";
  $("refineInput").value = "";
  lastSubmittedInstruction = "";
  unpublishArmedId = null;
  renderPublished();
  renderReferences();
  render();
  showStage("landing");
}
function newProject() {
  if (busy) {
    status("Wait for the current operation to finish before starting a new website.");
    return;
  }
  // The current project — including any pending brief, refinement, candidate
  // or uncommitted code — is saved first, so nothing is lost.
  saveCurrentProject();
  resetWorkspace("new");
  status("Started a new website. Your previous project is kept in this session's list.");
}
function renderProjects() {
  const list = $("projectsList");
  list.replaceChildren();
  if (!projects.length) {
    const p = document.createElement("p");
    p.textContent = "No projects yet. Create your first website.";
    list.append(p);
    return;
  }
  for (const project of projects) {
    const card = document.createElement("div");
    card.className = "card";
    const heading = document.createElement("h2");
    heading.textContent = project.name;
    const meta = document.createElement("p");
    meta.textContent =
      "Draft " +
      project.revision +
      " · " +
      (project.liveRevision === null ? "Not live" : "Published revision " + project.liveRevision);
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open draft";
    open.onclick = () => loadProject(project);
    const remove = document.createElement("button");
    remove.type = "button";
    // Two-step destructive confirmation. Deleting removes the project from
    // this session only — it never unpublishes anything. Published releases
    // stay live at their URLs, so the confirm names them.
    remove.textContent = deleteArmedId === project.id ? "Click again to confirm delete" : "Delete";
    remove.onclick = () => {
      if (busy) {
        status("Wait for the current operation to finish before deleting a project.");
        return;
      }
      if (deleteArmedId !== project.id) {
        deleteArmedId = project.id;
        const live = (project.publishedReleases ?? []).length;
        status(
          "Delete '" +
            project.name +
            "'? This removes the project from this session only — it does not unpublish anything." +
            (live
              ? " " +
                live +
                " release(s) stay live at their URLs; save their links first, because this session's record of them will be removed."
              : ""),
        );
        renderProjects();
        return;
      }
      deleteArmedId = null;
      const wasCurrent = currentProjectId === project.id;
      projects = projects.filter((p) => p.id !== project.id);
      if (wasCurrent) {
        // Reset WITHOUT saving: saveCurrentProject would resurrect the
        // project we just deleted.
        currentProjectId = null;
        resetWorkspace("deleted");
      }
      renderProjects();
      status("Project deleted from this session. Published releases stay live at their URLs.");
    };
    card.append(heading, meta, open, remove);
    list.append(card);
  }
}
// --- Event wiring --------------------------------------------------------------
$("generate").onclick = () => createWebsite();
$("refine").onclick = () => refineWebsite();
$("candidateApply").onclick = () => applyCandidate();
$("candidateDiscard").onclick = () => discardCandidate();
$("reviewButton").onclick = () => openReview();
$("editButton").onclick = () => showStage("editor");
$("publish").onclick = () => openPublishDialog();
$("publishConfirm").onclick = () => confirmPublish();
$("publishCancel").onclick = () => {
  pinnedPublish = null;
  $("publishDialog").hidden = true;
  $("publish").focus();
};
$("undoButton").onclick = () => undo();
$("redoButton").onclick = () => redo();
$("corruptRestore").onclick = () => recoverLastGood();
$("corruptSample").onclick = () => recoverSample();
$("corruptFresh").onclick = () => recoverFresh();
$("homeButton").onclick = () => showStage("landing");
$("projectsButton").onclick = () => {
  if (busy) {
    status("Wait for the current operation to finish before switching projects.");
    return;
  }
  saveCurrentProject();
  renderProjects();
  showStage("projects");
};
$("newProjectButton").onclick = () => newProject();
function openPilotAccess() {
  $("profilePanel").hidden = false;
  $("profileButton").setAttribute("aria-expanded", "true");
  $("token").focus();
}
$("profileButton").onclick = () => {
  const panel = $("profilePanel");
  panel.hidden = !panel.hidden;
  $("profileButton").setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) $("token").focus();
};
$("profileClose").onclick = () => {
  $("profilePanel").hidden = true;
  $("profileButton").setAttribute("aria-expanded", "false");
  $("profileButton").focus();
};
$("token").addEventListener("input", updateAuthState);
$("flowBrief").onclick = () => showStage("landing");
$("flowCustomize").onclick = () => {
  if (draftRevision > 0) showStage("editor");
};
$("flowReview").onclick = () => openReview();
$("optionsToggle").onclick = () => {
  const options = $("options");
  options.hidden = !options.hidden;
  $("optionsToggle").setAttribute("aria-expanded", String(!options.hidden));
};
$("prompt").addEventListener("input", handleBriefInput);
$("refineInput").addEventListener("input", () => {
  $("unsavedRefine").hidden = $("refineInput").value === lastSubmittedInstruction;
});
$("search").addEventListener("input", renderGallery);
$("galleryReplaceConfirm").onclick = () => {
  if (pendingStarter >= 0) applyStarter(pendingStarter);
};
$("galleryReplaceCancel").onclick = () => {
  pendingStarter = -1;
  $("galleryReplace").hidden = true;
  $("prompt").focus();
};
$("clarificationAdd").onclick = () => {
  const goal = $("clarificationGoal").value.trim().replace(/\.+$/, "");
  if (goal) {
    const base = $("prompt").value.trim();
    $("prompt").value = base + (base ? " " : "") + "The site should help visitors " + goal + ".";
  }
  $("clarificationGoal").value = "";
  $("clarification").hidden = true;
  clarificationDismissedFor = $("prompt").value.trim();
  handleBriefInput();
  renderGallery();
  $("prompt").focus();
};
$("clarificationDismiss").onclick = () => {
  clarificationDismissedFor = $("prompt").value.trim();
  $("clarification").hidden = true;
  $("prompt").focus();
};
$("tabDesign").onclick = () => selectTab("Design");
$("tabSections").onclick = () => selectTab("Sections");
$("tabRefine").onclick = () => selectTab("Refine");
$("showCode").onclick = () => tab(true);
$("showPreview").onclick = () => tab(false);
$("mobile").onclick = () => mobile(true);
$("desktop").onclick = () => mobile(false);
$("sample").onclick = () => {
  html = embedArtwork(SAMPLE);
  committedHtml = html;
  pendingCode = null;
  draftRevision = 0;
  draftHistory = [];
  draftFuture = [];
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  render();
  status("Sample loaded.");
};
// Typing in the code editor stages a pending buffer: the preview follows the
// buffer, but the committed document (and lastGood) are untouched until the
// buffer is committed (change) or discarded. Review/Publish are blocked while
// a buffer is pending.
$("code").oninput = () => {
  pendingCode = $("code").value;
  render();
};
$("code").addEventListener("change", () => {
  const next = pendingCode ?? $("code").value;
  pendingCode = null;
  if (next === committedHtml) {
    render();
    return;
  }
  if (complete(next)) commitDraft(next, "Edited HTML", committedHtml);
  else {
    // Preserve the invalid text in the editor for recovery: the draft is
    // unchanged, but the text stays visible and editable.
    pendingCode = next;
    render();
    status(
      "The HTML is not a complete document, so the draft is unchanged. Your text is preserved in the editor — fix it, or discard the uncommitted edits.",
    );
  }
});
$("discardCode").onclick = () => {
  pendingCode = null;
  $("code").value = html;
  render();
  status("Uncommitted edits discarded. The draft is unchanged.");
};
$("import").onchange = async () => {
  const file = $("import").files[0];
  if (!file) return;
  if (file.size > 160000) {
    status("HTML file exceeds the pilot limit.");
    $("import").value = "";
    return;
  }
  try {
    const value = await file.text();
    const check = validateDraft(value);
    if (!check.ok) throw new Error("The imported file is invalid (" + check.reason + ").");
    commitDraft(value, "Imported HTML");
    status("HTML imported.");
  } catch (e) {
    showCorrupt(e.message + " The current draft is unchanged.");
    status(e.message);
  } finally {
    $("import").value = "";
  }
};
$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([repairDocument(html).html], { type: "text/html" }));
  a.download = "liveward-website.html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("insertArtwork").onclick = () => {
  if (!$("artwork").value) {
    status("Choose an artwork first.");
    return;
  }
  try {
    insertImage(
      embedArtwork("liveward-asset:" + $("artwork").value),
      $("artwork").value + " illustration",
    );
    status("Original artwork inserted near the end of the page. Edit HTML to reposition.");
  } catch (e) {
    status(e.message);
  }
};
// Compresses an uploaded image in the browser (nothing is sent anywhere):
// JPEG, PNG or WebP under 8 MB, scaled to at most 1000 px, WebP at 0.72.
async function compressUpload(file) {
  if (
    !file ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 8000000
  )
    throw Error("Choose a JPEG, PNG or WebP under 8 MB.");
  // Honour the camera's EXIF orientation, and refuse images too large to
  // decode safely on a phone (LW121 Muse P3).
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  if (bitmap.width * bitmap.height > 40000000) {
    bitmap.close();
    throw Error("That image is too large to process. Choose one under 40 megapixels.");
  }
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const src = canvas.toDataURL("image/webp", 0.72);
  if (!/^data:image\/(?:webp|png|jpeg);base64,/.test(src)) throw Error("Image conversion failed.");
  return { src, width: canvas.width, height: canvas.height };
}
$("imageUpload").onchange = async () => {
  const file = $("imageUpload").files[0];
  if (!file) return;
  setBusy(true);
  try {
    const { src } = await compressUpload(file);
    insertImage(src, file.name.replace(/\.[^.]+$/, ""));
    status("Image compressed and embedded locally. Edit HTML to reposition.");
  } catch (e) {
    status(e.message);
  } finally {
    $("imageUpload").value = "";
    setBusy(false);
  }
};
$("artwork").addEventListener("change", updateCreationReady);
$("addReference").onclick = addInspiration;
$("referenceUrl").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void addInspiration();
  }
});
$("clearReferences").onclick = () => {
  references = [];
  failedReferences = [];
  libraryPicks = [];
  renderReferences();
  $("referenceConsent").checked = false;
  referenceStatus("Inspiration websites and library picks cleared.");
};
// --- Startup -------------------------------------------------------------------
renderPalettes();
renderGallery();
render();
fetch("/api/model-default")
  .then((r) => {
    if (!r.ok) throw Error("Default unavailable");
    return r.json();
  })
  .then((r) => {
    $("model").options[0].textContent = "Default · " + r.label;
  })
  .catch(() => {
    $("model").options[0].textContent = "Default · Unavailable";
  });
fetch("/api/health")
  .then((r) => r.json())
  .then((r) => {
    sectionEditingAvailable = r.sectionEditing === true;
    $("sectionOption").hidden = !sectionEditingAvailable;
    sectionRefineAvailable = sectionEditingAvailable && r.sectionRefine === true;
    $("health").textContent = r.configured
      ? "Pilot ready · v" + (r.version ?? "unknown")
      : "Cloud setup required";
  })
  .catch(() => {
    $("health").textContent = "Cloud service unavailable";
  });
renderReferences();
updateAuthState();
mountPublicAccount({
  client: createPublicAuthClient({ origin: globalThis.location?.origin ?? "" }),
  section: $("publicAccount"),
  state: $("publicAccountState"),
  signIn: $("publicAccountSignIn"),
  landingSignIn: $("landingGoogleSignIn"),
  refresh: $("publicAccountRefresh"),
  logout: $("publicAccountLogout"),
  details: $("publicAccountDetails"),
});
mobile(false);
enforcePublishBoundary();

// --- Section editor (#117 item 11) -----------------------------------------
// Shown in the Sections tab after an editable-sections generation. The server
// validates and renders every edit; nothing here trusts field text as HTML.
// Apply commits a normal draft revision, so Undo covers it.
function sectionStatus(message) {
  $("sectionStatus").textContent = message;
  sectionProblemShown = false;
}
function openSectionEditor(revision, sections, draftHtml) {
  sectionDraft = { revision, sections, html: draftHtml };
  selectedSection = null;
  pendingSection = null;
  $("sectionEditor").hidden = false;
  $("sectionsReadOnly").hidden = true;
  renderSectionList();
  renderSectionFields();
  sectionStatus("Select a section to edit it.");
}
function hasUnsavedSectionEdits() {
  if (!sectionDraft || !selectedSection) return false;
  const section = editor.sectionById(sectionDraft.revision, selectedSection);
  return !!pendingSection || editor.editState(section, sectionValues()).dirty;
}
// Closes the editor. `why` says what happened: "elsewhere" (the draft was
// changed outside the editor: always said), "replaced" (a new generation)
// "switched" (project switch), "new" (a new website was started) or
// "deleted" (the open project was deleted), which are said only
// when unsaved section edits are lost. The notice is shown now and also
// appended to the next status written (see status()).
function closeSectionEditor(why) {
  const wasOpen = !!sectionDraft;
  const lost = hasUnsavedSectionEdits();
  sectionDraft = null;
  selectedSection = null;
  pendingSection = null;
  sectionProblemShown = false;
  $("sectionEditor").hidden = true;
  $("sectionsReadOnly").hidden = false;
  $("sectionList").replaceChildren();
  $("sectionFields").replaceChildren();
  renderSectionSuggestion();
  if (!wasOpen) return;
  let notice = "";
  if (why === "elsewhere")
    notice =
      "Section editing is off because the draft was changed outside the section editor." +
      (lost ? " Your unsaved section edits were discarded." : "");
  else if (lost)
    notice =
      why === "replaced"
        ? "Your unsaved section edits were discarded by the new generation."
        : why === "deleted"
          ? "Section editing ended because the project was deleted, and your unsaved section edits were discarded."
          : why === "new"
            ? "Section editing ended when you started a new website, and your unsaved section edits were discarded."
            : "Section editing ended with the project switch, and your unsaved section edits were discarded.";
  if (!notice) return;
  sectionNotice = notice;
  sectionNoticeAt = Date.now();
  $("status").textContent = notice;
}
// Section edits wait while a refine candidate or uncommitted HTML exists, so
// one change never silently replaces another.
function sectionEditBlocked() {
  if (candidate) return "Apply or discard the refine candidate before editing a section.";
  if (pendingCode !== null) return "Commit or discard your HTML edits before editing a section.";
  return "";
}
function renderSectionList() {
  const items = sectionDraft.sections.map((entry) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.sectionId = entry.id;
    const title = editor.sectionById(sectionDraft.revision, entry.id)?.fields?.title;
    button.textContent = entry.label + (title ? ": " + title : "");
    button.setAttribute("aria-pressed", String(entry.id === selectedSection));
    button.disabled = busy;
    button.onclick = () => selectSection(entry.id);
    li.append(button);
    return li;
  });
  $("sectionList").replaceChildren(...items);
}
function sectionLabel(id) {
  return sectionDraft?.sections.find((e) => e.id === id)?.label ?? id;
}
function focusSectionButton(id) {
  $("sectionList").querySelector(`button[data-section-id="${id}"]`)?.focus();
}
function focusFirstSectionField() {
  $("sectionFields").querySelector("[data-field]")?.focus();
}
function selectSection(id) {
  if (busy || !sectionDraft || !editor.validSectionId(id)) return;
  if (id === selectedSection) return focusFirstSectionField();
  const lost = hasUnsavedSectionEdits() ? sectionLabel(selectedSection) : null;
  selectedSection = id;
  pendingSection = null;
  renderSectionList();
  renderSectionFields();
  render();
  focusSectionButton(id);
  const blocked = sectionEditBlocked();
  sectionStatus(
    (lost ? `Unsaved changes to ${lost} were discarded. ` : "") +
      (blocked
        ? `${sectionLabel(id)} is selected. ${blocked}`
        : `${sectionLabel(id)} is outlined in the preview. Change a field, then preview it.`),
  );
}
function renderSectionFields() {
  const section = selectedSection && editor.sectionById(sectionDraft?.revision, selectedSection);
  if (!section) {
    $("sectionFields").replaceChildren();
    updateSectionButtons();
    return;
  }
  const controls = [];
  for (const key of editor.SECTION_FIELDS[section.kind] ?? []) {
    const id = "sectionField-" + key;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = editor.FIELD_LABELS[key];
    let control;
    if (key === "ctaTarget") {
      control = document.createElement("select");
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Choose a section";
      control.append(none);
      // A button can't link to its own section.
      for (const entry of sectionDraft.sections.filter((e) => e.id !== section.id)) {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.label + " (" + entry.id + ")";
        control.append(option);
      }
    } else {
      control = document.createElement(key === "body" ? "textarea" : "input");
      if (key === "body") control.rows = 4;
    }
    control.id = id;
    control.dataset.field = key;
    control.value = section.fields?.[key] ?? "";
    control.disabled = busy;
    let count = null;
    if (editor.FIELD_LIMITS[key]) {
      count = document.createElement("p");
      count.className = "hint field-count";
      count.id = id + "-count";
      count.textContent = editor.countLabel(key, control.value);
    }
    control.oninput = () => {
      if (count) count.textContent = editor.countLabel(key, control.value);
      if (pendingSection) {
        pendingSection = null;
        render();
        sectionStatus("Your preview was cleared because you changed a field. Preview it again.");
      }
      updateSectionButtons();
    };
    controls.push(label, control);
    if (count) controls.push(count);
  }
  $("sectionFields").replaceChildren(...controls);
  updateSectionButtons();
}
function sectionValues() {
  const values = {};
  for (const control of $("sectionFields").querySelectorAll("[data-field]"))
    values[control.dataset.field] = control.value;
  return values;
}
// Shows the AI's suggested text for the pending rewrite, so the person can
// read what Apply would keep, not only see it in the preview (LW123 Muse P2-4).
function renderSectionSuggestion() {
  const suggested = pendingSection?.suggested;
  $("sectionSuggestion").hidden = !suggested;
  const rows = [];
  for (const [key, value] of Object.entries(suggested ?? {})) {
    const term = document.createElement("dt");
    term.textContent = editor.FIELD_LABELS[key] ?? key;
    const detail = document.createElement("dd");
    detail.textContent = key === "ctaTarget" ? sectionLabel(value) : value;
    rows.push(term, detail);
  }
  $("sectionSuggestionFields").replaceChildren(...rows);
}
function updateSectionButtons() {
  renderSectionSuggestion();
  const section = selectedSection && editor.sectionById(sectionDraft?.revision, selectedSection);
  const state = editor.editState(section, sectionValues());
  const problems = [...state.blanks, ...state.tooLong];
  $("sectionPreview").disabled = busy || !state.dirty || problems.length > 0;
  $("sectionApply").disabled = busy || !pendingSection;
  $("sectionCancel").disabled = busy || (!pendingSection && !state.dirty);
  // Tie each problem to its field, so a screen reader hears it there too.
  for (const control of $("sectionFields").querySelectorAll("[data-field]")) {
    const bad = problems.includes(control.dataset.field);
    const count = $(control.id + "-count");
    if (bad) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
    const described = [count ? count.id : "", bad ? "sectionStatus" : ""].filter(Boolean);
    if (described.length) control.setAttribute("aria-describedby", described.join(" "));
    else control.removeAttribute("aria-describedby");
  }
  if (problems.length) {
    sectionStatus(editor.blankMessage(state.blanks, state.tooLong));
    sectionProblemShown = true;
  } else if (sectionProblemShown) {
    // The problem is fixed: clear its message (and only that message).
    sectionProblemShown = false;
    sectionStatus(state.dirty ? "Ready to preview your change." : "");
  }
  $("sectionAi").hidden = !sectionRefineAvailable || !section;
  $("sectionRefine").disabled =
    busy || !section || state.dirty || !!pendingSection || !$("sectionInstruction").value.trim();
}
async function refineSection() {
  // A pending candidate must be applied or cancelled first, so a second
  // click never charges another attempt or loses the first preview.
  if (busy || pendingSection || !sectionDraft || !selectedSection || !sectionRefineAvailable)
    return;
  const blocked = sectionEditBlocked();
  if (blocked) return sectionStatus(blocked);
  const instruction = $("sectionInstruction").value.trim();
  if (!instruction) return sectionStatus("Describe the change you want first.");
  const opProject = currentProjectId;
  const opRevision = draftRevision;
  setBusy(true);
  sectionStatus("Rewriting this section with AI…");
  try {
    const data = await api("sections/refine", {
      // One fresh id per click: the server charges an id at most once.
      actionId: crypto.randomUUID(),
      revision: sectionDraft.revision,
      sectionId: selectedSection,
      instruction,
      model: $("model").value,
    });
    if (currentProjectId !== opProject || draftRevision !== opRevision || !sectionDraft)
      throw new Error("The draft changed while the rewrite was made, so it was not shown.");
    const check = validateDraft(data.html);
    if (!check.ok) throw new Error("The rewrite was invalid (" + check.reason + ").");
    const fields = editor.sectionById(data.revision, selectedSection)?.fields ?? {};
    const suggested = {};
    for (const key of data.changes ?? [])
      if (typeof fields[key] === "string") suggested[key] = fields[key];
    pendingSection = {
      revision: data.revision,
      sections: data.sections,
      html: data.html,
      suggested,
    };
    const names = (data.changes ?? []).map((k) => editor.FIELD_LABELS[k] ?? k).join(", ");
    sectionStatus(
      "AI suggested a new " +
        (names || "version").toLowerCase() +
        ". Previewing it now. Apply to keep it, or Cancel." +
        (data.attemptsRemaining != null
          ? " " + data.attemptsRemaining + " generations left today."
          : ""),
    );
  } catch (e) {
    // Entry requires no pending candidate and it is set only on success, so
    // a failure (network included) leaves nothing to clear (LW123 Muse P2-6).
    sectionStatus(e.message + " Your draft is unchanged.");
  } finally {
    setBusy(false);
    render();
    (pendingSection ? $("sectionApply") : $("sectionRefine")).focus();
  }
}
async function previewSection() {
  if (busy || !sectionDraft || !selectedSection) return;
  const blocked = sectionEditBlocked();
  if (blocked) return sectionStatus(blocked);
  const section = editor.sectionById(sectionDraft.revision, selectedSection);
  const state = editor.editState(section, sectionValues());
  if (state.blanks.length || state.tooLong.length)
    return sectionStatus(editor.blankMessage(state.blanks, state.tooLong));
  const changes = state.changes;
  if (!Object.keys(changes).length) return sectionStatus("Change a field before previewing.");
  const opProject = currentProjectId;
  const opRevision = draftRevision;
  setBusy(true);
  sectionStatus("Previewing…");
  try {
    const data = await api("sections/preview", {
      revision: sectionDraft.revision,
      sectionId: selectedSection,
      changes,
    });
    if (currentProjectId !== opProject || draftRevision !== opRevision || !sectionDraft)
      throw new Error("The draft changed while the preview was made.");
    const check = validateDraft(data.html);
    if (!check.ok) throw new Error("The preview was invalid (" + check.reason + ").");
    pendingSection = { revision: data.revision, sections: data.sections, html: data.html };
    sectionStatus("Previewing your change. Apply to keep it, or Cancel.");
  } catch (e) {
    pendingSection = null;
    sectionStatus(e.message + " Your draft is unchanged.");
  } finally {
    setBusy(false);
    render();
    // Preview was disabled while busy; put focus where the next step is.
    (pendingSection ? $("sectionApply") : $("sectionPreview")).focus();
  }
}
function applySection() {
  if (busy || !pendingSection || !sectionDraft) return;
  const blocked = sectionEditBlocked();
  if (blocked) return sectionStatus(blocked);
  const applied = pendingSection;
  const keep = selectedSection;
  // Point the editor at the new HTML first, so the commit's render keeps it open.
  sectionDraft = { revision: applied.revision, sections: applied.sections, html: applied.html };
  pendingSection = null;
  commitDraft(applied.html, "Edited section: " + sectionLabel(keep));
  selectedSection = keep;
  renderSectionList();
  renderSectionFields();
  render();
  focusSectionButton(keep);
  sectionStatus(
    "Change applied as draft revision " +
      draftRevision +
      ". Undo reverts it (and closes the section editor). Edits stay in this tab until you export.",
  );
  status("Section updated. Review before publishing.");
}
function cancelSection() {
  if (busy || !sectionDraft) return;
  pendingSection = null;
  renderSectionFields();
  render();
  focusFirstSectionField();
  sectionStatus("Change discarded. Your draft is unchanged.");
}
$("sectionPreview").onclick = () => previewSection();
$("sectionApply").onclick = () => applySection();
$("sectionCancel").onclick = () => cancelSection();
$("sectionInstruction").addEventListener("input", () => updateSectionButtons());
$("sectionRefine").onclick = () => refineSection();
