// One-section edits on a stored structured revision (#69, R9.2 local
// increment). Pure functions: no storage, no inference, no quota.
//
// The structured revision is authoritative. An edit changes the fields of one
// stable section ID on a known base revision and leaves every other section
// byte-identical. HTML is always rendered from the revision by the trusted
// renderer (src/section-render.mjs), never accepted from the browser.
// Errors carry fixed codes and never echo field text.
import { previewEdit, validateManifest } from "../section.mjs";
import { revisionProblems } from "../section-generation.mjs";
import { tryRenderRevision } from "../section-render.mjs";

export const SECTION_EDIT_CODES = Object.freeze([
  "invalid_field",
  "invalid_text",
  "invalid_cta_target",
  "empty_edit",
  "partial_cta",
  "self_cta",
  "unknown_section",
]);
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
  // Only plain field values are stored; keep the stored shape exact.
  return {
    ok: true,
    revision: {
      id: base.id,
      sectionContractVersion: base.sectionContractVersion,
      sections: edited.sections.map((s) => ({ id: s.id, kind: s.kind, fields: { ...s.fields } })),
    },
  };
}

// The page for a stored revision: rendered for a manifest, the stored
// document for an HTML document. Returns null if a manifest can't render.
export function revisionHtml(revision) {
  if (!isStructured(revision)) return revision.html;
  const rendered = tryRenderRevision(revision);
  return rendered.ok ? rendered.html : null;
}
