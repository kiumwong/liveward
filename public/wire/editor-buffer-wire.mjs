// Task 4 — editor-buffer wiring prep (flag default-off).
// Bridges brief editor <-> mount save buffer: content stays here, the
// mount model only ever sees a string snapshot token (contract M4).
// "Saved" only after a confirmed ack matching the dispatched token;
// edits during a save stay dirty; quarantine hides content.
export function createEditorBuffer({ snapshotToken } = {}) {
  let brief = "",
    html = "",
    savedToken = null,
    dispatchedToken = null;
  let saveUnknown = false,
    quarantined = false,
    seq = 0;
  const token = () =>
    typeof snapshotToken === "function"
      ? snapshotToken({ brief, html })
      : `${brief.length}:${html.length}:${brief}:${html}`;
  const dirty = () => token() !== savedToken;
  return {
    edit(next = {}) {
      if (quarantined) return { accepted: false, reason: "quarantined" };
      if (typeof next.brief === "string") brief = next.brief;
      if (typeof next.html === "string") html = next.html;
      return { accepted: true, dirty: dirty(), saveState: dirty() ? "Unsaved changes" : "Saved" };
    },
    loadSaved({ brief: b = "", html: h = "" } = {}) {
      brief = b;
      html = h;
      savedToken = token();
      saveUnknown = false;
      quarantined = false;
      return { dirty: false, saveState: "Saved" };
    },
    planSave() {
      if (quarantined) return { allowed: false, reason: "quarantined" };
      if (saveUnknown)
        return {
          allowed: false,
          reason: "save_unknown",
          copy: "Check save status first — we won't overwrite a newer version.",
        };
      if (!dirty()) return { allowed: false, reason: "clean" };
      dispatchedToken = token();
      seq += 1;
      return { allowed: true, seq, snapshot: dispatchedToken, content: { brief, html } };
    },
    settleSave(result = {}) {
      if (
        result.kind === "saved" &&
        result.confirmed === true &&
        result.seq === seq &&
        dispatchedToken !== null
      ) {
        savedToken = dispatchedToken;
        dispatchedToken = null;
        saveUnknown = false;
        return { saveState: dirty() ? "Unsaved changes" : "Saved", dirty: dirty() };
      }
      if (result.kind === "conflict")
        return { saveState: "A newer version exists", dirty: true, conflict: true };
      saveUnknown = true;
      return {
        saveState: "Check save status",
        dirty: true,
        saveUnknown: true,
        nextStep: "receipt_check",
      };
    },
    resolveUnknown(receipt = {}) {
      if (receipt.outcome === "saved" && dispatchedToken !== null) {
        savedToken = dispatchedToken;
        dispatchedToken = null;
        saveUnknown = false;
        return { saveState: dirty() ? "Unsaved changes" : "Saved", dirty: dirty() };
      }
      if (receipt.outcome === "not_saved") {
        saveUnknown = false;
        dispatchedToken = null;
        return { saveState: "Not saved yet", dirty: true };
      }
      return { saveState: "Check save status", dirty: true, saveUnknown: true };
    },
    quarantine() {
      quarantined = true;
      return { hidden: true };
    },
    view() {
      if (quarantined) return { hidden: true, brief: null, html: null, saveState: null };
      return {
        hidden: false,
        brief,
        html,
        dirty: dirty(),
        saveState: saveUnknown ? "Check save status" : dirty() ? "Unsaved changes" : "Saved",
      };
    },
  };
}
