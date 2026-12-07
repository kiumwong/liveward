import { previewDocument, embedArtwork, repairDocument, repairSummary } from "/design.js";
import { analyzeProjection } from "/reference-visual.js";
const $ = (id) => document.getElementById(id);
const SAMPLE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunday Studio</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#2c352e;font:16px/1.6 Georgia,serif}nav{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5d8cd}main{padding:12% 7%;max-width:900px}h1{font-size:clamp(42px,8vw,88px);letter-spacing:-.06em;line-height:1;margin:20px 0}p{max-width:500px;color:#526052}small{font-family:system-ui;letter-spacing:.18em;text-transform:uppercase}.tag{display:inline-block;background:#c9d8b3;padding:12px 20px;border-radius:40px;color:#2c352e;font-family:system-ui}footer{padding:28px 7%;border-top:1px solid #d5d8cd}</style></head><body><nav><strong>Sunday Studio</strong><small>Design with intention</small></nav><main><small>Independent creative studio</small><h1>Make room for beautiful things.</h1><p>Thoughtful digital experiences for brands, people and ideas that deserve to be seen.</p><span class="tag">Explore our work</span><figure style="margin:48px 0 0"><img src="liveward-asset:botanical" alt="Original botanical illustration" style="display:block;width:100%;border-radius:4px"></figure></main><footer>Sunday Studio · A sample website</footer></body></html>';
const BLANK_DOC =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Untitled</title></head><body></body></html>';
// The twelve R8.1 starter prompts (PR #66 head d629ad94). `{name}` is replaced
// with the user's business name. Keywords drive the deterministic
// clarification heuristic — no inference is involved.
const STARTERS = [
  {
    type: "Restaurants & cafés",
    example: "Crumb & Craft",
    headline: "A café worth visiting",
    note: "Warm editorial · menu & location",
    paper: "#ead9bc",
    ink: "#76503a",
    prompt:
      "Create a premium, welcoming website for {name}, an independent café and bakery. Use warm cream, espresso brown, soft sage accents, elegant serif headings and generous whitespace. Design a full-width hero with a strong Visit us CTA, signature drinks and pastries in a visually rich menu, our story, opening hours, location and contact. Use authentic food photography or clearly marked licensed-image placeholders; never invent reviews or awards. Make the menu easy to scan on mobile and keep key actions visible.",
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
    paper: "#e3e2df",
    ink: "#373c45",
    prompt:
      "Create a sophisticated portfolio for {name}, an independent creative studio. Use an editorial grid, restrained monochrome palette, oversized typography and carefully paced whitespace. Lead with a concise positioning statement and View work CTA. Include selected case studies with project context, services, approach, an about section and inquiry form. Make the work the visual focus with original or licensed-image placeholders; do not fabricate clients, results or awards. Ensure a responsive gallery, accessible navigation and clear contact actions.",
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
    paper: "#dae6de",
    ink: "#38634f",
    prompt:
      "Create a professional local-service website for {name}. Use a fresh green and off-white palette, friendly sans-serif typography and clear, reassuring copy. Start with a strong service proposition and Request a quote CTA. Include service cards, service areas, a simple three-step process, frequently asked questions, business hours and contact options. Reserve space for genuine testimonials without inventing them. Design for mobile visitors who need quick answers, accessible buttons and a straightforward inquiry path.",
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
    paper: "#f1ded8",
    ink: "#a26f65",
    prompt:
      "Create a serene, premium beauty and wellness website for {name}. Use muted rose, warm ivory, elegant serif titles, soft organic imagery and an uncluttered layout. Include a calming hero, treatments and services with editable descriptions, practitioner introduction, what to expect, hours and contact. Give the Book an appointment CTA a prominent place; use a clearly marked placeholder if booking is not configured. Avoid unsupported health claims or invented testimonials. Ensure mobile readability and accessible contrast.",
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
    paper: "#dce0c8",
    ink: "#526139",
    prompt:
      "Create an energetic modern fitness studio website for {name}. Use bold typography, charcoal and bright lime accents with a clean, athletic visual style. Lead with an inviting Get started CTA and a clear value proposition. Include class types, an editable weekly schedule, trainer introductions, membership information placeholders, first-visit FAQs and contact. Use authentic workout imagery or licensed placeholders. Do not invent pricing, qualifications or results. Make class discovery and trial inquiries easy on mobile.",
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
    paper: "#efdfce",
    ink: "#9c6243",
    prompt:
      "Create a refined independent retail boutique website for {name}. Use a warm neutral palette, editorial typography and a spacious product-focused grid. Feature a seasonal hero, curated collections, product highlights with editable descriptions, brand story, store information and a contact or shop inquiry CTA. Use licensed product photography or labeled placeholders; do not invent inventory, prices or availability. Make it mobile-first, with a simple browsing experience; treat checkout as a future integration rather than a functioning feature.",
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
    paper: "#e8d8e2",
    ink: "#765773",
    prompt:
      "Create a beautiful floral studio website for {name}. Use a botanical palette, sophisticated serif typography, airy compositions and authentic flower imagery or licensed placeholders. Feature seasonal arrangements, occasion categories, wedding and event floral services, a behind-the-scenes story and an inquiry CTA. Include delivery or pickup information placeholders, contact and FAQs. Do not invent availability or prices. Design a responsive gallery that makes it easy to browse and request a custom arrangement.",
    keywords: ["florist", "flower", "bouquet", "floral", "wedding flowers", "arrangement"],
  },
  {
    type: "Professional services",
    example: "Oak Advisory",
    headline: "Professional services, made clear",
    note: "Confident · expertise & consultations",
    paper: "#dce5ee",
    ink: "#3a5376",
    prompt:
      "Create a polished professional-services website for {name}. Use navy, ivory and restrained accent colors, crisp typography and a structured layout. Begin with a clear statement of whom we help and a Schedule a consultation CTA. Include expertise areas, process, team introductions, relevant credentials placeholders, helpful FAQs and an inquiry form. Avoid fabricated credentials, client names and outcomes. Optimize for trust, readability and accessible mobile navigation.",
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
    paper: "#e9e4da",
    ink: "#6f7065",
    prompt:
      "Create an elegant real estate website for {name}. Use architectural photography or labeled licensed placeholders, warm stone tones, a restrained editorial grid and confident typography. Include a location-oriented hero, featured-property cards with editable details, neighborhoods, buyer and seller services, agent introduction and a contact CTA. Label all sample listings as placeholders and never invent current availability or pricing. Make property browsing and inquiries intuitive on mobile.",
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
    paper: "#d9e7e8",
    ink: "#376b74",
    prompt:
      "Create an inviting boutique hotel website for {name}. Use coastal blues, warm neutrals, elegant headings and immersive licensed photography or clearly labeled placeholders. Feature an atmospheric hero, room types, amenities, local experiences, location, check-in information and a Check availability CTA. Keep booking and rates as clearly labeled placeholders unless configured. Do not invent guest reviews, awards or availability. Prioritize responsive image layouts and a clear mobile inquiry journey.",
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
    paper: "#f0ded9",
    ink: "#a16d77",
    prompt:
      "Create a refined events and wedding planning website for {name}. Use muted blush, champagne and deep plum accents, elegant serif headings and editorial photography or licensed placeholders. Include an emotional hero, event services, an inspiration gallery, planning process, about section, FAQs and a clear consultation inquiry. Do not invent past clients or testimonial quotes. Make it effortless for mobile visitors to understand offerings and share event details.",
    keywords: ["wedding", "event", "party", "celebrat", "planner", "venue", "cater"],
  },
  {
    type: "Education & tutoring",
    example: "Bright Path",
    headline: "Make learning feel achievable",
    note: "Bright & accessible · programs & enrollment",
    paper: "#dce5d1",
    ink: "#537e5e",
    prompt:
      "Create a welcoming education and tutoring website for {name}. Use cheerful but restrained colors, friendly typography and a clean, accessible layout. Lead with a clear learning proposition and a Request information CTA. Include programs by subject or age, learning approach, educator profiles, enrollment process, FAQs and contact. Use editable placeholders for credentials, pricing and schedules; do not invent student results. Make it easy for families to navigate on mobile and understand next steps.",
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
let html = embedArtwork(SAMPLE),
  busy = false;
let references = [];
// Websites that could not be analyzed. They stay visible in the reference
// list (with the failure reason) until dismissed or added successfully, so a
// failed add is not lost after the transient status line changes.
let failedReferences = [];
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
let draftRevision = 0;
let draftHistory = [];
let draftFuture = [];
let liveRevision = null;
let liveUrl = "";
let livePublishedAt = "";
let candidate = null;
let lastGoodHtml = html;
let committedHtml = html;
let selectedStarter = -1;
let pendingStarter = -1;
let clarificationFor = "";
let clarificationDismissedFor = "";
let lastSubmittedInstruction = "";
let pinnedPublish = null;
let currentStage = "landing";
let currentProjectId = null;
let projects = [];
let unpublishArmed = false;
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
function signedIn() {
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
    const shown = candidate ? candidate.html : html;
    const repaired = repairDocument(shown);
    $("qualityReport").textContent = repairSummary(report ?? repaired.report);
    $("preview").srcdoc = previewDocument(repaired.html);
    if ($("code").value !== html) $("code").value = html;
    if (!candidate && complete(html)) lastGoodHtml = html;
    updateLabels();
  } catch (e) {
    showCorrupt("The draft could not be rendered: " + e.message);
  }
}
function status(message) {
  $("status").textContent = message;
}
function referenceStatus(message) {
  $("referenceStatus").textContent = message;
}
function setBusy(v) {
  busy = v;
  for (const id of [
    "generate",
    "refine",
    "refineInput",
    "publish",
    "publishConfirm",
    "candidateApply",
    "candidateDiscard",
    "reviewButton",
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
    "referenceConsent",
    "addReference",
    "clearReferences",
  ])
    $(id).disabled = v;
  for (const button of $("referenceList").querySelectorAll("button")) button.disabled = v;
  updateCreationReady();
}
async function api(path, body, onProgress) {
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
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("The server returned an unexpected response (HTTP " + res.status + ").");
  }
  if (!res.ok) {
    const e = new Error(data.error || "Request failed");
    e.details = data;
    throw e;
  }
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
    throw e;
  }
  return result.data;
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
    draftRevision > 0 ? "Draft revision " + draftRevision : "Sample preview — no draft yet";
  $("liveState").textContent =
    liveRevision === null
      ? "Not live"
      : "Live: revision " + liveRevision + ", published " + livePublishedAt;
  $("undoButton").disabled = busy || !draftHistory.length;
  $("redoButton").disabled = busy || !draftFuture.length;
  $("savedBriefBox").hidden = !savedBrief;
  if (savedBrief) {
    $("savedBriefText").textContent = "Saved brief: " + savedBrief;
    $("savedBriefRefs").textContent =
      references.length === 0
        ? "No inspiration websites saved."
        : references.length + " inspiration website(s) saved.";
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
  $("flowReview").disabled = draftRevision === 0;
  $("flowBrief").classList.toggle("current", currentStage === "landing");
  $("flowCustomize").classList.toggle("current", currentStage === "editor");
  $("flowReview").classList.toggle("current", currentStage === "review");
}
function showStage(name) {
  currentStage = name;
  $("landing").hidden = name !== "landing";
  $("editor").hidden = name !== "editor";
  $("reviewStage").hidden = name !== "review";
  $("projectsView").hidden = name !== "projects";
  updateFlow();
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
    button.setAttribute("aria-pressed", String(selectedStarter === i));
    button.setAttribute("aria-label", "Use the " + s.type + " template: " + s.headline);
    button.innerHTML =
      '<span class="starter-art" style="background:' +
      s.paper +
      ";color:" +
      s.ink +
      '" aria-hidden="true">' +
      escapeHtml(s.example) +
      "</span>" +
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
  selectedStarter = i;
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
    render();
    return;
  }
  if (draftRevision > 0) draftHistory.push({ html: baseHtml, revision: draftRevision, note });
  draftFuture = [];
  html = newHtml;
  committedHtml = newHtml;
  draftRevision += 1;
  voidPublishConfirmation(
    "The draft changed to revision " + draftRevision + " after confirmation.",
  );
  render();
}
function undo() {
  if (busy || !draftHistory.length) return;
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
  hideCorrupt();
  render();
  status("Restored the last good draft.");
}
function recoverSample() {
  html = embedArtwork(SAMPLE);
  committedHtml = html;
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
  if (!signedIn()) return status("Sign in with your invite to generate.");
  saveBrief();
  setBusy(true);
  showMetrics(null);
  startActivity("Generating website");
  status("Generating…");
  try {
    const data = await api("generate", { prompt, model: $("model").value, references }, activity);
    const check = validateDraft(data.html);
    if (!check.ok)
      throw new Error(
        "The generated website was invalid (" +
          check.reason +
          "). Your previous draft is unchanged.",
      );
    commitDraft(data.html, "Generated website");
    render(data.quality);
    showMetrics(data);
    status(
      "Website generated with " +
        data.model +
        "." +
        referenceShortfall() +
        " Review before publishing.",
    );
    endActivity(true, "Preview updated. Review your website." + referenceShortfall());
    showStage("editor");
  } catch (e) {
    showMetrics(e.details);
    status(e.message + " Your previous draft is unchanged.");
    endActivity(false, e.message + " Your previous draft is unchanged.");
  } finally {
    setBusy(false);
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
  if (!signedIn()) {
    $("refineError").textContent = "Sign in with your invite to refine.";
    return;
  }
  $("refineError").textContent = "";
  lastSubmittedInstruction = instruction;
  setBusy(true);
  showMetrics(null);
  startActivity("Refining website");
  status("Refining…");
  try {
    const data = await api(
      "generate",
      { prompt: instruction, model: $("model").value, references, html },
      activity,
    );
    const check = validateDraft(data.html);
    if (!check.ok)
      throw new Error(
        "The refinement was invalid (" +
          check.reason +
          "). Your draft and instruction are unchanged.",
      );
    candidate = { html: data.html, baseRevision: draftRevision, instruction };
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
      : "Live: revision " + liveRevision + ", published " + livePublishedAt + ", " + liveUrl;
  const note = $("reviewCandidateNote");
  note.hidden = false;
  note.textContent =
    "No pending candidate — this review names draft revision " +
    draftRevision +
    " only. A candidate is never published until you apply it.";
  $("reviewSavedBrief").textContent = savedBrief
    ? "Saved brief: " + savedBrief
    : "No saved brief yet.";
}
function openPublishDialog() {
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
  if (!signedIn()) {
    $("reviewError").textContent = "Sign in with your invite to publish.";
    return;
  }
  pinnedPublish = { revision: draftRevision, html };
  $("publishDialogText").textContent =
    "Publish draft revision " +
    draftRevision +
    " (" +
    (businessName() || "Untitled website") +
    ") to a public URL. Anyone with the link can view it.";
  $("publishDialogMeta").textContent =
    liveRevision === null
      ? "This creates a new public site."
      : "This updates your live site (currently revision " + liveRevision + ").";
  $("publishConfirm").textContent = "Publish revision " + draftRevision;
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
  if (busy || !pinnedPublish) return;
  if (pinnedPublish.revision !== draftRevision || pinnedPublish.html !== html) {
    pinnedPublish = null;
    $("publishDialog").hidden = true;
    $("reviewError").textContent =
      "The draft changed after confirmation. Review the new draft revision and confirm again.";
    return;
  }
  const pinned = pinnedPublish;
  setBusy(true);
  startActivity("Publishing website");
  status("Publishing…");
  try {
    const result = await api("publish", { html: pinned.html, title: $("title").value }, activity);
    if (result.quality?.total) $("qualityReport").textContent = repairSummary(result.quality);
    liveRevision = pinned.revision;
    liveUrl = result.url;
    livePublishedAt = new Date().toLocaleString();
    pinnedPublish = null;
    $("publishDialog").hidden = true;
    unpublishArmed = false;
    renderPublished(result);
    render();
    populateReview();
    status("Published. Open the link to verify.");
    endActivity(true, "Public link available. Open it to verify.");
  } catch (e) {
    $("publishError").textContent = e.message + " The live site is unchanged.";
    endActivity(
      false,
      e.message + " Check the release before retrying if the connection was interrupted.",
    );
  } finally {
    setBusy(false);
  }
}
function renderPublished(result) {
  const a = document.createElement("a");
  a.href = result.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = result.url;
  const remove = document.createElement("button");
  remove.textContent = "Unpublish this release";
  remove.onclick = async () => {
    if (!unpublishArmed) {
      unpublishArmed = true;
      remove.textContent = "Click again to confirm removal";
      return;
    }
    remove.disabled = true;
    try {
      await api("unpublish", { id: result.id });
      $("published").replaceChildren();
      liveRevision = null;
      liveUrl = "";
      livePublishedAt = "";
      unpublishArmed = false;
      render();
      populateReview();
      status("Release unpublished.");
    } catch (e) {
      status(e.message);
      remove.disabled = false;
      unpublishArmed = false;
      remove.textContent = "Unpublish this release";
    }
  };
  $("published").replaceChildren(a, remove);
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
function renderReferences() {
  const list = $("referenceList");
  list.replaceChildren();
  for (const [index, e] of references.entries()) {
    const p = document.createElement("p");
    p.textContent =
      (index === 0 ? "Primary: " : "Additional: ") +
      e.source +
      (e.observations?.visual
        ? " · Browser layout measured"
        : e.projectionStatus === "signals-only"
          ? " · Source signals only — browser layout not measured"
          : " · Source signals ready");
    const trait = document.createElement("input");
    trait.type = "text";
    trait.value = e.trait || "";
    trait.placeholder = "What to borrow…";
    trait.setAttribute("aria-label", "What to borrow from " + e.source);
    trait.addEventListener("input", () => {
      e.trait = trait.value;
    });
    p.append(trait);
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
  referenceStatus("Verifying public DNS and analyzing website inspiration…");
  try {
    const data = await api("references", { url, authorized: true });
    if (references.some((e) => e.source === data.evidence.source)) {
      // A retry that lands on an already-added reference still clears the
      // stale failure for that page before reporting the duplicate.
      clearFailedReferences(url, data.evidence.source);
      renderReferences();
      return referenceStatus("This website is already added. Try a different link.");
    }
    if (data.projection) {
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
      references.length === 3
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
  const auth = signedIn();
  $("generate").disabled = busy || !hasSummary || !auth;
  $("refine").disabled = busy || !hasSummary || !auth || draftRevision === 0;
  $("creationHint").textContent = !hasSummary
    ? "Describe your project first."
    : !auth
      ? "Sign in with your invite to generate, refine or publish."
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
  $("signinState").textContent = signedIn()
    ? "Signed in with your pilot token — generation, refinement and publishing are enabled."
    : "Signed out — invite required to generate, refine or publish.";
  updateCreationReady();
}
// --- Images, import, export, sample ------------------------------------------
function insertImage(src, alt) {
  if (!complete(html)) throw Error("Complete the HTML document first.");
  const escaped = alt
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  if (!/<\/body\s*>/i.test(html)) throw Error("Add a closing body tag first.");
  const next = html.replace(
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
    references: JSON.parse(JSON.stringify(references)),
    html,
    revision: draftRevision,
    history: JSON.parse(JSON.stringify(draftHistory)),
    future: JSON.parse(JSON.stringify(draftFuture)),
    liveRevision,
    liveUrl,
    livePublishedAt,
  };
}
function saveCurrentProject() {
  if (!currentProjectId && draftRevision === 0 && !savedBrief) return;
  const snapshot = snapshotProject();
  currentProjectId = snapshot.id;
  const index = projects.findIndex((p) => p.id === snapshot.id);
  if (index >= 0) projects[index] = snapshot;
  else projects.push(snapshot);
}
function loadProject(project) {
  saveCurrentProject();
  currentProjectId = project.id;
  savedBrief = project.brief;
  references = JSON.parse(JSON.stringify(project.references));
  failedReferences = [];
  html = project.html;
  committedHtml = html;
  draftRevision = project.revision;
  draftHistory = JSON.parse(JSON.stringify(project.history));
  draftFuture = JSON.parse(JSON.stringify(project.future));
  liveRevision = project.liveRevision;
  liveUrl = project.liveUrl;
  livePublishedAt = project.livePublishedAt;
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  $("prompt").value = savedBrief;
  $("title").value = project.businessName;
  $("published").replaceChildren();
  renderReferences();
  render();
  showStage(draftRevision > 0 ? "editor" : "landing");
  status("Opened " + project.name + ".");
}
function newProject() {
  saveCurrentProject();
  currentProjectId = null;
  savedBrief = "";
  references = [];
  failedReferences = [];
  html = embedArtwork(SAMPLE);
  committedHtml = html;
  draftRevision = 0;
  draftHistory = [];
  draftFuture = [];
  liveRevision = null;
  liveUrl = "";
  livePublishedAt = "";
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  selectedStarter = -1;
  $("prompt").value = "";
  $("title").value = "";
  $("refineInput").value = "";
  lastSubmittedInstruction = "";
  $("published").replaceChildren();
  renderReferences();
  render();
  showStage("landing");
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
    remove.textContent = "Delete";
    remove.onclick = () => {
      projects = projects.filter((p) => p.id !== project.id);
      if (currentProjectId === project.id) newProject();
      renderProjects();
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
  saveCurrentProject();
  renderProjects();
  showStage("projects");
};
$("newProjectButton").onclick = () => newProject();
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
  draftRevision = 0;
  draftHistory = [];
  draftFuture = [];
  candidate = null;
  hideCandidate();
  lastGoodHtml = html;
  render();
  status("Sample loaded.");
};
$("code").oninput = () => {
  html = $("code").value;
  render();
};
$("code").addEventListener("change", () => {
  const next = $("code").value;
  if (next === committedHtml) return;
  if (complete(next)) commitDraft(next, "Edited HTML", committedHtml);
  else {
    $("code").value = committedHtml;
    html = committedHtml;
    render();
    status("The HTML is not a complete document, so the draft is unchanged.");
  }
});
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
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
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
$("imageUpload").onchange = async () => {
  const file = $("imageUpload").files[0];
  if (!file) return;
  setBusy(true);
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8000000)
      throw Error("Choose a JPEG, PNG or WebP under 8 MB.");
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const src = canvas.toDataURL("image/webp", 0.72);
    if (!/^data:image\/(?:webp|png|jpeg);base64,/.test(src))
      throw Error("Image conversion failed.");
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
  renderReferences();
  $("referenceConsent").checked = false;
  referenceStatus("Inspiration cleared.");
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
    $("health").textContent = r.configured
      ? "Pilot ready · v" + (r.version ?? "unknown")
      : "Cloud setup required";
  })
  .catch(() => {
    $("health").textContent = "Cloud service unavailable";
  });
renderReferences();
updateAuthState();
mobile(false);
