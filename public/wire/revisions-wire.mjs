// Task 7 — revisions restore UI prep (flag default-off).
// Restore is restore-as-new-revision only, confirm + unsaved guard via
// FE-3; "Saved" only after a confirmed ack, unknown otherwise.
import { fe3Enabled, fe3Restore } from "../r92-fe3.mjs";
import { buildHistoryView } from "./autosave-wire.mjs";

export function buildRestoreView({
  env = {},
  revisions = [],
  currentRevision = null,
  session = {},
} = {}) {
  const history = buildHistoryView({ env, revisions, currentRevision });
  if (!history.mounted) return { mounted: false, state: "off", items: [] };
  const items = history.items.map((it) => ({
    ...it,
    canRestore:
      it.canRestore &&
      !it.isCurrent &&
      session.accountBound === true &&
      session.saveUnknown !== true,
    restoreLabel: it.isCurrent ? "Current version" : "Restore this version",
  }));
  return {
    mounted: true,
    state: history.state,
    items,
    emptyCopy: history.emptyCopy,
    copy: items.length ? "Restoring creates a new version — nothing is overwritten." : null,
  };
}

export function planRestoreFlow({
  env = {},
  revision,
  session = {},
  confirmDiscard = false,
  confirmed = false,
} = {}) {
  if (!fe3Enabled(env)) return { allowed: false, reason: "flag_off" };
  const guard = fe3Restore(
    {
      accountBound: session.accountBound === true,
      saveUnknown: session.saveUnknown === true,
      dirty: session.dirty === true,
    },
    { revision: revision == null ? revision : String(revision), confirmDiscard },
  );
  if (!guard.allowed) return guard;
  if (confirmed !== true)
    return {
      allowed: false,
      reason: "needs_confirm",
      needsConfirm: true,
      copy: "Restore this version? It becomes the newest version; your current version stays in history.",
    };
  return {
    allowed: true,
    action: "restore_as_new_revision",
    revision: String(revision),
    saveState: "Saving…",
    copy: guard.copy,
  };
}

export function settleRestoreFlow(result = {}) {
  if (result.kind === "saved" && result.confirmed === true && result.revision != null)
    return {
      saveState: "Saved",
      dirty: false,
      revision: result.revision,
      copy: "Restored and saved as the newest version.",
    };
  if (result.kind === "conflict")
    return { saveState: "A newer version exists", dirty: true, conflict: true };
  return {
    saveState: "Check save status",
    dirty: true,
    saveUnknown: true,
    nextStep: "receipt_check",
  };
}
