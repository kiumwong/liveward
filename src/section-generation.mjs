// Structured generation helpers for section editing (#69, V0.6).
// Offline: builds the instruction that asks a model for a JSON section
// description, and turns a model reply into a validated revision. Any reply
// that is not exactly a valid description returns null so the caller keeps
// the existing HTML generation path (no silent partial output). Not wired
// into the Worker yet; no inference happens here.
import { validateManifest } from "./section.mjs";

export const SECTION_KINDS = Object.freeze([
  "header",
  "hero",
  "services",
  "menu",
  "about",
  "gallery",
  "contact",
  "footer",
]);
const MAX_REPLY = 64000;

export const SECTION_JSON_INSTRUCTION = [
  "Return only one JSON object, with no prose and no code fence, shaped as:",
  '{"sections":[{"id":"hero","kind":"hero","fields":{"title":"...","body":"...","ctaLabel":"...","ctaTarget":"contact"}}]}',
  "Rules: 3 to 12 sections in page order; kind is one of " + SECTION_KINDS.join(", ") + ".",
  "id is lowercase letters, digits or hyphens, starts with a letter, unique.",
  "Fields: header has title, ctaLabel, ctaTarget; hero has title, body, ctaLabel, ctaTarget;",
  "every other kind has title and body. title at most 160 characters, body at most 2000.",
  "ctaTarget must be the id of another section. Plain text only: no HTML, no angle brackets, no URLs.",
].join(" ");

// Accepts the bare object, or one wrapped in a single ```json fence.
function extractJson(text) {
  if (typeof text !== "string" || text.length > MAX_REPLY) return null;
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  const body = fenced ? fenced[1].trim() : trimmed;
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

// Returns a revision accepted by validateManifest, or null.
export function revisionFromReply(text, revisionId) {
  const parsed = extractJson(text);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    !Array.isArray(parsed.sections) ||
    parsed.sections.length < 3 ||
    parsed.sections.length > 12
  )
    return null;
  const sections = [];
  for (const s of parsed.sections) {
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    const keys = Object.keys(s).sort().join(",");
    if (keys !== "fields,id,kind") return null;
    if (!s.fields || typeof s.fields !== "object" || Array.isArray(s.fields)) return null;
    // Rebuild plain objects so nothing from JSON.parse beyond data survives.
    const fields = {};
    for (const [key, value] of Object.entries(s.fields)) fields[key] = value;
    if (/https?:\/\/|www\./i.test(Object.values(fields).join("\n"))) return null;
    sections.push({ id: s.id, kind: s.kind, fields });
  }
  const revision = { id: revisionId, sectionContractVersion: 1, sections };
  try {
    validateManifest(revision);
  } catch {
    return null;
  }
  return revision;
}
