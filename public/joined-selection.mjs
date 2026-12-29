// Kevin (Muse) #180 joined selection controller — local, 2026-12-26.
// Wires the pure selection model to a #69 editor session fixture and
// implements Dot's #180 disposition (7779822294) at the parent-handler
// level: renderer-only bridge messages bound to frame instance, nonce,
// project, revision and the allowed section-id set; select/focus only,
// never edit/apply/save/navigate; preview mode leaves the preview
// inert; replacing the iframe invalidates the old channel; pending
// text/preview work blocks a switch until explicitly resolved.
// Fixture only: NOT wired into Studio/preview, NOT pushed. The real
// mount (Job, shared Studio files) supplies the iframe, the nonce'd
// static bridge script, and focus/scroll application from the intents
// returned here.
import { createSectionSelection } from "./section-selection.mjs";

// Session states where switching section would lose or strand work.
const BLOCKING = new Set(["previewing", "applying", "outcome-unknown", "conflict", "undo-refused"]);

export function createJoinedSelection({ session, projectId, revisionId, nonce, frameId } = {}) {
  const sections = (session?.base?.manifest?.sections ?? []).map((s) => ({
    id: s.id,
    label:
      typeof s.label === "string" && s.label
        ? s.label
        : typeof s.kind === "string" && s.kind
          ? `${s.kind[0].toUpperCase()}${s.kind.slice(1)}`
          : s.id,
  }));
  const unsupported =
    !session ||
    session.state === "unsupported" ||
    sections.length === 0 ||
    sections.some((s) => typeof s.id !== "string" || !s.id) ||
    new Set(sections.map((s) => s.id)).size !== sections.length;
  const model = createSectionSelection({
    sections,
    selectedId: session?.selectedId ?? null,
    state: unsupported ? "unsupported" : "editing",
  });
  let mode = "preview"; // ordinary preview is inert until select mode
  let binding = { projectId, revisionId, nonce, frameId };
  let pendingId = null;

  const dirty = () =>
    BLOCKING.has(session?.state) || (session?.state === "invalid" && session?.draftChanges != null);

  function select(id, source) {
    if (unsupported) return { rejected: true, reason: "unsupported", selectedId: model.selectedId };
    if (!sections.some((s) => s.id === id))
      return { rejected: true, reason: "unknown-section", selectedId: model.selectedId };
    if (id !== model.selectedId && dirty()) {
      pendingId = id; // never silently discard pending work
      return {
        requiresResolve: true,
        pendingId: id,
        state: session.state,
        selectedId: model.selectedId,
        announcement: "Finish or discard your current change before switching sections.",
      };
    }
    const r = model.selectFromList(id);
    if (r.rejected) return { ...r, reason: "rejected" };
    // Reselect must not re-enter the session: session.select() clears
    // draftChanges/candidate, which would drop a pending preview.
    if (session.selectedId !== id) session.select(id);
    pendingId = null;
    return {
      ...r,
      source,
      // Intents for the mount: focus the heading field, keep preview
      // scroll, bring controls into view on narrow screens.
      focusTarget: "heading-field",
      preservePreviewScroll: true,
      bringControlsIntoView: true,
      announcement: model.announcement(),
    };
  }

  return {
    get mode() {
      return mode;
    },
    get selectedId() {
      return model.selectedId;
    },
    get pendingId() {
      return pendingId;
    },
    setMode(next) {
      if (next !== "select" && next !== "preview")
        return { rejected: true, reason: "unknown-mode" };
      if (unsupported && next === "select") return { rejected: true, reason: "unsupported", mode };
      mode = next;
      return {
        mode,
        announcement: mode === "select" ? "Select a section to edit." : "Previewing your website.",
      };
    },
    // Bridge message from the preview iframe: {nonce, projectId,
    // revisionId, frameId, sectionId}. Anything unbound is rejected
    // with no mutation; the bridge can only select/focus.
    handleBridgeMessage(msg = {}) {
      if (mode !== "select") return { rejected: true, reason: "preview-mode" };
      // Fail closed on an incomplete binding: undefined===undefined
      // must never authenticate a tap (host created without
      // nonce/frameId/projectId, or before a revision exists).
      if (
        ![binding.frameId, binding.nonce, binding.projectId, binding.revisionId].every(
          (v) => typeof v === "string" && v,
        )
      )
        return { rejected: true, reason: "bridge-not-bound" };
      // Select/focus only: exact message shape, no action/edit fields.
      if (
        !msg ||
        typeof msg !== "object" ||
        Array.isArray(msg) ||
        typeof msg.sectionId !== "string" ||
        Object.keys(msg).some(
          (k) => !["nonce", "projectId", "revisionId", "frameId", "sectionId"].includes(k),
        )
      )
        return { rejected: true, reason: "malformed-message" };
      if (msg.frameId !== binding.frameId || msg.nonce !== binding.nonce)
        return { rejected: true, reason: "stale-or-forged-frame" };
      if (msg.projectId !== binding.projectId) return { rejected: true, reason: "cross-project" };
      if (msg.revisionId !== binding.revisionId)
        return { rejected: true, reason: "stale-revision" };
      return select(msg.sectionId, "preview-tap");
    },
    selectFromList: (id) => select(id, "list"),
    key: (name) => {
      // Enter/Space selects the focused row through the same dirty
      // guard — intercepted before the model mutates its selection.
      if (name === "Enter" || name === " ") {
        if (!model.enabled) return { rejected: true, reason: "unsupported" };
        return select(model.focusedId, "keyboard");
      }
      return model.key(name);
    },
    // Explicit resolution of a blocked switch: discard the pending
    // preview/draft via the session, then select. No other path drops it.
    confirmDiscardAndSelect() {
      if (!pendingId) return { rejected: true, reason: "nothing-pending" };
      if (BLOCKING.has(session.state) && session.state !== "previewing")
        return { requiresResolve: true, pendingId, state: session.state };
      session.cancel();
      return select(pendingId, "confirmed-discard");
    },
    keepEditing() {
      const kept = pendingId;
      pendingId = null;
      return { keptSectionId: model.selectedId, droppedPendingId: kept };
    },
    // Iframe replacement / new revision: old channel dies immediately.
    rebind(next) {
      binding = { ...binding, ...next };
      pendingId = null;
      return { rebound: true };
    },
    rows() {
      return model.rows().map((r) => ({
        ...r,
        ariaLabel: `Edit ${r.label} section`,
        minHeightPx: 44, // mobile tap target floor for the list UI
      }));
    },
    announcement: () => model.announcement(),
  };
}
