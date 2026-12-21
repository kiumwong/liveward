// Task 10 — wiring composition / flag gate (all default-off).
// One place that answers "which FE slices may mount": mount flag +
// FE-1 first, then FE-2, FE-3 (needs FE-2), FE-4 (needs FE-1).
// Publishing is never enabled by this layer.
import { fe2Enabled } from "../r92-fe2.mjs";
import { fe3Enabled } from "../r92-fe3.mjs";
import { fe4Enabled } from "../r92-fe4.mjs";

export function wirePlan(env = {}) {
  const mount = env?.WORKSPACE_MOUNT_ENABLED === "true";
  const fe1 = env?.R92_FE1_ENABLED === "true";
  const slices = {
    dashboardReopen: mount && fe2Enabled(env),
    autosaveRevisions: mount && fe3Enabled(env),
    quota: mount && fe4Enabled(env),
    editorBuffer: mount && fe1,
    projectActions: mount && fe2Enabled(env),
    conflictUi: mount && fe3Enabled(env),
    restoreUi: mount && fe3Enabled(env),
    offlineRetry: mount && fe3Enabled(env),
    announcer: mount && fe1,
  };
  return {
    mount,
    fe1,
    slices,
    publishAllowed: false,
    anyMounted: Object.values(slices).some(Boolean),
  };
}
export { buildDashboardView, planReopen } from "./dashboard-wire.mjs";
export { createAutosaveWire, buildHistoryView } from "./autosave-wire.mjs";
export {
  buildQuotaView,
  buildGuestQuotaView,
  localizedResetCopy,
  CONFIRMED_CAPS,
} from "./quota-wire.mjs";
export { createEditorBuffer } from "./editor-buffer-wire.mjs";
export { planRename, planDelete } from "./project-actions-wire.mjs";
export { buildConflictView, resolveConflictChoice } from "./conflict-wire.mjs";
export { buildRestoreView, planRestoreFlow, settleRestoreFlow } from "./revisions-wire.mjs";
export { buildOfflineView, retryDelayMs } from "./offline-wire.mjs";
export { createAnnouncer } from "./announce-wire.mjs";
