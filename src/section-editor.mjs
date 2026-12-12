// Studio section editor, server side (#117 item 11). Stateless: the Studio
// sends the revision it holds, one section id and the proposed field
// changes; this validates them with the #107 contract (`previewEdit`),
// renders the candidate with the trusted renderer and returns it under a new
// revision id. Nothing is stored and there is no inference, so it costs no
// quota. Persisting an applied revision is #118's job (owner-scoped
// compare-and-swap); until that is mounted the Studio keeps the draft in
// memory, like every other draft. Errors carry fixed codes and never echo
// field values.
import { previewEdit } from "./section.mjs";
import { tryRenderRevision } from "./section-render.mjs";
import { exactRepair, revisionProblems } from "./section-generation.mjs";

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const MESSAGES = Object.freeze({
  invalid_request: "That edit could not be read. Reload the Studio and try again.",
  stale_revision: "That section isn't in this draft. Select a section again.",
  invalid_field: "That field can't be edited for this section.",
  invalid_text:
    "Text must not be empty, use < or >, or exceed 160 characters (2,000 for body text).",
  invalid_cta_target: "Choose a section on this page for the button to link to.",
  empty_edit: "Change a field before previewing.",
  partial_cta: "A button needs both a label and a section to link to.",
  self_cta: "A button can't link to its own section. Choose another section.",
  render_failed: "The edited section could not be rendered. Your draft is unchanged.",
});

export function sectionEditError(code) {
  return { ok: false, code, message: MESSAGES[code] ?? MESSAGES.render_failed };
}

function plain(value) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

export function previewSectionEdit(body, newRevisionId) {
  if (!plain(body) || !plain(body.revision) || !plain(body.changes))
    return sectionEditError("invalid_request");
  const { revision, sectionId, changes } = body;
  if (typeof sectionId !== "string" || !ID.test(sectionId))
    return sectionEditError("invalid_request");
  if (!Object.keys(changes).length) return sectionEditError("empty_edit");
  let edited;
  try {
    edited = previewEdit(
      revision,
      { revisionId: revision.id, sectionId },
      { revisionId: revision.id, sectionId, changes },
    );
  } catch (error) {
    const m = String(error?.message ?? "");
    if (/Invalid CTA target/.test(m)) return sectionEditError("invalid_cta_target");
    if (/Invalid text/.test(m)) return sectionEditError("invalid_text");
    if (/Invalid field/.test(m)) return sectionEditError("invalid_field");
    if (/Empty patch/.test(m)) return sectionEditError("empty_edit");
    if (/Stale or wrong scope/.test(m)) return sectionEditError("stale_revision");
    return sectionEditError("invalid_request");
  }
  // Same rules as generation (LW110 Muse P1-3): no half or self-targeting
  // button. An edit can't empty a section, since fields can't be cleared.
  const problem = revisionProblems(edited)[0];
  if (problem?.code === "partial_cta") return sectionEditError("partial_cta");
  if (problem?.code === "self_cta") return sectionEditError("self_cta");
  if (problem) return sectionEditError("invalid_request");
  // A fresh id names the candidate only. This route validates the submitted
  // snapshot and nothing else: it can't tell whether another tab already
  // applied an edit, and a candidate is never evidence of a persisted
  // revision. Once #118 is mounted, Apply carries the original base revision
  // id and draft version and commits by owner-scoped compare-and-swap
  // (LW122 ChatGPT 2).
  const candidate = { ...edited, id: newRevisionId };
  const rendered = tryRenderRevision(candidate);
  if (!rendered.ok) return sectionEditError("render_failed");
  const repaired = exactRepair(rendered.html);
  if (!repaired) return sectionEditError("render_failed");
  return {
    ok: true,
    revision: candidate,
    html: repaired.html,
    quality: repaired.quality,
    sections: rendered.manifest,
  };
}
