// R9.2 FE-3 autosave+revisions (flag-off prep). Needs #184 idempotent save + #204 binding mounted.
export function fe3Enabled(env = {}) {
  return (
    env?.R92_FE3_ENABLED === "true" &&
    env?.R92_FE2_ENABLED === "true" &&
    env?.R92_FE1_ENABLED === "true"
  );
}
export function fe3Autosave(state = {}, event = {}) {
  if (!state.accountBound)
    return {
      action: "blocked",
      reason: "account_mismatch",
      copy: "Sign in with the account that saved this site",
    };
  if (state.saveUnknown)
    return {
      action: "blocked",
      reason: "save_unknown",
      copy: "Check save status first — we won't overwrite a newer version.",
    };
  if (event.type === "edit")
    return { action: "schedule", debounceMs: 1500, saveState: "Unsaved changes", dirty: true };
  if (event.type === "debounce_fired" && state.dirty)
    return { action: "save", idempotencyKey: event.idempotencyKey ?? null, saveState: "Saving…" };
  if (event.type === "save_ack" && event.confirmed === true && event.revision)
    return { action: "saved", saveState: "Saved", dirty: false, revision: event.revision };
  if (event.type === "save_ack")
    return { action: "unknown", saveState: "Check save status", saveUnknown: true, dirty: true };
  if (event.type === "save_conflict")
    return {
      action: "conflict",
      saveState: "A newer version exists",
      copy: "Review the newer version before saving again.",
      dirty: true,
    };
  return {
    action: "noop",
    saveState: state.dirty
      ? "Unsaved changes"
      : state.confirmedRevision
        ? "Saved"
        : "Not saved yet",
  };
}
export function fe3History(revisions = []) {
  const confirmed = (Array.isArray(revisions) ? revisions : []).filter(
    (r) => r && r.confirmed === true && typeof r.revision === "string",
  );
  return {
    items: confirmed.map((r) => ({
      revision: r.revision,
      label: r.label ?? "Saved version",
      canRestore: true,
    })),
    emptyCopy: confirmed.length ? null : "No saved versions yet.",
  };
}
export function fe3Restore(state = {}, event = {}) {
  if (!state.accountBound) return { allowed: false, reason: "account_mismatch" };
  if (state.saveUnknown)
    return { allowed: false, reason: "save_unknown", copy: "Check save status before restoring." };
  if (state.dirty && event.confirmDiscard !== true)
    return {
      allowed: false,
      reason: "unsaved_changes",
      copy: "You have unsaved changes. Save or discard them before restoring.",
    };
  if (typeof event.revision !== "string" || !event.revision)
    return { allowed: false, reason: "no_revision" };
  return {
    allowed: true,
    action: "restore_as_new_revision",
    revision: event.revision,
    copy: "Restoring as a new version — confirmed when it shows as Saved.",
  };
}
