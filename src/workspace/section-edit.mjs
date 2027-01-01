// One-section edits on a stored structured revision (#69, R9.2 local
// increment). Pure functions: no storage, no inference, no quota.
//
// The structured revision is authoritative. An edit changes the fields of one
// stable section ID on a known base revision and leaves every other section
// byte-identical. HTML is always rendered from the revision by the trusted
// renderer (src/section-render.mjs), never accepted from the browser.
// Errors carry fixed codes and never echo field text.
import { previewEdit, storedRevision, storedSections, validateManifest } from "../section.mjs";
import { ORIGINAL_THEME, exactTheme, sameTheme, themeOf } from "../../public/section-theme.mjs";
import { revisionProblems } from "../section-rules.mjs";
import { tryRenderRevision } from "../section-render.mjs";

export const SECTION_EDIT_CODES = Object.freeze([
  "invalid_field",
  "invalid_text",
  "invalid_cta_target",
  "empty_edit",
  "partial_cta",
  "self_cta",
  "unknown_section",
  "invalid_kind",
  "section_limit",
  "invalid_theme",
  "page_too_large",
]);

// Kinds a customer may add from Components (#281). Header, hero and
// footer are structural singletons created by generation; adding a
// second one has no defined placement, so they are not addable.
export const ADDABLE_SECTION_KINDS = Object.freeze([
  "services",
  "menu",
  "about",
  "gallery",
  "contact",
]);

const ADD_DEFAULTS = Object.freeze({
  services: { title: "Our services", body: "Describe what you offer." },
  menu: { title: "Menu", body: "Add your menu items here." },
  about: { title: "About us", body: "Tell customers about your business." },
  gallery: { title: "Gallery", body: "Showcase your work here." },
  contact: { title: "Contact us", body: "Tell customers how to reach you." },
});
const ID = /^[a-z][a-z0-9-]{0,63}$/;

function plain(value) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

export const isStructured = (revision) =>
  plain(revision) && Object.hasOwn(revision, "sectionContractVersion");

// Returns { ok: true, revision } with the base's id kept (the caller assigns
// the stored id), or { ok: false, code } with a code from SECTION_EDIT_CODES.
export function editSection(base, sectionId, changes) {
  validateManifest(base);
  if (typeof sectionId !== "string" || !ID.test(sectionId) || !plain(changes))
    return { ok: false, code: "unknown_section" };
  if (!base.sections.some((s) => s.id === sectionId)) return { ok: false, code: "unknown_section" };
  if (!Object.keys(changes).length) return { ok: false, code: "empty_edit" };
  let edited;
  try {
    edited = previewEdit(
      base,
      { revisionId: base.id, sectionId },
      { revisionId: base.id, sectionId, changes },
    );
  } catch (error) {
    const message = String(error?.message ?? "");
    if (/Invalid CTA target/.test(message)) return { ok: false, code: "invalid_cta_target" };
    if (/Invalid text|Invalid record/.test(message)) return { ok: false, code: "invalid_text" };
    if (/Invalid field/.test(message)) return { ok: false, code: "invalid_field" };
    if (/Empty patch/.test(message)) return { ok: false, code: "empty_edit" };
    return { ok: false, code: "unknown_section" };
  }
  // Same rules as generation: no half or self-targeting button.
  const problem = revisionProblems(edited).find((p) => p.id === sectionId);
  if (problem?.code === "partial_cta" || problem?.code === "self_cta")
    return { ok: false, code: problem.code };
  // Only plain field values and the photo are stored; keep the stored shape exact.
  return {
    ok: true,
    revision: { id: base.id, ...storedRevision(edited) },
  };
}

// Add one new section of an addable kind (#281 Components). The server
// mints the ID (kind, then kind-2, kind-3, …), supplies honest starter
// text the customer then edits, and inserts before the footer when one
// exists so page structure is preserved. Returns the same shape as
// editSection plus the new sectionId, or a fixed error code. The result
// is an ordinary revision, so existing Undo/Redo receipts cover it.
export function addSection(base, kind) {
  validateManifest(base);
  if (!ADDABLE_SECTION_KINDS.includes(kind)) return { ok: false, code: "invalid_kind" };
  if (base.sections.length >= 32) return { ok: false, code: "section_limit" };
  const taken = new Set(base.sections.map((s) => s.id));
  let sectionId = kind;
  for (let n = 2; taken.has(sectionId); n += 1) sectionId = `${kind}-${n}`;
  const section = { id: sectionId, kind, fields: { ...ADD_DEFAULTS[kind] } };
  // Keep every section's photos and credits (#69 photos).
  const sections = storedSections(base.sections);
  const footerAt = sections.findIndex((s) => s.kind === "footer");
  if (footerAt === -1) {
    // The page-end photos and credits belong to the last section; they render
    // after all sections, so moving them to the new last section keeps the page.
    const last = sections.at(-1);
    for (const key of ["photosAfter", "credits"])
      if (last && Object.hasOwn(last, key)) {
        section[key] = last[key];
        delete last[key];
      }
    sections.push(section);
  } else sections.splice(footerAt, 0, section);
  const revision = { id: base.id, ...storedRevision({ ...base, sections }) };
  try {
    validateManifest(revision);
  } catch {
    return { ok: false, code: "invalid_kind" };
  }
  if (revisionProblems(revision).some((p) => p.id === sectionId))
    return { ok: false, code: "invalid_text" };
  return { ok: true, revision, sectionId };
}

// Replace the colours of the whole page (#68). Sections, photos and credits
// are untouched. The original colours are stored as no theme, so Reset gives
// back the original page exactly. Returns the page with the revision, or a
// fixed error code.
export function editTheme(base, value) {
  validateManifest(base);
  const theme = exactTheme(value);
  if (!theme) return { ok: false, code: "invalid_theme" };
  const revision = { id: base.id, ...storedRevision(base), theme };
  if (sameTheme(theme, ORIGINAL_THEME)) delete revision.theme;
  const rendered = tryRenderRevision(revision);
  if (!rendered.ok) return { ok: false, code: rendered.code };
  return { ok: true, revision, html: rendered.html, changed: !sameTheme(theme, themeOf(base)) };
}

// The page for a stored revision: rendered for a manifest, the stored
// document for an HTML document. Returns null if a manifest can't render.
export function revisionHtml(revision) {
  if (!isStructured(revision)) return revision.html;
  const rendered = tryRenderRevision(revision);
  return rendered.ok ? rendered.html : null;
}
