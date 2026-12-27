// Task 6 — conflict-resolution UI prep (flag default-off).
// Explicit choice only, never auto-overwrite: keep-mine saves on top
// of the server revision as a new revision; use-server discards local
// work and therefore confirms. Local work preserved until a choice.
import { fe3Enabled } from "../r92-fe3.mjs";

export function buildConflictView({ env = {}, localRevision = null, serverRevision = null } = {}) {
  if (!fe3Enabled(env)) return { mounted: false, state: "off" };
  return {
    mounted: true,
    state: "conflict",
    localRevision,
    serverRevision,
    heading: "A newer version exists",
    copy: "This website was saved somewhere else. Your changes here are kept until you choose.",
    options: [
      {
        id: "keep_mine",
        label: "Keep my changes",
        detail: "Saves your version as the newest version.",
        needsConfirm: true,
      },
      {
        id: "use_server",
        label: "Use the newer version",
        detail: "Discards your unsaved changes here.",
        needsConfirm: true,
        destructive: true,
      },
      {
        id: "decide_later",
        label: "Decide later",
        detail: "Nothing is saved or discarded yet.",
        needsConfirm: false,
      },
    ],
  };
}

export function resolveConflictChoice({
  env = {},
  choice,
  confirmed = false,
  serverRevision = null,
  session = {},
} = {}) {
  if (!fe3Enabled(env)) return { allowed: false, reason: "flag_off" };
  if (session.accountBound !== true)
    return {
      allowed: false,
      reason: "account_mismatch",
      copy: "Sign in with the account that saved this site",
    };
  if (choice === "decide_later")
    return { allowed: true, action: "defer", saveState: "A newer version exists", dirty: true };
  if (choice !== "keep_mine" && choice !== "use_server")
    return { allowed: false, reason: "unknown_choice" };
  if (confirmed !== true)
    return {
      allowed: false,
      reason: "needs_confirm",
      needsConfirm: true,
      copy:
        choice === "keep_mine"
          ? "Save your version as the newest version?"
          : "Discard your unsaved changes and use the newer version?",
    };
  if (choice === "keep_mine") {
    if (!Number.isInteger(serverRevision) || serverRevision < 0)
      return { allowed: false, reason: "malformed_revision" };
    return {
      allowed: true,
      action: "save_on_top",
      baseRevision: serverRevision,
      saveState: "Unsaved changes",
      dirty: true,
      copy: "Your changes will save as the newest version — confirmed when it shows as Saved.",
    };
  }
  return {
    allowed: true,
    action: "reload_server",
    dirty: false,
    saveState: "Saved",
    copy: "Showing the newer version.",
  };
}
