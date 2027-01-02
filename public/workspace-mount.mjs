// Mounted Studio candidate entry point (local candidate, Dec 21).
// Wires the #184/#204 bound-session/workspace mount model into a real
// Studio DOM entry. Default-off: unless WORKSPACE_MOUNT_ENABLED is
// exactly "true", legacy Studio is untouched. Publishing stays off
// (FE-1 publish gate); no generation/inference happens here.
// Transport is same-origin fetch with the bound-request headers;
// identity/projects endpoints are injected so the exact #184/#204
// route mount (ChatGPT) can be pointed at without UI changes.
//
// Mounted-evidence fixes (Dec 21, local only — not pushed):
// - save copy reads the real autosave statuses (clean/dirty/saving/
//   conflict/offline/error/quarantined) via saveLabel; the previous
//   copy read invented fields, so a clean buffer never showed
//   "Saved" and the publish gate could never see a saved draft.
// - a lost/malformed save ack shows "Check save status" (unknown),
//   never a fake "Saved"; the buffer is unstuck to error+pending so
//   an explicit retry is CAS-protected.
// - dashboard list paints only on a bound-settle accept (array or
//   {projects,epoch,accountRef} payloads), without requiring an open
//   project; open() normalizes revision->baseRevision.
// - pageshow/popstate (native Back/Forward, BFCache) hides
//   account-bound UI synchronously, then re-verifies identity.
// - account switch in another tab (storage/BroadcastChannel hint)
//   re-verifies identity here; held Save/History/list responses
//   from the previous account are discarded, never settled/painted,
//   and quarantine is acknowledged so explicit re-open works.
// - storage-denied is probed and surfaced in UI; work continues
//   in-memory and nothing claims a local save.
// - edit() marks dirty and debounces autosave; focus is restored
//   across dashboard re-renders and moved to the heading on
//   dashboard navigation.
import { generatedSectionsFor } from "./section-generated.mjs";
import { cloudDraftConsent, cloudAutosaveConsent } from "./cloud-draft-consent.mjs";
import {
  createSession,
  acceptIdentityRead,
  acknowledgeQuarantine,
  openProject,
  editProject,
  confirmSignOut,
  planRestore,
  receiptRebase,
} from "./workspace-session.mjs";
import {
  listVisibility,
  goToDashboard,
  cardBadge,
  renamePlan,
  deleteProjectPlan,
} from "./dashboard-nav.mjs";
import { conflictPrompt, resolveFromPrompt } from "./conflict-resolution.mjs";
import { listModel, settleRestore } from "./revisions-controller.mjs";
import { adaptHistory } from "./history-adapter.mjs";
import { createDashboardV8Card } from "./workspace-dashboard-v8.mjs";
import { mountDashboardHistoryMenu } from "./workspace-dashboard-history.mjs";
import { createProjectRestoreFlow } from "./project-restore-flow.mjs";
import { createProjectRestoreHistory } from "./project-restore-history.mjs";
import { previewDocument } from "./design.js";
import { onConnectivity, planRetry, retryDue, MAX_AUTO_RETRIES } from "./connectivity-retry.mjs";
import { expiryDecision } from "./identity-response-guard.mjs";
import { announceSaved, announceSignedOut, onRemoteMessage } from "./tab-coordination.mjs";
import {
  planBoundRead,
  planBoundSave,
  settleBoundSave,
  settleBoundRead,
  capturePresentation,
  settlePresentation,
} from "./bound-session.mjs";
import { saveLabel } from "./autosave-controller.mjs";
import { fe1Enabled, fe1PublishGate } from "./r92-fe1.mjs";
import { buildDashboardView, planReopen } from "./wire/dashboard-wire.mjs";
import { buildQuotaView } from "./wire/quota-wire.mjs";
import { createEditorBuffer } from "./wire/editor-buffer-wire.mjs";
import { createAnnouncer } from "./wire/announce-wire.mjs";
import { createCanonicalAdapter } from "./canonical-adapter.mjs";

export const mountEnabled = (flags = {}) => {
  const MOUNT_OFF_FEATURES = [
    "guest",
    "guestGeneration",
    "sectionEditing",
    "publishing",
    "publish",
    "billing",
    "payments",
    "aiPhotos",
    "subscriptions",
    "checkout",
    "customDomain",
    "customDomains",
  ];
  const mountNormKey = (k) =>
    String(k)
      .toLowerCase()
      .replace(/[-_\s]/g, "")
      .replace(/enabled$/, "");
  try {
    if (!flags || typeof flags !== "object" || Array.isArray(flags)) return false;
    // Off-feature claims refuse the mount itself, any spelling/nesting:
    // config/join checks are not the only gate a direct caller faces.
    const off = new Set(MOUNT_OFF_FEATURES.map(mountNormKey));
    const seen = new Set();
    const stack = [flags];
    while (stack.length) {
      const c = stack.pop();
      if (!c || typeof c !== "object" || seen.has(c)) continue;
      seen.add(c);
      for (const [k, v] of Object.entries(c)) {
        if (off.has(mountNormKey(k)) && v !== false) return false;
        if (v && typeof v === "object") stack.push(v);
      }
    }
    return (
      (flags.workspaceMountEnabled === true || flags.WORKSPACE_MOUNT_ENABLED === true) &&
      (flags.workspaceMountEnabled === undefined || flags.workspaceMountEnabled === true) &&
      (flags.WORKSPACE_MOUNT_ENABLED === undefined || flags.WORKSPACE_MOUNT_ENABLED === true)
    );
  } catch {
    return false;
  }
};

// Saved-version labels use the viewer's local date/time, never a raw ISO
// timestamp; an unparseable value yields no date rather than throwing.
export function formatSavedAt(createdAt, { locale = "en-US", timeZone } = {}) {
  const when = new Date(createdAt);
  if (!Number.isFinite(when.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(when);
  } catch {
    return "";
  }
}

export function saveStatusCopy(session, { unknown = false } = {}) {
  const a = session?.autosave;
  if (unknown) return "Check save status";
  if (!a) return "Not saved yet";
  if (a.status === "unknown" || a.pendingUnknown) return "Check save status";
  if (a.status === "quarantined") return "Saved copy unavailable — your edits are kept here";
  return saveLabel(a); // clean->Saved, dirty, saving, conflict, offline, error
}

// Presentation-only allowlist of stable, native Studio buttons. No draft data,
// editor text, selection ranges, arbitrary selectors, or dynamic card IDs are kept.
const RETURN_FOCUS_BUTTON_IDS = new Set([
  "tabDesign",
  "tabSections",
  "tabRefine",
  "tabPhotos",
  "showPreview",
  "showCode",
  "desktop",
  "mobile",
  "undoButton",
  "redoButton",
  "download",
  "workspaceSave",
  "workspaceHistory",
]);

function returnFocusVisible(doc, target) {
  if (
    !target ||
    target.isConnected !== true ||
    target.hidden ||
    target.closest?.("[hidden], [inert], [aria-hidden='true']") ||
    !target.getClientRects?.().length ||
    typeof target.focus !== "function"
  )
    return false;
  const visibility = doc.defaultView?.getComputedStyle?.(target)?.visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

function returnFocusButton(doc, id) {
  if (!RETURN_FOCUS_BUTTON_IDS.has(id)) return null;
  const button = doc.getElementById?.(id);
  return button?.tagName === "BUTTON" &&
    button.disabled !== true &&
    !button.matches?.(":disabled") &&
    button.getAttribute?.("aria-disabled") !== "true" &&
    returnFocusVisible(doc, button)
    ? button
    : null;
}

export function captureReturnFocus(doc) {
  const active = doc?.activeElement;
  return active && returnFocusButton(doc, active.id) === active ? active.id : null;
}

export function restoreReturnFocus(doc, id) {
  const noFocus = () => {
    const active = doc.activeElement;
    return (
      !active ||
      active === doc.body ||
      active === doc.documentElement ||
      active.isConnected === false
    );
  };
  // Never override focus already placed by the user while revalidation ran.
  if (!noFocus()) return false;
  const button = returnFocusButton(doc, id);
  if (button) {
    button.focus({ preventScroll: true });
    if (doc.activeElement === button) return true;
  }
  const heading = doc.getElementById?.("editorHeading");
  if (noFocus() && returnFocusVisible(doc, heading)) {
    heading.focus({ preventScroll: true });
    return doc.activeElement === heading;
  }
  return false;
}

const IDENTITY_STORAGE_KEY = "liveward:identity-epoch";

export function createStudioMount({
  document: doc,
  fetchFn,
  flags = {},
  endpoints = {},
  now = () => Date.now(),
  getDraftHtml = () => "",
  events = null,
  storage = undefined,
  channel = undefined,
  autosaveMs = 1500,
  timers = null,
  tabId = null,
  online = undefined,
  receiptCheck = null,
  captureClient = null,
  setDraftHtml = null,
  quotaState = null,
  timeZone = undefined,
  externalSave = null,
  externalCheckSave = null,
  canonicalAdapter: suppliedCanonicalAdapter = null,
  verifiedWorkspacePorts = null,
  joinedLifecycleOwnsNavigation = false,
  setCanonicalBrief = null,
  downloadCurrentDraft = null,
  historyRestoreEnabled = false,
  dashboardV8Enabled = false,
  // Explicit isolated candidate only; production join does not opt in.
  savedFaviconEnabled = false,
  applyFirstSaveHtml = null,
  canAutosaveCanonical = () => false,
  rollingAutosaveMs = 10000,
  rollingAutosave = false,
  createRollingDraftController = null,
} = {}) {
  const root = doc?.documentElement;
  if (!mountEnabled(flags)) {
    if (root) root.dataset.workspaceMount = "off";
    return Object.freeze({ enabled: false, reason: "flag_off" });
  }
  if (root) root.dataset.workspaceMount = "on";
  const setT = timers?.setTimeout ?? globalThis.setTimeout?.bind(globalThis);
  const clearT = timers?.clearTimeout ?? globalThis.clearTimeout?.bind(globalThis);
  let session = createSession();
  let saveUnknown = false;
  // Dot 9d5dfec7 follow-up: unresolved original receipt blocks ALL
  // new Save dispatch (edit autosave, explicit Save, queued retry)
  // until read-only receipt Check resolves it. Newer edits preserved.
  let unresolvedReceipt = null;
  let editedSinceUnknown = false;
  const announcer = createAnnouncer({ now });
  const editorBuffer = createEditorBuffer({});
  // Canonical captured-client adapter (#204): enabled only when both
  // WORKSPACE_MOUNT_ENABLED and CANONICAL_CLIENT_ENABLED are exact
  // "true" (default-off). Missing canonical methods (create/brief/
  // rename/delete/restore) fail closed and send nothing.
  const canonicalAdapter =
    suppliedCanonicalAdapter ??
    createCanonicalAdapter({ flags, captureClient, getDraftHtml, setDraftHtml, rollingAutosave });
  if (canonicalAdapter.rollingEnabled && typeof createRollingDraftController !== "function")
    throw Error("Rolling autosave composition unavailable");
  let canonicalHead = null;
  let canonicalStructuredHead = false;
  let confirmedRollingBaseHtml = null;
  let rollingController = null;
  const rollingSaveBlockedCopy = "Save not completed — your changes are still here";
  let canonicalSiteTitle = null;
  let canonicalOwner = null;
  let canonicalSelection = 0;
  let canonicalBusy = false;
  let canonicalEditVersion = 0;
  let canonicalSavedVersion = 0;
  let canonicalAttempt = null;
  let paletteSaveAttempt = null; // exact Apply candidate bytes, see savePaletteCandidate
  let canonicalConflict = false;
  let canonicalCapacity = false;
  let creating = false;
  let pendingCreation = null;
  let checking = false;
  // #227 return path: stage that owns the mount (app.js showStage).
  // null = standalone/legacy mount, keep prior behaviour.
  let mountStage = null;
  let externalSaveLabel = null;
  let returnChecking = false;
  let quotaPresentationOwner = null;
  let returnViewVersion = 0;
  let autosaveTimer = null;
  let lastToken = null;
  // Studio-fix round (Dec 21): signed-out notice only after a live
  // identity ends (initial paint keeps "Not saved yet"); conflict
  // dismissal is per shown revision; retry attempts are bounded by
  // the connectivity model; remote/expiry notes are plain notes so
  // the single status live region stays the only announcer.
  let signedOutNotice = false;
  let conflictDismissedFor = null;
  let currentPrompt = null;
  let retryAttempt = 0;
  let retryTimer = null;
  let isOnline =
    online ??
    (typeof globalThis.navigator !== "undefined" ? globalThis.navigator.onLine !== false : true);
  let remoteRevision = null;
  let historyModel = null;
  let pendingRestore = null;
  let restoreHistoryView = null;
  let restoreFlow = null;
  let restorePanelHost = null;
  let dashboardHistoryMenu = null;
  let dashboardPublicationLauncher = null;
  const restorePending = () =>
    !!dashboardHistoryMenu?.busy() ||
    (!!restoreFlow && ["applying", "checking", "unknown"].includes(restoreFlow.getState().phase));
  function disposeDashboardHistory() {
    const menu = dashboardHistoryMenu;
    dashboardHistoryMenu = null;
    menu?.destroy();
  }
  function disposeHistoryRestore() {
    restoreHistoryView?.dispose();
    restoreHistoryView = null;
    restoreFlow = null;
    restorePanelHost?.remove();
    restorePanelHost = null;
  }
  let expiryTimer = null;
  let expiryRefreshQueued = false;
  let expiryRefreshAttempts = 0;
  let expiryNextRefreshAt = 0;
  const ownTabId = tabId || `tab-${now()}-${Math.floor(Math.random() * 1e9)}`;
  const ep = {
    identity: "/api/workspace/account-binding",
    projects: "/api/projects",
    ...endpoints,
  };

  const section = doc.createElement("section");
  section.id = "workspaceMount";
  section.setAttribute("aria-labelledby", "workspaceMountTitle");
  section.innerHTML =
    (dashboardV8Enabled
      ? '<div id="workspaceMountTitle" role="heading" aria-level="2" tabindex="-1">Your websites</div>'
      : '<h2 id="workspaceMountTitle" tabindex="-1">Your websites</h2>') +
    '<p id="workspaceV8Subtitle" hidden>Continue editing, review changes or check your inbox.</p>' +
    '<button id="workspaceV8Create" type="button" hidden class="primary">Create website</button>' +
    '<p id="workspaceSaveStatus" role="status" aria-atomic="true">Checking your account…</p>' +
    '<button id="workspaceCheckSave" type="button" hidden>Check save status</button>' +
    '<p id="workspaceStorageNote" role="note" hidden></p>' +
    '<label id="lw-workspace-project-search-label" for="lw-workspace-project-search" hidden>Search your websites</label>' +
    '<input id="lw-workspace-project-search" type="search" hidden autocomplete="off" placeholder="Search websites" aria-describedby="lw-workspace-project-search-status" />' +
    '<p id="lw-workspace-project-search-status"></p>' +
    '<ul id="workspaceProjectList" class="lw-workspace-cards" aria-label="Your saved websites" hidden></ul>' +
    '<button id="workspaceSave" type="button" hidden>Save</button>' +
    '<button id="workspaceRecoverLocal" type="button" hidden>Recover unsaved edits</button>' +
    '<button id="workspaceHistory" type="button" hidden>History</button>' +
    '<ul id="workspaceHistoryList" aria-label="Revision history" hidden></ul>' +
    '<p id="workspaceExpiryNote" role="note" hidden></p>' +
    '<p id="workspaceRemoteNote" role="note" hidden></p>' +
    '<button id="workspaceRemoteReload" type="button" hidden>Reload newer version</button>' +
    '<p id="workspaceConflictNote" role="note" hidden></p>' +
    '<button id="workspaceConflictKeep" type="button" hidden>Keep my changes</button>' +
    '<button id="workspaceConflictTake" type="button" hidden>Use the newer version and discard my changes</button>' +
    '<button id="workspaceConflictLater" type="button" hidden>Decide later</button>' +
    '<p id="workspaceActionNote" role="note" hidden></p>' +
    '<p id="workspaceListNote" role="note" hidden></p>' +
    '<button id="workspaceListRetry" type="button" hidden>Retry loading your websites</button>' +
    '<button id="workspaceListReopen" type="button" hidden>Reopen newer saved version</button>' +
    '<p id="workspaceCapacityNote" role="note" hidden></p>' +
    '<button id="workspaceCapacityExport" type="button" hidden>Export HTML</button>' +
    '<button id="workspaceRestoreConfirm" type="button" hidden>Confirm restore</button>' +
    '<button id="workspaceRestoreCancel" type="button" hidden>Cancel restore</button>' +
    '<p id="workspaceQuotaNote" role="note" hidden></p>' +
    '<p id="workspacePublishNote" hidden>Publishing isn\'t available yet</p>';
  // LW58 slice 1: integrated workspace header region — mount before the
  // editor shell, never as a trailing section appended after it.
  const editorEl = doc.querySelector("#editor");
  // #227: dashboard is its own stage — do not trail below the
  // landing on first paint. showStage (app.js) owns later changes.
  section.hidden = !!editorEl?.hidden;
  if (editorEl?.parentNode) editorEl.parentNode.insertBefore(section, editorEl);
  else (doc.querySelector("main") || doc.body).appendChild(section);
  const titleEl = section.querySelector("#workspaceMountTitle");
  const statusEl = section.querySelector("#workspaceSaveStatus");
  const dashboardSubtitle = section.querySelector("#workspaceV8Subtitle");
  const dashboardCreate = section.querySelector("#workspaceV8Create");
  dashboardCreate?.addEventListener("click", () => {
    if (!dashboardV8Enabled || dashboardCreate.hidden || dashboardCreate.disabled) return;
    // Same explicit Home/Create route as the V8 shell; no implicit creation.
    doc.getElementById?.("homeButton")?.click?.();
  });
  const checkBtn = section.querySelector("#workspaceCheckSave");
  const recoverBtn = section.querySelector("#workspaceRecoverLocal");
  const rollingActions = doc.createElement("div");
  rollingActions.id = "workspaceRollingActions";
  rollingActions.className = "row";
  rollingActions.setAttribute("role", "group");
  rollingActions.setAttribute("aria-label", "Working draft actions");
  rollingActions.hidden = true;
  const rollingRecover = doc.createElement("button");
  rollingRecover.type = "button";
  rollingRecover.id = "workspaceRollingRecover";
  rollingRecover.textContent = "Recover working draft";
  const rollingDiscard = doc.createElement("button");
  rollingDiscard.type = "button";
  rollingDiscard.id = "workspaceRollingDiscard";
  rollingDiscard.textContent = "Discard working draft";
  const rollingExport = doc.createElement("button");
  rollingExport.type = "button";
  rollingExport.id = "workspaceRollingExport";
  rollingExport.textContent = "Export working draft";
  const rollingCheck = doc.createElement("button");
  rollingCheck.type = "button";
  rollingCheck.id = "workspaceRollingCheck";
  rollingCheck.textContent = "Check working draft";
  for (const node of [rollingRecover, rollingExport, rollingDiscard, rollingCheck]) {
    node.hidden = true;
    rollingActions.appendChild(node);
  }
  if (canonicalAdapter.rollingEnabled) section.appendChild(rollingActions);
  const createBox = doc.createElement("div");
  createBox.id = "workspaceCreateBox";
  const createTitle = doc.createElement("input");
  createTitle.id = "workspaceCreateTitle";
  createTitle.maxLength = 120;
  createTitle.setAttribute("aria-label", "Website name");
  createTitle.placeholder = "Website name";
  const createBrief = doc.createElement("textarea");
  createBrief.id = "workspaceCreateBrief";
  createBrief.maxLength = 4000;
  createBrief.setAttribute("aria-label", "Website idea");
  createBrief.placeholder = "Describe your website";
  const createBtn = doc.createElement("button");
  createBtn.type = "button";
  createBtn.id = "workspaceCreate";
  createBtn.textContent = "Create website";
  createBox.appendChild(createTitle);
  createBox.appendChild(createBrief);
  createBox.appendChild(createBtn);
  if (canonicalAdapter.enabled) section.appendChild(createBox);
  const storageNoteEl = section.querySelector("#workspaceStorageNote");
  const listEl = section.querySelector("#workspaceProjectList");
  // List-read sequence fences overlapping network responses. A separate
  // paint token fences saved previews: an identical verified refresh must
  // not destroy a Preview click or discard its selected revision.
  let v8ListPaint = null;
  const previewChangedNote = "Your saved website list changed. Choose Preview again.";
  const projectSearchEl = section.querySelector("#lw-workspace-project-search");
  const projectSearchStatusEl = section.querySelector("#lw-workspace-project-search-status");
  const makeDashboardSelect = (id, label, options) => {
    const node = doc.createElement("select");
    node.id = id;
    node.hidden = true;
    node.setAttribute("aria-label", label);
    for (const [value, words] of options) {
      const option = doc.createElement("option");
      option.value = value;
      option.textContent = words;
      node.appendChild(option);
    }
    node.value = options[0][0];
    section.insertBefore(node, projectSearchStatusEl);
    return node;
  };
  const dashboardFilter = dashboardV8Enabled
    ? makeDashboardSelect("workspaceV8Filter", "Filter by status", [
        ["", "All statuses"],
        ["private", "Private draft"],
        ["unpublished_changes", "Unpublished changes"],
        ["published", "Published"],
      ])
    : null;
  const dashboardSort = dashboardV8Enabled
    ? makeDashboardSelect("workspaceV8Sort", "Sort websites", [
        ["recent", "Recently edited"],
        ["az", "Name A–Z"],
      ])
    : null;
  const dashboardFind = dashboardV8Enabled ? doc.createElement("div") : null;
  if (dashboardFind) {
    dashboardFind.id = "workspaceV8Find";
    projectSearchEl.setAttribute("aria-label", "Search websites");
    dashboardFind.hidden = true;
    section.insertBefore(dashboardFind, projectSearchStatusEl);
    for (const control of [projectSearchEl, dashboardFilter, dashboardSort]) {
      control.remove();
      dashboardFind.appendChild(control);
    }
  }
  const dashboardEmpty = dashboardV8Enabled ? doc.createElement("div") : null;
  const dashboardEmptyTitle = dashboardEmpty ? doc.createElement("h2") : null;
  const dashboardEmptyCopy = dashboardEmpty ? doc.createElement("p") : null;
  const dashboardEmptyAction = dashboardEmpty ? doc.createElement("button") : null;
  if (dashboardEmpty) {
    dashboardEmpty.id = "workspaceV8Empty";
    dashboardEmpty.hidden = true;
    dashboardEmptyAction.type = "button";
    dashboardEmpty.append(dashboardEmptyTitle, dashboardEmptyCopy, dashboardEmptyAction);
    section.insertBefore(dashboardEmpty, listEl.nextSibling);
  }
  const resetDashboardFilters = () => {
    if (dashboardFilter) dashboardFilter.value = "";
    if (dashboardSort) dashboardSort.value = "recent";
  };

  // Client-side filter over already-fetched cards only: no refetch, no
  // mutation of project data. Repaints re-apply the current query.
  // ChatGPT ruling Dec 24: ONE shared polite live region. The visible
  // search count stays ordinary text (no aria-live); settled results
  // announce through the existing shared status region
  // (#workspaceSaveStatus) only while the dashboard is active.
  let searchAnnounceTimer = null;
  let lastSearchAnnouncement = "";
  let searchAnnouncementShown = "";
  let lastSaveLabel = "";
  let searchAccountRef = null;
  // #227 (Dot 8100859285): a failed list refresh keeps the loaded
  // list only as last-known/unconfirmed, with a dedicated retry.
  let listRefreshFailed = false;
  let listFailedAccountRef = null;
  // #227 two-tab (ChatGPT 8102440715): list discarded as stale_history
  // because another tab saved a newer revision. Retry repeats the
  // mismatch; the clear action is reopen (dirty edits preserved).
  let listRevisionMismatch = false;
  const dashboardActive = () =>
    session.identity?.status === "active" &&
    projectSearchEl &&
    !projectSearchEl.hidden &&
    !section.hidden &&
    !section.closest?.("[hidden]");
  const cancelSearchAnnouncement = () => {
    if (searchAnnounceTimer) clearT(searchAnnounceTimer);
    searchAnnounceTimer = null;
    lastSearchAnnouncement = "";
    searchAnnouncementShown = "";
  };
  const showDashboardEmpty = (shown, total) => {
    if (!dashboardEmpty) return;
    const visible =
      section.dataset.v8Dashboard === "true" &&
      !!v8ListPaint &&
      session.identity?.status === "active" &&
      !listRefreshFailed &&
      !listRevisionMismatch &&
      shown === 0;
    dashboardEmpty.hidden = !visible;
    if (!visible) return;
    dashboardEmptyTitle.textContent = total ? "No matching websites" : "Create your first website";
    dashboardEmptyCopy.textContent = total
      ? "Try a different name or status."
      : "Describe an idea to get started.";
    dashboardEmptyAction.textContent = total ? "Clear filters" : "Create website";
    dashboardEmptyAction.disabled = !total && dashboardCreate.disabled;
    dashboardEmptyAction.onclick = () => {
      if (!total) dashboardCreate.click();
      else {
        projectSearchEl.value = "";
        resetDashboardFilters();
        applyProjectFilter(true);
        projectSearchEl.focus?.();
      }
    };
  };
  const applyProjectFilter = (announceSettled = false) => {
    const query = (projectSearchEl?.value ?? "").trim().toLowerCase();
    const filter = dashboardFilter?.value ?? "";
    const cards = Array.from(listEl.children ?? []).filter((li) => li.dataset?.lwTitle);
    if (dashboardSort && cards.length > 1 && cards.every((li) => li.dataset.lwRecent != null)) {
      const sorted = [...cards].sort((a, b) =>
        dashboardSort.value === "az"
          ? a.dataset.lwSortName.localeCompare(b.dataset.lwSortName, undefined, {
              sensitivity: "base",
            }) || Number(a.dataset.lwRecent) - Number(b.dataset.lwRecent)
          : Number(a.dataset.lwRecent) - Number(b.dataset.lwRecent),
      );
      // Move the existing card nodes only when order changes. Keep their
      // verified previews and in-flight intent rather than constructing new cards.
      if (sorted.some((card, i) => card !== cards[i])) listEl.replaceChildren(...sorted);
    }
    const total = cards.length;
    let shown = 0;
    for (const li of cards) {
      const match =
        (!query || li.dataset.lwTitle.includes(query)) &&
        (!filter || li.dataset.lwPublication === filter);
      li.hidden = !match;
      if (match) shown += 1;
    }
    showDashboardEmpty(shown, total);
    const matching = query || filter;
    const message = matching
      ? shown
        ? `${shown} of ${total} websites shown`
        : filter
          ? "No websites match your name or status"
          : "No websites match your search"
      : total
        ? `Search cleared. ${total} of ${total} websites shown`
        : "";
    if (projectSearchStatusEl)
      projectSearchStatusEl.textContent = dashboardFind
        ? `${shown} of ${total} websites` + (matching && !shown ? ` · ${message}` : "")
        : query
          ? message
          : "";
    if (!announceSettled || !message) return;
    if (searchAnnounceTimer) clearT(searchAnnounceTimer);
    searchAnnounceTimer = setT(() => {
      searchAnnounceTimer = null;
      if (!dashboardActive() || message === lastSearchAnnouncement) return;
      lastSearchAnnouncement = message;
      searchAnnouncementShown = message;
      if (statusEl.textContent !== message) statusEl.textContent = message;
    }, 600);
  };
  projectSearchEl?.addEventListener?.("input", () => applyProjectFilter(true));
  dashboardFilter?.addEventListener("change", () => applyProjectFilter(true));
  dashboardSort?.addEventListener("change", () => applyProjectFilter(true));
  const historyEl = section.querySelector("#workspaceHistoryList");
  const expiryNoteEl = section.querySelector("#workspaceExpiryNote");
  const remoteNoteEl = section.querySelector("#workspaceRemoteNote");
  const remoteReloadBtn = section.querySelector("#workspaceRemoteReload");
  const conflictNoteEl = section.querySelector("#workspaceConflictNote");
  const conflictKeepBtn = section.querySelector("#workspaceConflictKeep");
  const conflictTakeBtn = section.querySelector("#workspaceConflictTake");
  const conflictLaterBtn = section.querySelector("#workspaceConflictLater");
  const actionNoteEl = section.querySelector("#workspaceActionNote");
  const listNoteEl = section.querySelector("#workspaceListNote");
  const listRetryBtn = section.querySelector("#workspaceListRetry");
  const listReopenBtn = section.querySelector("#workspaceListReopen");
  const capacityNoteEl = section.querySelector("#workspaceCapacityNote");
  const capacityExportBtn = section.querySelector("#workspaceCapacityExport");
  const restoreConfirmBtn = section.querySelector("#workspaceRestoreConfirm");
  const restoreCancelBtn = section.querySelector("#workspaceRestoreCancel");
  const quotaNoteEl = section.querySelector("#workspaceQuotaNote");
  const saveBtn = section.querySelector("#workspaceSave");
  const historyBtn = section.querySelector("#workspaceHistory");
  // The canonical V8 editor owns the visible header. Reuse the same
  // account-scoped action nodes (and their original handlers), never
  // mount a second dashboard or Create form over the editor.
  const v8EditorHeader =
    dashboardV8Enabled && canonicalAdapter.enabled
      ? editorEl?.querySelector?.(".editor-head")
      : null;
  const placeV8Workspace = (inEditor) => {
    if (!v8EditorHeader || !editorEl?.parentNode || !v8EditorHeader.after) return;
    if (inEditor) {
      if (section.parentNode !== editorEl) v8EditorHeader.after(section);
      const review = doc.getElementById?.("reviewButton");
      const undo = doc.getElementById?.("undoButton");
      if (undo?.parentNode === v8EditorHeader && historyBtn.parentNode !== v8EditorHeader)
        v8EditorHeader.insertBefore(historyBtn, undo);
      if (review?.parentNode === v8EditorHeader) {
        if (checkBtn.parentNode !== v8EditorHeader) v8EditorHeader.insertBefore(checkBtn, review);
        if (saveBtn.parentNode !== v8EditorHeader) v8EditorHeader.insertBefore(saveBtn, review);
      }
      section.removeAttribute?.("aria-labelledby");
      section.setAttribute("aria-label", "Private website actions");
    } else {
      if (section.parentNode === editorEl) editorEl.parentNode.insertBefore(section, editorEl);
      section.removeAttribute?.("aria-label");
      section.setAttribute("aria-labelledby", "workspaceMountTitle");
    }
    titleEl.hidden = inEditor;
  };
  const publishNoteEl = section.querySelector("#workspacePublishNote");
  const projectSearchLabelEl = section.querySelector("#lw-workspace-project-search-label");
  const showNote = (el, text) => {
    el.hidden = !text;
    el.textContent = text ?? "";
  };

  // Storage probe: denied storage (private mode, blocked cookies)
  // must surface in UI, never throw or fake a local save.
  let store = storage;
  if (store === undefined) {
    try {
      store = globalThis.localStorage ?? null;
    } catch {
      store = null;
    }
  }
  let storageDenied = false;
  if (store) {
    try {
      store.setItem("liveward:probe", "1");
      store.removeItem("liveward:probe");
    } catch {
      storageDenied = true;
    }
  } else if (storage !== null) {
    storageDenied = typeof window !== "undefined";
  }
  if (storageDenied) {
    storageNoteEl.hidden = false;
    storageNoteEl.textContent =
      "Browser storage is unavailable here, so drafts can't be kept on this device. " +
      "Saving to your account still works while this tab stays open.";
  }
  // Announce-loop guard (Dec 21 acceptance): tabs must not ping-pong
  // identity hints. Announce each epoch at most once from this tab,
  // and ignore hints at or below the epoch we already hold — a hint
  // only matters when another tab saw a NEWER epoch (account switch).
  let lastAnnouncedEpoch = null;
  const announceIdentity = () => {
    const epoch = session.identity?.epoch ?? 0;
    if (epoch === lastAnnouncedEpoch) return;
    lastAnnouncedEpoch = epoch;
    // Hint only (epoch, no account ref): other tabs re-verify.
    try {
      store?.setItem(IDENTITY_STORAGE_KEY, String(epoch));
    } catch {
      /* denied: note already shown */
    }
    try {
      chan?.postMessage?.({ type: "identity", epoch });
    } catch {
      /* hint only */
    }
  };
  const hintIsNewer = (epoch) => Number.isInteger(epoch) && epoch > (session.identity?.epoch ?? 0);
  // Bound hint-triggered identity reads even if epoch semantics churn:
  // at most one hint refresh per 250ms, trailing edge preserved so an
  // account switch still repaints promptly.
  let lastHintRefreshAt = 0;
  let hintRefreshTimer = null;
  const refreshFromHint = () => {
    const wait = 250 - (now() - lastHintRefreshAt);
    if (wait <= 0) {
      lastHintRefreshAt = now();
      refreshIdentity()
        .then(() => refreshProjects())
        .catch(() => {});
    } else if (hintRefreshTimer === null) {
      hintRefreshTimer =
        setT?.(() => {
          hintRefreshTimer = null;
          lastHintRefreshAt = now();
          refreshIdentity()
            .then(() => refreshProjects())
            .catch(() => {});
        }, wait) ?? null;
    }
  };
  let chan = channel;
  if (chan === undefined) {
    try {
      chan =
        typeof window !== "undefined" && typeof globalThis.BroadcastChannel === "function"
          ? new globalThis.BroadcastChannel("liveward-identity")
          : null;
    } catch {
      chan = null;
    }
  }

  // History refuses an absent verified head or a busy canonical write.
  // Reflect that same guard on the actual button, including async gaps
  // before the next render; otherwise a person's click is silently lost.
  const syncHistoryButton = () => {
    historyBtn.disabled = canonicalAdapter.enabled
      ? !canonicalHead || canonicalBusy || restorePending()
      : historyRestoreEnabled && restorePending();
  };

  const render = () => {
    const identityActive = session.identity?.status === "active";
    const quota = quotaState
      ? buildQuotaView({ env: flags, state: quotaState, nowMs: now(), timeZone })
      : null;
    const joinedQuotaVisible =
      quotaPresentationOwner &&
      quotaPresentationOwner.isConnected !== false &&
      !quotaPresentationOwner.hidden &&
      !quotaPresentationOwner.closest?.("[hidden]");
    showNote(
      quotaNoteEl,
      // #227: unknown usage is not dashboard copy for a saved
      // signed-in project; only a known allowance paints here.
      identityActive && quota?.mounted && quota.known && !joinedQuotaVisible
        ? [quota.copy, quota.allowanceCopy].filter(Boolean).join(" ")
        : "",
    );
    // LW58 signed-out gating (ChatGPT/Dot Dec 24): private dashboard
    // and editor controls stay out of view/keyboard/AT until identity
    // is verified active; Save/History additionally need an active
    // eligible project. Signed-out/checking never paints a save state.
    const hasActiveProject = !!canonicalHead || !!session.autosave?.projectId;
    if (projectSearchLabelEl) projectSearchLabelEl.hidden = !identityActive;
    if (projectSearchEl) projectSearchEl.hidden = !identityActive;
    if (projectSearchStatusEl) projectSearchStatusEl.hidden = !identityActive;
    // Stale search must not survive sign-out/account change (#227): a
    // retained query would silently filter the next account's fresh
    // dashboard and repaint its "no match" messaging.
    // Account switch (active -> active) also clears stale search:
    // the previous account's query must not filter or announce over
    // the new account's dashboard (ChatGPT ruling Dec 24).
    const currentAccountRef = identityActive ? (session.identity?.accountRef ?? null) : null;
    if (searchAccountRef !== null && currentAccountRef !== searchAccountRef) {
      if (projectSearchEl) projectSearchEl.value = "";
      resetDashboardFilters();
      if (projectSearchStatusEl) projectSearchStatusEl.textContent = "";
      cancelSearchAnnouncement();
    }
    if (currentAccountRef) searchAccountRef = currentAccountRef;
    if (
      (listRefreshFailed || listRevisionMismatch) &&
      (!identityActive || (listFailedAccountRef && currentAccountRef !== listFailedAccountRef))
    ) {
      listRefreshFailed = false;
      listRevisionMismatch = false;
      listFailedAccountRef = null;
    }
    showNote(
      listNoteEl,
      listRevisionMismatch
        ? "A newer saved version exists — this website was updated in another tab. Any list shown is last-known and unconfirmed. Reopen the newer version to continue; unsaved edits here are kept until you explicitly discard them."
        : listRefreshFailed
          ? "Couldn't refresh your websites — any list shown is last-known and unconfirmed. Check your account and try again."
          : "",
    );
    listRetryBtn.hidden = !listRefreshFailed || listRevisionMismatch;
    listReopenBtn.hidden = !listRevisionMismatch || !identityActive || !canonicalHead;
    if (!identityActive) {
      if (projectSearchEl) projectSearchEl.value = "";
      resetDashboardFilters();
      if (projectSearchStatusEl) projectSearchStatusEl.textContent = "";
      cancelSearchAnnouncement();
    }
    listEl.hidden = !identityActive;
    // #227: Save/History/publish are editor controls; they never
    // bleed into the My-websites dashboard stage (Job 8098593476).
    const onDashboard = mountStage === "projects";
    const v8Dashboard = dashboardV8Enabled && canonicalAdapter.enabled && onDashboard;
    const inV8Editor = mountStage === "editor" && !!v8EditorHeader;
    placeV8Workspace(inV8Editor);
    if (section.dataset) {
      section.dataset.v8Dashboard = String(v8Dashboard);
      section.dataset.v8Editor = String(inV8Editor);
    }
    if (dashboardV8Enabled) {
      titleEl.textContent = v8Dashboard ? "My websites" : "Your websites";
      titleEl.setAttribute("aria-level", v8Dashboard ? "1" : "2");
      dashboardSubtitle.hidden = !v8Dashboard || !identityActive;
      if (dashboardFind) dashboardFind.hidden = !v8Dashboard || !identityActive;
      if (dashboardFilter) dashboardFilter.hidden = !v8Dashboard || !identityActive;
      if (dashboardSort) dashboardSort.hidden = !v8Dashboard || !identityActive;
      if (dashboardEmpty) {
        const cards = Array.from(listEl.children ?? []).filter((li) => li.dataset?.lwTitle);
        showDashboardEmpty(cards.filter((li) => !li.hidden).length, cards.length);
      }
      if (v8Dashboard && projectSearchLabelEl) projectSearchLabelEl.hidden = true;
      dashboardCreate.hidden =
        !v8Dashboard || !identityActive || !doc.getElementById?.("homeButton");
      dashboardCreate.disabled = canonicalBusy || creating || saveUnknown || restorePending();
      if (!onDashboard) {
        listEl.hidden = true;
        if (projectSearchLabelEl) projectSearchLabelEl.hidden = true;
        if (projectSearchEl) projectSearchEl.hidden = true;
        if (projectSearchStatusEl) projectSearchStatusEl.hidden = true;
      }
    }
    saveBtn.hidden = onDashboard || !identityActive || !hasActiveProject;
    historyBtn.hidden = onDashboard || !identityActive || !hasActiveProject;
    historyEl.hidden = onDashboard || !identityActive || !hasActiveProject;
    if (restorePanelHost) restorePanelHost.hidden = historyEl.hidden;
    syncHistoryButton();
    if (historyRestoreEnabled) checkBtn.disabled = restorePending();
    if (publishNoteEl)
      publishNoteEl.hidden = inV8Editor || onDashboard || !identityActive || !hasActiveProject;
    const rollingView = rollingController?.view();
    const rollingVisible =
      !!rollingView &&
      !!canonicalHead &&
      identityActive &&
      !onDashboard &&
      (mountStage === null || mountStage === "editor") &&
      !returnChecking;
    // A private-draft read is not a replacement for the immutable Save state.
    // Do not let the person dispatch a Save until the read/write fence settles.
    const rollingPending = rollingVisible && ["checking", "writing"].includes(rollingView.phase);
    saveBtn.disabled = (historyRestoreEnabled && restorePending()) || !!rollingPending;
    const rollingCopyChoice =
      rollingVisible &&
      !canonicalBusy &&
      !saveUnknown &&
      ["choice", "stale"].includes(rollingView.phase);
    const rollingCopyResolved =
      rollingVisible &&
      !canonicalBusy &&
      !saveUnknown &&
      ["autosaved", "unsaved", "failed", "paused", "limited"].includes(rollingView.phase) &&
      rollingView.hasCopy;
    rollingRecover.hidden =
      !rollingCopyChoice || rollingView.phase !== "choice" || editorBuffer.view().dirty;
    rollingDiscard.hidden = !(rollingCopyChoice || rollingCopyResolved);
    rollingExport.hidden = rollingDiscard.hidden;
    rollingCheck.hidden =
      !rollingVisible ||
      canonicalBusy ||
      saveUnknown ||
      !["unavailable", "paused", "limited"].includes(rollingView.phase);
    rollingActions.hidden =
      rollingRecover.hidden && rollingDiscard.hidden && rollingExport.hidden && rollingCheck.hidden;
    const rollingLabel =
      rollingVisible &&
      !canonicalBusy &&
      !saveUnknown &&
      !canonicalConflict &&
      !canonicalCapacity &&
      externalSaveLabel !== rollingSaveBlockedCopy
        ? ({
            checking: rollingView.hasCopy ? "Checking working draft…" : null,
            choice: "A private working draft is available — recover or discard",
            stale: "Working draft is based on an older saved version — export or discard",
            writing: "Autosaving working draft…",
            autosaved: "Autosaved working draft — Save to keep a version",
            failed: "Working draft not autosaved — use Save or export",
            paused: "Autosave paused — use Save or check working draft",
            limited: "Daily autosave limit reached — use Save to keep changes",
            unavailable: "Working draft unconfirmed — check before saving",
          }[rollingView.phase] ?? null)
        : null;
    const saveLabel = returnChecking
      ? "Checking saved website…"
      : checking || !session.identity
        ? "Checking your account…"
        : !identityActive
          ? "Signed out — sign in to see your websites"
          : mountStage === "projects"
            ? // #227 (Dot 8100859285): dashboard status stays
              // neutral after saving; "Saved"/"Unsaved changes"
              // belong to the editor stage only.
              "Choose a website to open, or create a new one."
            : (rollingLabel ??
              externalSaveLabel ??
              // #227: no active project on the dashboard is not
              // "Not saved yet" — saved websites may already exist.
              (mountStage === "projects" || !hasActiveProject
                ? "Choose a website to open, or create a new one."
                : saveStatusCopy(session, { unknown: saveUnknown })));
    // A settled search announcement stays in the shared region until
    // the save state itself changes; then the save label wins. This
    // avoids a second (restore) announcement for the same search.
    if (searchAnnouncementShown && saveLabel === lastSaveLabel) {
      if (statusEl.textContent !== searchAnnouncementShown)
        statusEl.textContent = searchAnnouncementShown;
    } else {
      searchAnnouncementShown = "";
      if (statusEl.textContent !== saveLabel) statusEl.textContent = saveLabel;
    }
    lastSaveLabel = saveLabel;
    if (section.dataset)
      section.dataset.quietDashboard = String(
        v8Dashboard &&
          identityActive &&
          saveLabel === "Choose a website to open, or create a new one.",
      );
    if (section.dataset)
      section.dataset.quietSave = String(
        inV8Editor && ["Saved", "Saving…", "Unsaved changes", "Not saved yet"].includes(saveLabel),
      );
    const atCapacity =
      canonicalCapacity &&
      !!canonicalHead &&
      !checking &&
      session.identity?.status === "active" &&
      editorBuffer.view().dirty &&
      !saveUnknown;
    showNote(
      capacityNoteEl,
      atCapacity
        ? "The storage or version-history limit has been reached. Your latest changes aren't saved online. Any previously saved version is unchanged. Export HTML to keep a copy."
        : "",
    );
    capacityExportBtn.hidden = !atCapacity || typeof downloadCurrentDraft !== "function";
    capacityExportBtn.disabled = canonicalBusy;
    announcer.announceSaveState(statusEl.textContent);
    checkBtn.hidden =
      mountStage === "projects" ||
      (canonicalAdapter.enabled ? !canonicalHead || canonicalBusy : !saveUnknown) ||
      (inV8Editor && !saveUnknown && !canonicalConflict && !listRevisionMismatch);
    createBox.hidden =
      !canonicalAdapter.enabled ||
      session.identity?.status !== "active" ||
      v8Dashboard ||
      inV8Editor;
    createBtn.disabled = creating || canonicalBusy || saveUnknown;
    createTitle.disabled = createBrief.disabled = creating || !!pendingCreation;
    createBtn.textContent = pendingCreation ? "Retry same creation" : "Create website";
    const recovery =
      verifiedWorkspacePorts && canonicalHead && !canonicalBusy && !editorBuffer.view().dirty
        ? verifiedWorkspacePorts.currentBuffer()?.read(canonicalHead.projectId)
        : null;
    recoverBtn.hidden =
      recovery?.status !== "ok" ||
      recovery.draft.baseRevisionId !== canonicalHead?.revisionId ||
      recovery.draft.draftVersion !== canonicalHead?.draftVersion;
    // Expiring-soon warning from the identity guard model (5-min warn).
    const exp = expiryDecision({
      status: session.identity?.status,
      expiresAt: session.identity?.expiresAt,
      now: now(),
    });
    showNote(
      expiryNoteEl,
      exp.warn
        ? "Your sign-in expires soon — save now so your changes are kept."
        : exp.reason === "expired"
          ? "Your sign-in has expired — sign in again to see your websites."
          : "",
    );
    if (exp.reason === "expired" && !expiryRefreshQueued && now() >= expiryNextRefreshAt) {
      // Tab slept past expiry: re-verify instead of painting a
      // live-looking account (server may renew or 401 -> signed out).
      // Backoff cap: a server that keeps returning expired 200 must
      // not loop identity reads (69-150 in 1.5s in acceptance).
      expiryRefreshQueued = true;
      const backoff = Math.min(60_000, 5_000 * 2 ** expiryRefreshAttempts);
      expiryRefreshAttempts += 1;
      expiryNextRefreshAt = now() + backoff;
      setT?.(() => {
        expiryRefreshQueued = false;
        refreshIdentity()
          .then(() => refreshProjects())
          .catch(() => {});
      }, 0);
    }
    // Conflict choice buttons from the conflict-resolution model:
    // explicit choices, no default; dismissal hides for this revision.
    currentPrompt = conflictPrompt(session, now());
    const showConflict = !!currentPrompt && conflictDismissedFor !== currentPrompt.shownRevision;
    const showCanonicalConflict =
      canonicalAdapter.enabled && canonicalConflict && !!canonicalHead && !canonicalBusy;
    showNote(
      conflictNoteEl,
      showCanonicalConflict
        ? "A newer saved version exists. Your edits are kept until you explicitly discard them."
        : showConflict
          ? currentPrompt.copy
          : "",
    );
    conflictKeepBtn.hidden = !showConflict || showCanonicalConflict;
    conflictTakeBtn.hidden = !showConflict && !showCanonicalConflict;
    conflictLaterBtn.hidden = !showConflict || showCanonicalConflict;
    remoteReloadBtn.hidden = !(remoteRevision !== null && session.autosave?.status === "clean");
    restoreConfirmBtn.hidden = !pendingRestore;
    restoreCancelBtn.hidden = !pendingRestore;
    if (pendingRestore)
      restoreConfirmBtn.textContent = `Confirm restore of revision ${pendingRestore.sourceRevision}`;
  };
  // Expiry timers: warn window (5 min, identity guard) and expiry
  // itself must surface without waiting for the next user action.
  const scheduleExpiry = () => {
    if (expiryTimer !== null) {
      clearT?.(expiryTimer);
      expiryTimer = null;
    }
    const id = session.identity;
    if (id?.status !== "active" || !Number.isFinite(id.expiresAt)) return;
    const t = now();
    const warnAt = id.expiresAt - 5 * 60_000;
    const target = t < warnAt ? warnAt : id.expiresAt;
    const rawDelay = Math.max(target - t, 0);
    const delay = Math.min(
      rawDelay === 0 ? Math.max(expiryNextRefreshAt - t, 5_000) : rawDelay,
      2_147_483_647,
    );
    expiryTimer =
      setT?.(() => {
        expiryTimer = null;
        if (now() >= (session.identity?.expiresAt ?? Infinity))
          refreshIdentity()
            .then(() => refreshProjects())
            .catch(() => {});
        else {
          render();
          scheduleExpiry();
        }
      }, delay) ?? null;
  };
  const hideAccountUi = () => {
    disposeDashboardHistory();
    disposeHistoryRestore();
    if (canonicalAdapter.enabled) {
      canonicalSelection += 1;
      canonicalHead = null;
      canonicalStructuredHead = false;
      confirmedRollingBaseHtml = null;
      rollingController?.clear({ silent: true });
      canonicalSiteTitle = null;
      canonicalOwner = null;
      canonicalBusy = false;
      canonicalAttempt = null;
      paletteSaveAttempt = null;
      canonicalConflict = false;
      canonicalCapacity = false;
      listRevisionMismatch = false;
      creating = false;
      pendingCreation = null;
      createTitle.value = createBrief.value = "";
      canonicalEditVersion = canonicalSavedVersion = 0;
      editorBuffer.quarantine();
      try {
        setDraftHtml?.("");
      } catch {
        /* editor seam unavailable, dispatch stays fenced */
      }
    }
    v8ListPaint = null;
    resetDashboardFilters();
    listEl.innerHTML = "";
    historyEl.innerHTML = "";
  };
  // After a switch/quarantine, acknowledge so an explicit re-open
  // under the new identity can proceed (never resurrects buffers).
  const ackQuarantineIfNeeded = () => {
    if (session.identity?.status === "quarantined" || session.autosave?.status === "quarantined")
      session = acknowledgeQuarantine(session);
  };
  const identityMatches = (binding) =>
    session.identity?.status === "active" &&
    session.identity.accountRef === binding?.accountRef &&
    session.identity.epoch === binding?.epoch;

  let identityRefreshInFlight = null;
  let identityRefreshEpoch = null;
  function refreshIdentity() {
    // Coalesce concurrent refreshes (hint storms, pageshow+storage):
    // one identity read at a time, shared by all callers.
    const state = verifiedWorkspacePorts?.refreshState?.();
    // Paused verified ports are not a sign-out response. Do not latch a
    // null read while hidden that a subsequent pageshow could inherit.
    if (state?.paused) return Promise.resolve({ accepted: false, reason: "session_changed" });
    if (identityRefreshInFlight) {
      // A direct storage/expiry hint may precede a lifecycle fence.
      // Drain its stale mount presentation, then verify the resumed epoch.
      if (state && identityRefreshEpoch !== state.epoch)
        return identityRefreshInFlight.then(refreshIdentity, refreshIdentity);
      return identityRefreshInFlight;
    }
    identityRefreshEpoch = state?.epoch ?? null;
    identityRefreshInFlight = refreshIdentityOnce(state?.epoch).finally(() => {
      identityRefreshInFlight = null;
    });
    return identityRefreshInFlight;
  }
  async function refreshIdentityOnce(refreshEpoch) {
    const current = () => {
      const state = verifiedWorkspacePorts?.refreshState?.();
      return !state || (!state.paused && state.epoch === refreshEpoch);
    };
    let read = null,
      unauthorized = false;
    try {
      if (verifiedWorkspacePorts) {
        const verified = await verifiedWorkspacePorts.refresh();
        read = verified
          ? {
              // Local presentation epoch/key label only. Server authorization
              // and all actual request ports remain owned by the controller.
              epoch: Math.max(session.identity?.epoch ?? 0, verified.epoch) + 1,
              keyId: "verified-controller",
              accountRef: verified.accountRef,
              expiresAt: verified.expiresAt,
            }
          : null;
        unauthorized = !verified;
      } else {
        const res = await fetchFn(ep.identity, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "manual",
        });
        // An explicit 401 is a signed-out read, NOT a malformed one
        // (task-16 bug): end the identity, clear painted account UI,
        // and fence held saves so they can never settle "Saved".
        // Transport/5xx/malformed reads keep the old behavior below.
        unauthorized = res?.status === 401;
        read = res?.ok ? await res.json().catch(() => null) : null;
      }
    } catch {
      read = null;
    }
    if (!current()) return { accepted: false, reason: "session_changed" };
    if (unauthorized) {
      const wasActive = session.identity?.status === "active";
      const outMsg = announceSignedOut(session, ownTabId);
      const r = confirmSignOut(session, "sign_out_discard_local");
      session = r.session;
      signedOutNotice = wasActive || signedOutNotice;
      saveUnknown = false;
      externalSaveLabel = null; // old account Saved label never paints
      unresolvedReceipt = null;
      remoteRevision = null;
      pendingRestore = null;
      historyModel = null;
      if (expiryTimer !== null) {
        clearT?.(expiryTimer);
        expiryTimer = null;
      }
      conflictDismissedFor = null;
      if (retryTimer !== null) {
        clearT?.(retryTimer);
        retryTimer = null;
      }
      hideAccountUi();
      showNote(actionNoteEl, "");
      showNote(remoteNoteEl, "");
      announceIdentity();
      if (outMsg) {
        try {
          chan?.postMessage?.(outMsg);
        } catch {
          /* hint only */
        }
      }
      render();
      return {
        accepted: false,
        signedOut: true,
        reason: "signed_out",
        hideDraft: true,
        quarantineBuffers: true,
      };
    }
    const r = acceptIdentityRead(session, read, now());
    session = r.session;
    if (r.accepted) signedOutNotice = false;
    if (r.accepted && (session.identity?.expiresAt ?? 0) > now()) {
      expiryRefreshAttempts = 0;
      expiryNextRefreshAt = 0;
    }
    if (r.hideDraft) {
      hideAccountUi();
      saveUnknown = false;
      externalSaveLabel = null;
    }
    // Quarantine acknowledged here: held responses are fenced by
    // identityMatches/presentation at settle, so clearing the old
    // buffer now cannot let a late ack paint or mark anything saved.
    if (r.quarantineBuffers) ackQuarantineIfNeeded();
    if (r.accepted) announceIdentity();
    if (r.hideDraft) {
      pendingRestore = null;
      historyModel = null;
    }
    if (verifiedWorkspacePorts && r.accepted) {
      const captured = verifiedWorkspacePorts.getIdentity();
      const lease = await canonicalAdapter.refresh();
      if (!current()) return { accepted: false, reason: "session_changed" };
      const currentIdentity = verifiedWorkspacePorts.getIdentity();
      if (
        lease.action !== "accept" ||
        !captured ||
        !currentIdentity ||
        captured.epoch !== currentIdentity.epoch ||
        captured.accountRef !== currentIdentity.accountRef
      ) {
        hideAccountUi();
        session = confirmSignOut(session, "sign_out_discard_local").session;
        render();
        return { accepted: false, reason: "session_changed", hideDraft: true };
      }
    }
    if (verifiedWorkspacePorts && r.accepted) {
      const captured = verifiedWorkspacePorts.getIdentity();
      const pending = await verifiedWorkspacePorts.readCreationPending();
      if (!current()) return { accepted: false, reason: "session_changed" };
      if (
        captured &&
        verifiedWorkspacePorts.getIdentity()?.epoch === captured.epoch &&
        pending.status === "pending"
      ) {
        showNote(
          actionNoteEl,
          "A prior creation is unconfirmed. Re-enter exactly the original website name and idea, then choose Create to retry the same request.",
        );
      }
    }
    scheduleExpiry();
    render();
    return r;
  }

  // #227 (ChatGPT 8102440715): overlapping list reads — only the
  // latest may paint or set failure state; an older empty success or
  // failure resolving after a newer list must discard whole.
  let listReadSequence = 0;
  async function refreshProjects(focusProjectId = null) {
    // A same-owner dashboard refresh after a lost restore acknowledgement
    // could repaint the new revision and discard its only visible Check.
    // Identity changes still invalidate the sheet through the usual fence.
    const holdRestoreCheck = () => dashboardHistoryMenu?.busy() && dashboardHistoryMenu.current();
    if (holdRestoreCheck()) return { action: "discard", reason: "restore_pending" };
    const plan = planBoundRead(session, "list", now());
    if (!plan.allowed) {
      render();
      return plan;
    }
    const readSequence = ++listReadSequence;
    const superseded = () => readSequence !== listReadSequence;
    const focusedId = focusProjectId ?? doc.activeElement?.dataset?.projectId ?? null;
    let res, payload;
    if (canonicalAdapter.enabled) {
      const result = await canonicalAdapter.list({ dashboard: dashboardV8Enabled });
      if (superseded()) return { action: "discard", reason: "superseded" };
      if (!identityMatches(plan.binding)) return { action: "discard", reason: "identity_changed" };
      if (holdRestoreCheck()) return { action: "discard", reason: "restore_pending" };
      if (result.action !== "accept" || !Array.isArray(result.projects)) {
        // #227: identity already matched above; a failed refresh
        // must not wipe the already-loaded list (saved-project
        // buttons vanished on editor->dashboard return).
        listRevisionMismatch = result.reason === "stale_history" && !!canonicalHead;
        listRefreshFailed = !listRevisionMismatch;
        listFailedAccountRef = session.identity?.accountRef ?? null;
        render();
        return result;
      }
      payload = result.projects;
    } else
      try {
        res = await fetchFn(ep.projects, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "manual",
          headers: plan.headers,
        });
        payload = await res.json().catch(() => null);
      } catch {
        if (superseded()) return { action: "discard", reason: "superseded" };
        if (!identityMatches(plan.binding))
          return { action: "discard", reason: "identity_changed" };
        listRefreshFailed = true;
        listFailedAccountRef = session.identity?.accountRef ?? null;
        render();
        return { action: "none", reason: "transport_failed" };
      }
    if (superseded()) return { action: "discard", reason: "superseded" };
    // Held across an account switch: discard whole, never paint or
    // let the bound settle end the new identity.
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      render();
      return { action: "discard", reason: "identity_changed" };
    }
    if (
      !canonicalAdapter.enabled &&
      (res.status === 401 || (res.status === 409 && payload?.error === "session_changed"))
    ) {
      const r = await refreshIdentity();
      if (r.accepted || r.signedOut) {
        render();
        return { action: "discard", reason: r.signedOut ? "signed_out" : "session_changed" };
      }
    }
    const items = Array.isArray(payload) ? payload : payload?.projects;
    if (
      !Array.isArray(payload) &&
      payload &&
      (payload.epoch !== undefined || payload.accountRef !== undefined)
    ) {
      const vis = listVisibility(session, payload, now());
      if (vis.action !== "show") {
        hideAccountUi();
        render();
        return { action: "discard", reason: vis.reason };
      }
    }
    const settled = canonicalAdapter.enabled
      ? { action: "accept", reason: "ok", payload: items }
      : settleBoundRead(
          session,
          plan.binding,
          "list",
          { status: res.status, error: payload?.error },
          items,
          now(),
        );
    session = settled.session ?? session;
    if (settled.action !== "accept") {
      if (settled.hideDraft) hideAccountUi();
      ackQuarantineIfNeeded();
      render();
      return settled;
    }
    listRefreshFailed = false;
    listRevisionMismatch = false;
    listFailedAccountRef = null;
    const listOwner = verifiedWorkspacePorts?.getIdentity();
    // Landing navigation verifies and loads the list before showing the
    // dashboard, then entering that stage refreshes it again. Keep the
    // exact same verified rows and their selected Preview intent instead
    // of destroying their DOM during an equivalent successful read.
    const v8Key =
      dashboardV8Enabled && canonicalAdapter.enabled
        ? JSON.stringify([
            plan.binding.accountRef,
            !!dashboardPublicationLauncher,
            plan.binding.epoch,
            plan.binding.expiresAt,
            listOwner?.accountRef,
            listOwner?.epoch,
            listOwner?.expiresAt,
            items.map((project) => [
              project.projectId,
              project.title,
              project.inputVersion,
              project.revisionId,
              project.publicationState,
              cardBadge(session, project.projectId),
            ]),
          ])
        : null;
    if (v8Key !== null && v8ListPaint?.key === v8Key) {
      if (focusProjectId)
        Array.from(listEl.children ?? [])
          .flatMap((row) =>
            Array.from(row.children ?? []).flatMap((node) => [
              node,
              ...Array.from(node.children ?? []),
            ]),
          )
          .find((button) => button.dataset?.projectId === focusProjectId)
          ?.focus?.();
      applyProjectFilter();
      render();
      return settled;
    }
    const previousPaint = v8ListPaint;
    disposeDashboardHistory();
    const paint =
      v8Key === null
        ? null
        : {
            key: v8Key,
            binding: plan.binding,
            owner: listOwner,
            pending: 0,
          };
    v8ListPaint = paint;
    // A genuine change replaces the old rows and invalidates held
    // previews; tell the same verified account what to do next.
    if (
      previousPaint?.pending &&
      identityMatches(previousPaint.binding) &&
      previousPaint.binding.expiresAt === plan.binding.expiresAt &&
      previousPaint.owner?.epoch === listOwner?.epoch &&
      previousPaint.owner?.accountRef === listOwner?.accountRef &&
      previousPaint.owner?.expiresAt === listOwner?.expiresAt &&
      mountStage === "projects"
    )
      showNote(actionNoteEl, previewChangedNote);
    listEl.innerHTML = "";
    if (!items.length && !dashboardV8Enabled) {
      const li = doc.createElement("li");
      li.textContent = "No websites yet";
      listEl.appendChild(li);
    }
    for (const [recentIndex, p] of items.entries()) {
      if (dashboardV8Enabled && canonicalAdapter.enabled) {
        const { card, open: button } = createDashboardV8Card({
          document: doc,
          project: p,
          badge: cardBadge(session, p.projectId),
          onOpen: open,
          onPublish:
            dashboardPublicationLauncher && p.revisionId
              ? async (project) => {
                  const launcher = dashboardPublicationLauncher;
                  if (
                    mountStage !== "projects" ||
                    v8ListPaint !== paint ||
                    !identityMatches(plan.binding) ||
                    listRefreshFailed ||
                    listRevisionMismatch ||
                    restorePending() ||
                    !launcher
                  )
                    return;
                  const opened = await openCanonical(project);
                  if (!["opened", "reloaded", "already_open"].includes(opened.action)) return;
                  const owner = verifiedWorkspacePorts?.getIdentity();
                  if (
                    (verifiedWorkspacePorts &&
                      (owner?.accountRef !== listOwner?.accountRef ||
                        owner?.epoch !== listOwner?.epoch)) ||
                    !identityMatches(plan.binding) ||
                    dashboardPublicationLauncher !== launcher
                  )
                    return;
                  if (
                    canonicalHead?.projectId !== project.projectId ||
                    canonicalHead?.revisionId !== project.revisionId
                  ) {
                    showNote(
                      actionNoteEl,
                      "A newer saved version exists. Review it in the editor before publishing.",
                    );
                    render();
                    return;
                  }
                  launcher({ projectId: project.projectId, revisionId: project.revisionId });
                }
              : null,
          onMore:
            historyRestoreEnabled && typeof captureClient === "function" && p.revisionId
              ? (project, trigger) => {
                  const sameOwner = () =>
                    identityMatches(plan.binding) &&
                    session.identity.expiresAt === plan.binding.expiresAt &&
                    (plan.binding.expiresAt ?? 0) > now() &&
                    (!verifiedWorkspacePorts ||
                      (() => {
                        const owner = verifiedWorkspacePorts.getIdentity();
                        return (
                          owner?.accountRef === listOwner?.accountRef &&
                          owner?.epoch === listOwner?.epoch &&
                          owner?.expiresAt === listOwner?.expiresAt &&
                          owner?.expiresAt === plan.binding.expiresAt
                        );
                      })());
                  const isCurrent = () =>
                    mountStage === "projects" &&
                    v8ListPaint === paint &&
                    !listRefreshFailed &&
                    !listRevisionMismatch &&
                    sameOwner();
                  const canRestore = () =>
                    isCurrent() &&
                    !checking &&
                    !creating &&
                    !canonicalBusy &&
                    !saveUnknown &&
                    !canonicalConflict &&
                    !(
                      restoreFlow &&
                      ["applying", "checking", "unknown"].includes(restoreFlow.getState().phase)
                    ) &&
                    (!canonicalHead ||
                      (!editorBuffer.view().dirty &&
                        canonicalEditVersion === canonicalSavedVersion &&
                        getDraftHtml() === editorBuffer.view().html));
                  if (!isCurrent() || dashboardHistoryMenu?.busy()) return;
                  disposeDashboardHistory();
                  dashboardHistoryMenu = mountDashboardHistoryMenu({
                    document: doc,
                    project,
                    trigger,
                    captureClient,
                    isCurrent,
                    canRestore,
                    onDismiss: () => {
                      dashboardHistoryMenu = null;
                    },
                    onRestored: async (receipt) => {
                      if (!isCurrent()) return;
                      // Restore opens the new confirmed revision, as Direct V8
                      // specifies, rather than applying an old preview or publishing.
                      const result = await openCanonical(project, {
                        expectedRevision: {
                          projectId: receipt.projectId,
                          revisionId: receipt.revisionId,
                          draftVersion: receipt.draftVersion,
                        },
                        currentView: sameOwner,
                      });
                      if (!["opened", "reloaded", "already_open"].includes(result.action))
                        showNote(actionNoteEl, "Version restored. Reopen the website to view it.");
                      await refreshProjects();
                      render();
                    },
                  });
                }
              : null,
          onPreview:
            typeof captureClient === "function"
              ? async (project) => {
                  const isCurrent = () =>
                    mountStage === "projects" &&
                    v8ListPaint === paint &&
                    !listRefreshFailed &&
                    !listRevisionMismatch &&
                    identityMatches(plan.binding) &&
                    session.identity.expiresAt === plan.binding.expiresAt &&
                    (plan.binding.expiresAt ?? 0) > now() &&
                    (!verifiedWorkspacePorts ||
                      (() => {
                        const owner = verifiedWorkspacePorts.getIdentity();
                        return (
                          owner?.accountRef === plan.binding.accountRef &&
                          listOwner?.accountRef === owner.accountRef &&
                          owner.epoch === listOwner.epoch &&
                          owner.expiresAt === listOwner.expiresAt &&
                          owner.expiresAt === plan.binding.expiresAt
                        );
                      })());
                  if (!project.revisionId || !isCurrent()) return null;
                  let captured, result;
                  if (actionNoteEl.textContent === previewChangedNote) showNote(actionNoteEl, "");
                  paint.pending++;
                  try {
                    captured = await captureClient();
                    if (!isCurrent() || captured.contextIsCurrent?.() !== true) return null;
                    result = await captured.client.reopen(project.projectId);
                    if (!isCurrent() || captured.contextIsCurrent?.() !== true) return null;
                    if (
                      result?.status !== "ok" ||
                      result.project?.id !== project.projectId ||
                      result.project.revisionId !== project.revisionId ||
                      result.project.revision?.id !== "rev-" + project.revisionId ||
                      result.project.revision?.documentContractVersion !== 1
                    )
                      return null;
                  } finally {
                    try {
                      await captured?.close?.();
                    } finally {
                      paint.pending--;
                    }
                  }
                  return isCurrent() ? { html: result.project.revision.html, isCurrent } : null;
                }
              : null,
        });
        card.dataset.lwRecent = String(recentIndex);
        listEl.appendChild(card);
        if (focusedId && p.projectId === focusedId) button.focus?.();
        continue;
      }
      const li = doc.createElement("li");
      li.className = "lw-workspace-card";
      if (li.dataset) li.dataset.lwTitle = (p.title || "Untitled website").toLowerCase();
      const btn = doc.createElement("button");
      btn.type = "button";
      if (btn.dataset) btn.dataset.projectId = p.projectId;
      const badge = cardBadge(session, p.projectId);
      btn.textContent = (p.title || "Untitled website") + (badge ? ` — ${badge}` : "");
      btn.setAttribute?.("aria-label", btn.textContent);
      btn.addEventListener("click", () => open(p));
      li.appendChild(btn);
      const renameBtn = doc.createElement("button");
      renameBtn.type = "button";
      renameBtn.textContent = "Rename";
      renameBtn.setAttribute?.("aria-label", `Rename ${p.title || "Untitled website"}`);
      if (renameBtn.dataset) renameBtn.dataset.projectId = p.projectId;
      const deleteBtn = doc.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.textContent = "Delete";
      deleteBtn.setAttribute?.("aria-label", `Delete ${p.title || "Untitled website"}`);
      if (deleteBtn.dataset) deleteBtn.dataset.projectId = p.projectId;
      // One inline editor/confirm per card: repeat clicks refocus the
      // existing control instead of stacking duplicates.
      let inline = null;
      const clearInline = (refocus) => {
        for (const el of inline ?? []) el.remove?.();
        inline = null;
        refocus?.focus?.();
      };
      renameBtn.addEventListener("click", () => {
        if (inline) {
          inline[0].focus?.();
          return;
        }
        const input = doc.createElement("input");
        input.value = p.title || "";
        input.setAttribute?.("aria-label", `New name for ${p.title || "Untitled website"}`);
        const saveNameBtn = doc.createElement("button");
        saveNameBtn.type = "button";
        saveNameBtn.textContent = "Save name";
        const submitRename = async () => {
          const r = await renameProject(p, input.value);
          if (r.action === "renamed") return; // list repainted, focus restored there
          input.focus?.(); // guard/server failure: editor stays, fix and retry
        };
        saveNameBtn.addEventListener("click", submitRename);
        const cancelBtn = doc.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => {
          showNote(actionNoteEl, "");
          clearInline(renameBtn);
        });
        input.addEventListener?.("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault?.();
            submitRename();
          } else if (e.key === "Escape") {
            e.preventDefault?.();
            showNote(actionNoteEl, "");
            clearInline(renameBtn);
          }
        });
        inline = [input, saveNameBtn, cancelBtn];
        li.appendChild(input);
        li.appendChild(saveNameBtn);
        li.appendChild(cancelBtn);
        input.focus?.();
        input.select?.();
      });
      deleteBtn.addEventListener("click", async () => {
        if (inline) {
          inline[0].focus?.();
          return;
        }
        const plan = await deleteProject(p);
        if (plan.action !== "prompt") return;
        showNote(actionNoteEl, plan.copy);
        const confirmBtn = doc.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.textContent = "Confirm delete";
        confirmBtn.setAttribute?.("aria-label", `Confirm delete ${p.title || "Untitled website"}`);
        confirmBtn.addEventListener("click", () => deleteProject(p, "confirm_delete"));
        const cancelBtn = doc.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => {
          showNote(actionNoteEl, "");
          clearInline(deleteBtn);
        });
        confirmBtn.addEventListener?.("keydown", (e) => {
          if (e.key === "Escape") {
            e.preventDefault?.();
            showNote(actionNoteEl, "");
            clearInline(deleteBtn);
          }
        });
        cancelBtn.addEventListener?.("keydown", (e) => {
          if (e.key === "Escape") {
            e.preventDefault?.();
            showNote(actionNoteEl, "");
            clearInline(deleteBtn);
          }
        });
        inline = [confirmBtn, cancelBtn];
        li.appendChild(confirmBtn);
        li.appendChild(cancelBtn);
        cancelBtn.focus?.(); // safe choice first, never destructive
      });
      li.appendChild(renameBtn);
      li.appendChild(deleteBtn);
      listEl.appendChild(li);
      if (focusedId && p.projectId === focusedId) btn.focus?.();
    }
    applyProjectFilter();
    render();
    return settled;
  }

  async function createWebsite({ title, brief } = {}) {
    cancelReturnView();
    if (!canonicalAdapter.enabled || creating || canonicalBusy || saveUnknown || canonicalConflict)
      return { action: "blocked", reason: "check_or_wait" };
    if (
      canonicalHead &&
      (canonicalEditVersion !== canonicalSavedVersion ||
        getDraftHtml() !== editorBuffer.view().html)
    )
      return { action: "blocked", reason: "unsaved_changes" };
    const binding = session.identity;
    const owner = verifiedWorkspacePorts?.getIdentity();
    if (!identityMatches(binding) || (verifiedWorkspacePorts && !owner))
      return { action: "blocked", reason: "not_signed_in" };
    let attempt = pendingCreation;
    if (
      attempt &&
      (attempt.binding !== binding ||
        attempt.owner?.epoch !== owner?.epoch ||
        attempt.title !== title?.trim() ||
        attempt.brief !== brief)
    ) {
      return { action: "blocked", reason: "creation_unconfirmed" };
    }
    if (!attempt) {
      if (
        typeof title !== "string" ||
        !title.trim() ||
        title.trim().length > 120 ||
        typeof brief !== "string" ||
        brief.length > 4000
      )
        return { action: "blocked", reason: "invalid" };
      attempt = {
        binding,
        owner,
        title: title.trim(),
        brief,
        operationId: globalThis.crypto.randomUUID(),
      };
    }
    pendingCreation = attempt;
    creating = true;
    render();
    let result;
    try {
      const create = verifiedWorkspacePorts?.createDurably ?? canonicalAdapter.create;
      result = await create({
        operationId: attempt.operationId,
        title: attempt.title,
        brief: attempt.brief,
      });
    } catch {
      result = { action: "unknown", reason: "creation_unconfirmed" };
    }
    if (
      pendingCreation !== attempt ||
      !identityMatches(binding) ||
      (verifiedWorkspacePorts && verifiedWorkspacePorts.getIdentity()?.epoch !== owner.epoch)
    )
      return { action: "discard", reason: "session_changed" };
    creating = false;
    if (result.action === "unknown") {
      showNote(
        actionNoteEl,
        "Creation not confirmed. Retry the same request explicitly or check your websites. No automatic retry.",
      );
      render();
      return result;
    }
    pendingCreation = null;
    if (result.action !== "accept") {
      showNote(
        actionNoteEl,
        result.reason === "creation_unconfirmed"
          ? "A prior creation is unconfirmed. Re-enter exactly the original website name and idea."
          : result.reason === "storage_unavailable"
            ? "Creation unavailable because recovery storage is blocked. No new website request was sent."
            : "Website not created. Check your account and try again.",
      );
      render();
      return result;
    }
    createTitle.value = createBrief.value = "";
    // The acknowledgement is not a current revision. Exact reopen is required.
    const opened = await openCanonical({ projectId: result.projectId });
    if (
      ["opened", "reloaded", "already_open"].includes(opened.action) &&
      identityMatches(binding)
    ) {
      setCanonicalBrief?.(attempt.brief, result.projectId);
      showNote(actionNoteEl, "Website created. Generate when ready.");
    } else {
      showNote(actionNoteEl, "Website created. Open it from your websites.");
    }
    await refreshProjects();
    render();
    return { action: "created", projectId: result.projectId, opened: opened.action };
  }

  async function openCanonical(
    project,
    { discard = false, expectedRevision = null, currentView = () => true } = {},
  ) {
    if (!expectedRevision) cancelReturnView();
    if (creating || canonicalBusy || saveUnknown || restorePending())
      return { action: "blocked", reason: "check_or_wait" };
    if (
      canonicalHead &&
      !discard &&
      (canonicalEditVersion !== canonicalSavedVersion ||
        getDraftHtml() !== editorBuffer.view().html)
    ) {
      showNote(
        actionNoteEl,
        "Your unsaved edits are kept. Save or explicitly discard them before opening.",
      );
      return { action: "blocked", reason: "unsaved_changes" };
    }
    const binding = session.identity;
    if (!identityMatches(binding) || (binding.expiresAt ?? 0) <= now())
      return { action: "blocked", reason: "not_signed_in" };
    const verifiedOwner = verifiedWorkspacePorts?.getIdentity();
    if (
      verifiedWorkspacePorts &&
      (!verifiedOwner || verifiedOwner.accountRef !== binding.accountRef)
    )
      return { action: "blocked", reason: "not_signed_in" };
    disposeHistoryRestore();
    const current = ++canonicalSelection;
    canonicalCapacity = false;
    canonicalHead = null; // no Save while the new exact reopen is pending
    syncHistoryButton();
    canonicalStructuredHead = false;
    confirmedRollingBaseHtml = null;
    rollingController?.clear({ silent: true });
    canonicalOwner = null;
    const beforeEdit = canonicalEditVersion;
    const result = await canonicalAdapter.open(project?.projectId, { paint: false });
    if (
      !identityMatches(binding) ||
      current !== canonicalSelection ||
      beforeEdit !== canonicalEditVersion
    )
      return { action: "discard", reason: "stale_selection" };
    if (result.action !== "accept") return result;
    const opened = result.project;
    // A returning view must not silently replace the selected revision.
    if (!currentView()) return { action: "discard", reason: "stale_selection" };
    if (
      expectedRevision &&
      (opened.projectId !== expectedRevision.projectId ||
        opened.revisionId !== expectedRevision.revisionId ||
        opened.draftVersion !== expectedRevision.draftVersion)
    ) {
      return { action: "blocked", reason: "revision_changed" };
    }
    const next = openProject(
      session,
      { projectId: opened.projectId, baseRevision: opened.draftVersion },
      now(),
    );
    if (!["opened", "reloaded", "already_open"].includes(next.action)) return next;
    if (expectedRevision) {
      const freshOwner = verifiedWorkspacePorts?.getIdentity();
      if (
        !freshOwner ||
        !verifiedOwner ||
        !identityMatches(binding) ||
        !currentView() ||
        binding.expiresAt <= now() ||
        freshOwner.expiresAt <= now() ||
        freshOwner.accountRef !== verifiedOwner.accountRef ||
        freshOwner.epoch !== verifiedOwner.epoch ||
        freshOwner.expiresAt !== verifiedOwner.expiresAt
      )
        return { action: "discard", reason: "stale_selection" };
    }
    let recoveredHtml = null;
    if (expectedRevision?.dirty === true) {
      // The fresh account and exact saved revision have been verified above.
      // Only that account's existing memory-buffer record can restore edits.
      const retained = verifiedWorkspacePorts?.currentBuffer()?.read(opened.projectId);
      if (
        retained?.status !== "ok" ||
        retained.draft.projectId !== opened.projectId ||
        retained.draft.baseRevisionId !== opened.revisionId ||
        retained.draft.draftVersion !== opened.draftVersion
      )
        return { action: "blocked", reason: "local_draft_unavailable" };
      recoveredHtml = retained.draft.html;
    }
    try {
      if (typeof setDraftHtml !== "function") throw Error("missing editor port");
      setDraftHtml(recoveredHtml ?? opened.html, opened);
    } catch {
      canonicalHead = null;
      return { action: "blocked", reason: "paint_failed" };
    }
    if (!identityMatches(binding) || current !== canonicalSelection || !currentView()) {
      if (expectedRevision && current === canonicalSelection) hideAccountUi();
      return { action: "discard", reason: "stale_selection" };
    }
    session = next.session;
    const currentOwner = verifiedWorkspacePorts?.getIdentity();
    if (
      verifiedWorkspacePorts &&
      (!currentOwner ||
        currentOwner.epoch !== verifiedOwner.epoch ||
        currentOwner.accountRef !== verifiedOwner.accountRef ||
        currentOwner.expiresAt !== verifiedOwner.expiresAt)
    ) {
      hideAccountUi();
      return { action: "discard", reason: "session_changed" };
    }
    canonicalOwner =
      verifiedOwner ??
      Object.freeze({
        status: "active",
        epoch: binding.epoch,
        accountRef: binding.accountRef,
        expiresAt: binding.expiresAt,
      });
    canonicalHead = {
      projectId: opened.projectId,
      revisionId: opened.revisionId,
      draftVersion: opened.draftVersion,
    };
    canonicalStructuredHead = opened.structured === true;
    confirmedRollingBaseHtml = opened.revisionId ? opened.html : null;
    canonicalSiteTitle = opened.title;
    canonicalEditVersion = canonicalSavedVersion = 0;
    canonicalAttempt = null;
    canonicalConflict = false;
    canonicalCapacity = false;
    editorBuffer.loadSaved({ html: opened.html });
    if (recoveredHtml !== null && recoveredHtml !== opened.html) {
      // Recovery is display only. An explicit Save is still required; never
      // autosave merely because a hidden tab or picker returned.
      editorBuffer.edit({ html: recoveredHtml });
      canonicalEditVersion = 1;
      externalSaveLabel = "Unsaved changes";
    } else {
      externalSaveLabel = opened.draftVersion === 0 ? "Not saved yet" : "Saved";
    }
    saveUnknown = false;
    historyEl.innerHTML = "";
    showNote(actionNoteEl, "");
    render();
    void rollingController?.bind(canonicalHead, { structured: canonicalStructuredHead });
    return next;
  }
  // This is an ephemeral view preference, never an authorization or cached draft.
  function captureReturnView() {
    const current = verifiedWorkspacePorts?.getIdentity();
    const presentation = session.identity;
    // The presentation and verified controller have independent epoch domains.
    // Validate each within its own domain, and require the same current account.
    if (
      !canonicalHead ||
      !canonicalOwner ||
      !current ||
      !identityMatches(presentation) ||
      presentation.accountRef !== current.accountRef ||
      presentation.expiresAt <= now() ||
      canonicalOwner.accountRef !== current.accountRef ||
      canonicalOwner.epoch !== current.epoch ||
      canonicalOwner.expiresAt !== current.expiresAt ||
      current.expiresAt <= now() ||
      canonicalBusy ||
      creating ||
      saveUnknown ||
      canonicalConflict ||
      restorePending() ||
      !canonicalHead.revisionId
    )
      return null;
    const html = getDraftHtml();
    const dirty =
      canonicalEditVersion !== canonicalSavedVersion ||
      editorBuffer.view().dirty ||
      html !== editorBuffer.view().html;
    if (!dirty && externalSaveLabel !== "Saved") return null;
    if (dirty) {
      // Keep only the current verified owner's draft in the existing bounded
      // memory buffer. The hidden fence still invalidates every read/paint port.
      // No localStorage, network Save, or draft bytes in the return intent.
      const retained = verifiedWorkspacePorts.currentBuffer()?.retain({
        projectId: canonicalHead.projectId,
        baseRevisionId: canonicalHead.revisionId,
        draftVersion: canonicalHead.draftVersion,
        html,
      });
      if (retained?.status !== "retained") return null;
    }
    returnChecking = true;
    return Object.freeze({
      viewVersion: ++returnViewVersion,
      accountRef: current.accountRef,
      projectId: canonicalHead.projectId,
      revisionId: canonicalHead.revisionId,
      draftVersion: canonicalHead.draftVersion,
      expiresAt: current.expiresAt,
      dirty,
      focusId: captureReturnFocus(doc),
    });
  }
  function cancelReturnView() {
    returnViewVersion++;
    if (!returnChecking) return;
    returnChecking = false;
    if (!canonicalHead) externalSaveLabel = null;
    render();
  }
  async function restoreReturnView(intent, currentView) {
    const stillCurrent = () => currentView() && intent?.viewVersion === returnViewVersion;
    if (!stillCurrent()) return false;
    const fresh = verifiedWorkspacePorts?.getIdentity();
    if (
      canonicalHead ||
      !fresh ||
      fresh.accountRef !== intent.accountRef ||
      intent.expiresAt <= now() ||
      fresh.expiresAt <= now()
    ) {
      cancelReturnView();
      return false;
    }
    // Reuse the ordinary authoritative open flow; no automatic Save.
    const result = await openCanonical(
      { projectId: intent.projectId },
      { expectedRevision: intent, currentView: stillCurrent },
    );
    if (!stillCurrent()) return false;
    returnChecking = false;
    if (!["opened", "reloaded", "already_open"].includes(result.action)) {
      showNote(
        actionNoteEl,
        "This website could not be reopened automatically. Choose it from Your websites.",
      );
      if (!canonicalHead) externalSaveLabel = "Choose a website to reopen";
      render();
      return false;
    }
    render();
    // Presentation only: restore a still-usable stable control, otherwise the
    // heading. The existing successful/current return guard still dominates.
    if (stillCurrent()) restoreReturnFocus(doc, intent.focusId);
    return true;
  }
  function open(project) {
    if (canonicalAdapter.enabled) return openCanonical(project);
    if (flags?.R92_FE2_ENABLED === "true") {
      const guard = planReopen({
        env: flags,
        project: project ?? {},
        session: {
          accountBound: session.identity?.status === "active",
          saveUnknown,
          dirty: session.autosave?.status === "dirty",
          currentProjectId: session.autosave?.projectId,
          conflict: session.autosave?.status === "conflict",
        },
      });
      if (!guard.allowed) {
        statusEl.textContent = guard.copy ?? "This website can't be opened right now.";
        return { action: "blocked", reason: guard.reason };
      }
    }
    const target = {
      projectId: project?.projectId,
      baseRevision: Number.isInteger(project?.baseRevision)
        ? project.baseRevision
        : Number.isInteger(project?.revision)
          ? project.revision
          : undefined,
    };
    const r = openProject(session, target, now());
    session = r.session ?? session;
    if (r.action === "opened" || r.action === "reloaded") {
      saveUnknown = false;
      unresolvedReceipt = null;
      editedSinceUnknown = false;
      lastToken = null;
    } else if (r.action === "already_open") {
      // Same project re-open must not clear an unresolved receipt:
      // the original operation is still unconfirmed (Dot recovery).
      lastToken = null;
    } else if (r.reason === "unsaved_changes") {
      statusEl.textContent = "Save your current website before opening another";
      return r;
    } else if (r.hideDraft) hideAccountUi();
    render();
    return r;
  }

  const tokenFor = (html) => {
    const s = typeof html === "string" ? html : "";
    return s.length ? `draft:${s.length}:${s}` : "draft:empty";
  };

  function recoverCanonicalLocalDraft() {
    const owner = verifiedWorkspacePorts?.getIdentity();
    if (
      !owner ||
      !canonicalOwner ||
      owner.accountRef !== canonicalOwner.accountRef ||
      owner.epoch !== canonicalOwner.epoch ||
      !canonicalHead ||
      canonicalBusy ||
      editorBuffer.view().dirty
    )
      return { action: "blocked", reason: "no_verified_editor" };
    const result = verifiedWorkspacePorts.currentBuffer()?.read(canonicalHead.projectId);
    const draft = result?.draft;
    if (result?.status !== "ok" || !draft) return { action: "none", reason: "no_local_draft" };
    if (
      draft.baseRevisionId !== canonicalHead.revisionId ||
      draft.draftVersion !== canonicalHead.draftVersion
    )
      return { action: "blocked", reason: "newer_revision" };
    try {
      setDraftHtml(draft.html, {
        projectId: canonicalHead.projectId,
        draftVersion: canonicalHead.draftVersion,
      });
      return edit(draft.html, { rolling: false });
    } catch {
      return { action: "blocked", reason: "paint_failed" };
    }
  }

  function edit(html, { rolling = true } = {}) {
    cancelReturnView();
    if (canonicalAdapter.enabled) {
      if (!canonicalHead || !identityMatches(session.identity))
        return { action: "blocked", reason: "no_verified_editor" };
      canonicalEditVersion += 1;
      const draft = typeof html === "string" ? html : getDraftHtml();
      editorBuffer.edit({ html: draft });
      if (verifiedWorkspacePorts && editorBuffer.view().dirty) {
        const kept = verifiedWorkspacePorts.currentBuffer()?.retain({
          projectId: canonicalHead.projectId,
          baseRevisionId: canonicalHead.revisionId,
          draftVersion: canonicalHead.draftVersion,
          html: draft,
        });
        if (kept?.status !== "retained")
          showNote(actionNoteEl, "Local recovery unavailable. Save or download before leaving.");
      }
      externalSaveLabel = saveUnknown
        ? "Check save status"
        : canonicalCapacity
          ? "Save limit reached — unsaved changes"
          : "Unsaved changes";
      if (rolling) rollingController?.queue(draft);
      render();
      return { action: saveUnknown ? "held_unknown_receipt" : "dirty" };
    }
    const token = tokenFor(html ?? getDraftHtml());
    if (token === lastToken && session.autosave?.status === "clean") {
      render();
      return { action: "none", reason: "unchanged" };
    }
    const r = editProject(session, token);
    session = r.session ?? session;
    editorBuffer.edit({ html: typeof html === "string" ? html : getDraftHtml() });
    if (saveUnknown) {
      editedSinceUnknown = true;
      // Preserve newer edits; dispatch gate stays closed (Dot).
      if (autosaveTimer !== null) {
        clearT?.(autosaveTimer);
        autosaveTimer = null;
      }
      showNote(
        actionNoteEl,
        "Check save status before saving again. Your newer edits are kept here.",
      );
      render();
      return { ...r, action: "held_unknown_receipt", reason: "unknown_receipt_pending" };
    }
    if (r.action === "schedule" || r.action === "coalesced") {
      lastToken = token;
      if (autosaveTimer !== null) clearT?.(autosaveTimer);
      autosaveTimer =
        setT?.(() => {
          autosaveTimer = null;
          save().catch(() => {});
        }, autosaveMs) ?? null;
    }
    render();
    return r;
  }

  // Verified confirmed canonical Save settlement, shared by the
  // direct Save path and the lost-acknowledgement Check path so both
  // emit exactly the same detail exactly once. Callers set this only
  // on a confirmed saved result for the still-current
  // selection/identity/head, never on unknown or error outcomes.
  function emitCanonicalSaved(savedHead, { firstSave, accountRef }) {
    try {
      const Event = doc?.defaultView?.CustomEvent ?? globalThis.CustomEvent;
      doc?.dispatchEvent?.(
        new Event("liveward:canonical-saved", {
          detail: Object.freeze({
            confirmed: true,
            firstSave: firstSave === true,
            projectId: savedHead.projectId,
            revisionId: savedHead.revisionId,
            draftVersion: savedHead.draftVersion,
            accountRef: accountRef ?? null,
          }),
        }),
      );
    } catch {
      /* a listener failure never changes the Save result */
    }
  }

  async function saveCanonical() {
    if (
      !canonicalHead ||
      !identityMatches(session.identity) ||
      (session.identity.expiresAt ?? 0) <= now()
    )
      return { action: "blocked", reason: "no_verified_editor" };
    if (restorePending()) return { action: "blocked", reason: "restore_pending" };
    if (canonicalBusy || saveUnknown || canonicalConflict)
      return {
        action: "blocked",
        reason: canonicalBusy
          ? "save_in_flight"
          : saveUnknown
            ? "unknown_receipt_pending"
            : "reopen_first",
      };
    const head = canonicalHead;
    const binding = session.identity;
    const selection = canonicalSelection;
    // The candidate transforms only the first saved v1 draft, before the
    // existing buffer, consent and hash/receipt logic. Fence the async hash
    // against changes to account, selection, head, and local edits.
    if (
      savedFaviconEnabled === true &&
      head.revisionId === null &&
      head.draftVersion === 0 &&
      typeof applyFirstSaveHtml === "function" &&
      // #69: an unchanged section-based Create page is saved as its
      // sections (the renderer owns that page), so it is not rewritten.
      !generatedSectionsFor(getDraftHtml())
    ) {
      const original = getDraftHtml(),
        editVersion = canonicalEditVersion;
      if (editorBuffer.view().dirty || original !== editorBuffer.view().html) {
        let next = original;
        canonicalBusy = true;
        syncHistoryButton();
        try {
          const { prepareNewSavedFavicon } = await import("./v1-favicon.mjs");
          next = await prepareNewSavedFavicon(original, { siteName: canonicalSiteTitle });
        } catch {
          // If the optional candidate cannot load, keep the original Save path.
          next = original;
        } finally {
          if (selection === canonicalSelection) {
            canonicalBusy = false;
            syncHistoryButton();
          }
        }
        if (
          selection !== canonicalSelection ||
          canonicalHead !== head ||
          !identityMatches(binding) ||
          !(fencedCanonicalOwner()?.expiresAt > now()) ||
          binding.expiresAt <= now() ||
          canonicalEditVersion !== editVersion ||
          getDraftHtml() !== original
        )
          return { action: "discard", reason: "identity_or_selection_changed" };
        if (next !== original) {
          const applied = applyFirstSaveHtml(original, next, head.projectId) === true;
          if (
            selection !== canonicalSelection ||
            canonicalHead !== head ||
            !identityMatches(binding) ||
            !(fencedCanonicalOwner()?.expiresAt > now())
          )
            return { action: "discard", reason: "identity_or_selection_changed" };
          const after = getDraftHtml();
          if (applied && after === next) edit(next);
          // A pending/non-current editor may refuse the optional preparation.
          // Unchanged original bytes remain eligible for the original Save.
          else if (applied || after !== original)
            return { action: "blocked", reason: "favicon_editor_unavailable" };
        }
      }
    }
    const promotion = rollingController?.promotion() ?? { allowed: true };
    if (!promotion.allowed) {
      showNote(actionNoteEl, "Resolve the private working draft before saving a new version.");
      render();
      return { action: "blocked", reason: promotion.reason };
    }
    const version = canonicalEditVersion;
    const html = getDraftHtml();
    let headSaved = false;
    editorBuffer.edit({ html });
    if (!editorBuffer.view().dirty) return { action: "none", reason: "clean" };
    const plan = editorBuffer.planSave();
    if (!plan.allowed) return { action: "blocked", reason: plan.reason };
    canonicalBusy = true;
    canonicalAttempt = {
      version,
      seq: plan.seq,
      html,
    };
    externalSaveLabel = "Saving…";
    render();
    let result;
    try {
      result = await canonicalAdapter.save(
        head.projectId,
        html,
        promotion.rollingToken
          ? {
              baseRevisionId: head.revisionId,
              draftVersion: head.draftVersion,
              rollingToken: promotion.rollingToken,
            }
          : null,
      );
    } finally {
      if (selection === canonicalSelection) canonicalBusy = false;
    }
    if (selection !== canonicalSelection || !identityMatches(binding) || canonicalHead !== head)
      return { action: "discard", reason: "identity_or_selection_changed" };
    if (result.kind === "saved") {
      canonicalCapacity = false;
      canonicalHead = {
        projectId: head.projectId,
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
      };
      canonicalSavedVersion = version;
      canonicalStructuredHead = head.draftVersion === 0 && !!generatedSectionsFor(html);
      confirmedRollingBaseHtml = html;
      rollingController?.clear({ silent: true });
      verifiedWorkspacePorts?.currentBuffer()?.discard({
        projectId: head.projectId,
        baseRevisionId: head.revisionId,
        draftVersion: head.draftVersion,
        html,
      });
      editorBuffer.edit({ html: getDraftHtml() });
      const state = editorBuffer.settleSave({ kind: "saved", confirmed: true, seq: plan.seq });
      externalSaveLabel = state.dirty ? "Unsaved changes" : state.saveState;
      canonicalAttempt = null;
      headSaved = true;
    } else if (result.unknown) {
      canonicalCapacity = false;
      saveUnknown = true;
      editorBuffer.settleSave({ kind: "unknown" });
      externalSaveLabel = "Check save status";
    } else {
      canonicalAttempt = null;
      canonicalConflict = result.kind === "newer_revision" || result.kind === "conflict";
      canonicalCapacity = result.reason === "capacity" && !canonicalConflict;
      const rollingSaveBlocked =
        !!promotion.rollingToken &&
        ["storage_unavailable", "local_only", "invalid", "busy", "unsupported_revision"].includes(
          result.reason,
        );
      if (canonicalCapacity || rollingSaveBlocked)
        editorBuffer.resolveUnknown({ outcome: "not_saved" });
      externalSaveLabel = canonicalConflict
        ? "A newer version exists — reopen before saving"
        : canonicalCapacity
          ? "Save limit reached — unsaved changes"
          : rollingSaveBlocked
            ? rollingSaveBlockedCopy
            : "Unsaved changes";
      if (result.reason === "rolling_resolution_required") {
        void rollingController?.refresh();
        showNote(actionNoteEl, "A working draft exists. Check or resolve it before saving.");
      }
      if (result.reason === "local_only") {
        showNote(
          actionNoteEl,
          "This draft remains on your device. Remove device-only file or blob links, then save again.",
        );
      }
    }
    render();
    // #69: a confirmed Save moved the head (a first Save gives the website
    // its first revision), so editors bound to it, like Sections, re-sync
    // while the person stays in the editor.
    if (headSaved) {
      const savedHead = canonicalHead;
      const bind = rollingController?.bind(savedHead, { structured: canonicalStructuredHead });
      if (bind)
        void bind.then(() => {
          if (
            canonicalHead === savedHead &&
            canonicalEditVersion !== version &&
            editorBuffer.view().dirty
          )
            rollingController.queue(getDraftHtml());
        });
      emitCanonicalSaved(savedHead, {
        firstSave: head.revisionId === null && head.draftVersion === 0,
        accountRef: canonicalOwner?.accountRef ?? binding.accountRef ?? null,
      });
    }
    return result;
  }
  async function save() {
    if (canonicalAdapter.enabled) return saveCanonical();
    if (typeof externalSave === "function") {
      const identityKey = (i) =>
        i ? `${i.epoch ?? ""}:${i.accountRef ?? ""}:${i.status ?? ""}` : "";
      const identityAtStart = identityKey(session.identity);
      // Joined mode: the save/reopen wire owns dispatch + exact-ack
      // settle. "Saved" only on its exact ack; unknown shows Check
      // and this path never resends (wire yields no dispatch).
      const r = await externalSave({
        projectId: session.autosave?.projectId ?? null,
        baseRevision: session.autosave?.baseRevision ?? 0,
        baseRevisionId: session.autosave?.baseRevisionId ?? null,
        draftVersion: session.autosave?.draftVersion,
        html: getDraftHtml(),
        identity: session.identity,
      });
      // Identity moved while held: stale label/unknown never paints
      // under the new account (discard whole).
      if (identityKey(session.identity) !== identityAtStart) {
        render();
        return { action: "discard", reason: "identity_changed", hideDraft: true };
      }
      saveUnknown = r?.saveUnknown === true;
      externalSaveLabel = r?.label ?? null;
      render();
      return r;
    }
    if (saveUnknown) {
      showNote(actionNoteEl, "Check save status before saving again.");
      render();
      return { action: "blocked", reason: "unknown_receipt_pending", receipt: unresolvedReceipt };
    }
    if (autosaveTimer !== null) {
      clearT?.(autosaveTimer);
      autosaveTimer = null;
    }
    if (session.autosave?.status === "clean" || !session.autosave) edit(getDraftHtml());
    else if (
      session.autosave?.status === "dirty" ||
      session.autosave?.status === "error" ||
      session.autosave?.status === "offline"
    ) {
      // Re-tokenize only if the draft actually moved since dispatch.
      const token = tokenFor(getDraftHtml());
      if (token !== lastToken) edit(getDraftHtml());
    }
    if (!isOnline && ["dirty", "error", "offline"].includes(session.autosave?.status)) {
      // Known-offline dispatch only manufactures a lost-ack unknown
      // (and dispatch would strand the buffer in "saving"). Hold the
      // pending buffer; the online event dispatches exactly once.
      showNote(
        actionNoteEl,
        "Offline — changes not saved yet. They'll save when you're back online.",
      );
      render();
      return { action: "hold", reason: "offline_pending" };
    }
    const plan = planBoundSave(session, now());
    session = plan.session ?? session;
    if (plan.action !== "send" || !plan.request) {
      render();
      return plan;
    }
    saveUnknown = false;
    render(); // Saving…
    let res = null,
      ack = null,
      transportFailed = false;
    try {
      res = await fetchFn(`${ep.projects}/${encodeURIComponent(plan.request.projectId)}/draft`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: { ...plan.headers, "content-type": "application/json" },
        body: JSON.stringify(plan.request),
      });
      ack = await res.json().catch(() => null);
    } catch {
      transportFailed = true;
    }
    // Account switched (other tab) while held: discard the ack,
    // never mark the old buffer saved under the new account.
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      saveUnknown = false;
      render();
      return { action: "discard", reason: "identity_changed", hideDraft: true };
    }
    if (
      !transportFailed &&
      (res.status === 401 || (res.status === 409 && ack?.error === "session_changed"))
    ) {
      const r = await refreshIdentity();
      if (r.accepted || r.signedOut) {
        saveUnknown = false;
        render();
        return {
          action: "discard",
          reason: r.signedOut ? "signed_out" : "session_changed",
          hideDraft: true,
        };
      }
      // Identity read unusable: fall through, bound settle ends identity.
    }
    // Normalize a plain {revision} ack into the autosave result the
    // bound layer settles; anything else stays malformed/unknown.
    let result = ack;
    if (
      !transportFailed &&
      ack &&
      typeof ack === "object" &&
      !ack.kind &&
      Number.isInteger(ack.revision)
    ) {
      result = {
        kind: res.status === 409 ? "conflict" : "saved",
        seq: plan.binding.saveSeq,
        epoch: plan.binding.epoch,
        revision: ack.revision,
        projectId: plan.request.projectId,
      };
    }
    let settled = transportFailed
      ? settleBoundSave(
          session,
          plan.binding,
          { status: 503 },
          { kind: "error", seq: plan.binding.saveSeq, epoch: plan.binding.epoch },
          now(),
        )
      : settleBoundSave(
          session,
          plan.binding,
          { status: res.status, error: ack?.error },
          result,
          now(),
        );
    session = settled.session ?? session;
    if (transportFailed || session.autosave?.status === "saving") {
      // Ack lost or unusable: unknown, never "Saved". Unstick a
      // still-saving buffer to error+pending for a CAS retry.
      if (session.autosave?.status === "saving") {
        const un = settleBoundSave(
          session,
          plan.binding,
          { status: 503 },
          { kind: "error", seq: plan.binding.saveSeq, epoch: plan.binding.epoch },
          now(),
        );
        session = un.session ?? session;
        settled = un;
      }
      saveUnknown = true;
      unresolvedReceipt = {
        projectId: plan.request.projectId,
        seq: plan.binding.saveSeq,
        epoch: plan.binding.epoch,
        baseRevision: plan.request.baseRevision,
        binding: plan.binding,
      };
    }
    if (settled.hideDraft) hideAccountUi();
    ackQuarantineIfNeeded();
    if (session.autosave?.status === "clean" && !saveUnknown) {
      retryAttempt = 0;
      // Announce the confirmed save to other tabs (model-gated:
      // clean buffer at a known revision only).
      const msg = announceSaved(session, ownTabId);
      if (msg) {
        try {
          chan?.postMessage?.(msg);
        } catch {
          /* hint only */
        }
        try {
          store?.setItem(
            "liveward:remote-save",
            JSON.stringify({ projectId: msg.projectId, revision: msg.revision, tabId: ownTabId }),
          );
        } catch {
          /* denied: note already shown */
        }
      }
    } else if (!saveUnknown) {
      // Unknown outcome (lost ack / transport failure): never
      // auto-resend. Keep the receipt; user runs read-only Check.
      scheduleRetry();
    }
    render();
    return settled;
  }

  // Bounded auto-retry (connectivity model: offline/error only,
  // max MAX_AUTO_RETRIES, capped backoff, token fenced to
  // project+epoch; conflict/quarantine/401 never auto-retry).
  function scheduleRetry() {
    if (saveUnknown || retryTimer !== null) return;
    const plan = planRetry(session.autosave, { attempt: retryAttempt });
    if (plan.action === "manual_retry") {
      showNote(actionNoteEl, "Couldn't save automatically — use Save to retry.");
      return;
    }
    if (plan.action !== "schedule_retry") return;
    retryAttempt += 1;
    retryTimer =
      setT?.(() => {
        retryTimer = null;
        if (retryDue(session.autosave, plan.token, isOnline).action === "dispatch")
          save().catch(() => {});
      }, plan.delayMs) ?? null;
  }

  // Conflict choice buttons -> conflict-resolution model. keep_mine
  // rebases to dirty and this explicit click dispatches the CAS save;
  // take-server discards local explicitly; decide-later keeps the
  // conflict (editing stays blocked) and hides the prompt for now.
  async function resolveConflictChoice(choice) {
    if (canonicalAdapter.enabled) {
      if (!canonicalConflict || !canonicalHead || canonicalBusy || saveUnknown)
        return { action: "blocked", reason: "check_or_wait" };
      if (choice !== "take_server_discard_local")
        return { action: "held", reason: "local_edits_kept" };
      const oldHead = canonicalHead;
      const oldDraft = verifiedWorkspacePorts?.currentBuffer()?.read(oldHead.projectId)?.draft;
      const opened = await openCanonical({ projectId: oldHead.projectId }, { discard: true });
      if (["opened", "reloaded", "already_open"].includes(opened.action)) {
        if (oldDraft) verifiedWorkspacePorts?.currentBuffer()?.discard(oldDraft);
        showNote(
          actionNoteEl,
          "Reopened the newer saved version. Your previous local edits were discarded.",
        );
        recoverBtn.hidden = true;
      }
      render();
      return opened;
    }
    const prompt = currentPrompt ?? conflictPrompt(session, now());
    if (!prompt) {
      render();
      return { action: "none", reason: "no_prompt" };
    }
    const r = resolveFromPrompt(session, prompt, choice, prompt.shownRevision, now());
    if (choice === "decide_later" && r.reason === "deferred") {
      conflictDismissedFor = prompt.shownRevision;
      render();
      return r;
    }
    if (r.session) session = r.session;
    if (r.hideDraft) hideAccountUi();
    conflictDismissedFor = null;
    showNote(remoteNoteEl, "");
    remoteRevision = null;
    render();
    if (r.action === "schedule") {
      save().catch(() => {});
    }
    if (r.action === "reload") {
      showNote(actionNoteEl, "Using the newer version. Your changes here were discarded.");
      refreshProjects().catch(() => {});
      history().catch(() => {});
    }
    return r;
  }

  // Rename/delete via dashboard-nav guards; server write only on an
  // explicit plan action, repaint only after a confirmed ack.
  const guardCopy = (reason) =>
    ({
      empty_name: "Enter a name for this website.",
      name_too_long: "That name is too long (80 characters max).",
      bad_characters: "That name has characters that can't be used.",
      unchanged: "That is already the name.",
      remote_newer: "This website changed somewhere else. Reload it first.",
      remote_markers_overflow:
        "This website may have changed somewhere else. Reload the list first.",
      save_in_flight: "A save is still in flight. Wait for it to finish first.",
      not_signed_in: "Signed out — sign in to continue.",
    })[reason] ?? "That change couldn't be made.";
  async function boundMutation(url, opts, binding) {
    let res = null,
      payload = null;
    try {
      res = await fetchFn(url, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        ...opts,
        headers: { ...(opts.headers ?? {}), ...binding.headers },
      });
      payload = await res.json().catch(() => null);
    } catch {
      return { ok: false, reason: "transport_failed" };
    }
    if (!identityMatches(binding.binding)) return { ok: false, reason: "identity_changed" };
    if (res.status === 401 || (res.status === 409 && payload?.error === "session_changed")) {
      const r = await refreshIdentity();
      return { ok: false, reason: r.signedOut ? "signed_out" : "session_changed" };
    }
    if (!res.ok)
      return { ok: false, status: res.status, reason: payload?.error ?? `http_${res.status}` };
    return { ok: true, payload };
  }
  // Two-tab hint for dashboard mutations (no content, no authority):
  // other tabs repaint the list from the server.
  const announceProjectsChanged = (action, projectId) => {
    const msg = {
      type: "projects_changed",
      action,
      projectId,
      accountRef: session.identity?.accountRef,
      tabId: ownTabId,
    };
    try {
      chan?.postMessage?.(msg);
    } catch {
      /* hint only */
    }
    try {
      store?.setItem(
        "liveward:projects-changed",
        JSON.stringify({ action, projectId, tabId: ownTabId }),
      );
    } catch {
      /* denied: note already shown */
    }
  };
  // A mutation that loses to sign-out must not overwrite the signed-out
  // state with a generic failure (and never claims success).
  const mutationFailureNote = (r, fallback) =>
    r.reason === "signed_out" || r.reason === "identity_changed" || r.reason === "session_changed"
      ? ""
      : fallback;
  async function renameProject(project, nextName) {
    if (canonicalAdapter.enabled) {
      // No canonical client method: fail closed, send nothing.
      const r = await canonicalAdapter.renameProject();
      showNote(actionNoteEl, "That action isn't available yet.");
      render();
      return r;
    }
    const plan = renamePlan(
      session,
      { projectId: project?.projectId, currentName: project?.title ?? "", nextName },
      now(),
    );
    if (plan.action !== "rename") {
      showNote(actionNoteEl, guardCopy(plan.reason));
      render();
      return plan;
    }
    const binding = planBoundRead(session, "read", now());
    if (!binding.allowed) {
      showNote(actionNoteEl, guardCopy("not_signed_in"));
      return { action: "blocked", reason: binding.reason };
    }
    const r = await boundMutation(
      `${ep.projects}/${encodeURIComponent(plan.projectId)}/rename`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: plan.name }),
      },
      binding,
    );
    if (!r.ok) {
      if (r.status === 404) {
        showNote(
          actionNoteEl,
          "That website is no longer there — it may have been deleted in another tab.",
        );
        await refreshProjects();
      } else if (r.status === 409) {
        showNote(actionNoteEl, "This website changed somewhere else. Reload the list first.");
        await refreshProjects(plan.projectId);
      } else showNote(actionNoteEl, mutationFailureNote(r, "Couldn't rename — try again."));
      render();
      return { action: "blocked", reason: r.reason };
    }
    showNote(actionNoteEl, `Renamed to "${plan.name}".`);
    announceProjectsChanged("renamed", plan.projectId);
    await refreshProjects(plan.projectId);
    return { action: "renamed", reason: "ok", projectId: plan.projectId, name: plan.name };
  }
  async function deleteProject(project, choice) {
    if (canonicalAdapter.enabled) {
      // No canonical client method: fail closed, send nothing.
      const r = await canonicalAdapter.deleteProject();
      showNote(actionNoteEl, "That action isn't available yet.");
      render();
      return r;
    }
    const plan = deleteProjectPlan(session, project?.projectId, now(), choice);
    if (plan.action !== "delete") {
      if (plan.action === "blocked") showNote(actionNoteEl, guardCopy(plan.reason));
      render();
      return plan;
    }
    const binding = planBoundRead(session, "read", now());
    if (!binding.allowed) return { action: "blocked", reason: binding.reason };
    const r = await boundMutation(
      `${ep.projects}/${encodeURIComponent(plan.projectId)}`,
      { method: "DELETE" },
      binding,
    );
    if (!r.ok) {
      if (r.status === 404) {
        showNote(actionNoteEl, "That website was already deleted — the list is up to date.");
        await refreshProjects();
      } else if (r.status === 409) {
        showNote(actionNoteEl, "This website changed somewhere else. Reload the list first.");
        await refreshProjects(plan.projectId);
      } else showNote(actionNoteEl, mutationFailureNote(r, "Couldn't delete — try again."));
      render();
      return { action: "blocked", reason: r.reason };
    }
    session = plan.session; // local post-delete state, only after ack
    if (!session.autosave) {
      historyEl.innerHTML = "";
      historyModel = null;
      pendingRestore = null;
    }
    showNote(actionNoteEl, "Website deleted.");
    announceProjectsChanged("deleted", plan.projectId);
    await refreshProjects();
    return { action: "deleted", reason: "ok", projectId: plan.projectId };
  }

  // Restore via revisions model: explicit confirm step, CAS request,
  // ack must mint head+1 with source echo (settleRestore).
  async function restoreRevision(sourceRevision, { confirmed = false } = {}) {
    if (canonicalAdapter.enabled) {
      // No canonical client method: fail closed, send nothing.
      const r = await canonicalAdapter.restoreRevision();
      showNote(actionNoteEl, "That action isn't available yet.");
      render();
      return r;
    }
    if (!historyModel) return { action: "blocked", reason: "no_history" };
    const plan = planRestore(
      session,
      historyModel,
      { sourceRevision, liveHead: session.autosave?.baseRevision ?? historyModel.headRevision },
      now(),
    );
    if (plan.action !== "send") {
      showNote(
        actionNoteEl,
        plan.reason === "unsaved_changes"
          ? "Save your changes before restoring an earlier revision."
          : plan.reason === "already_current"
            ? "That is already the current revision."
            : plan.reason === "stale_list_refetch" || plan.reason === "remote_newer"
              ? "This website changed since history loaded — reload history first."
              : "That revision can't be restored right now — reload history first.",
      );
      render();
      return plan;
    }
    if (!confirmed) {
      pendingRestore = { sourceRevision, plan };
      showNote(actionNoteEl, plan.confirmCopy);
      render();
      restoreCancelBtn.focus?.(); // safe choice first, never destructive
      return { action: "prompt", reason: "confirm_restore", copy: plan.confirmCopy };
    }
    pendingRestore = null;
    const binding = planBoundRead(session, "read", now());
    if (!binding.allowed) {
      render();
      return { action: "blocked", reason: binding.reason };
    }
    const r = await boundMutation(
      `${ep.projects}/${encodeURIComponent(plan.request.projectId)}/restore`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(plan.request),
      },
      binding,
    );
    if (!r.ok) {
      const settled = settleRestore(
        plan,
        r.reason === "signed_out"
          ? { kind: "unauthorized" }
          : r.status === 409
            ? { kind: "conflict" }
            : { kind: "error" },
      );
      if (
        r.reason === "signed_out" ||
        r.reason === "identity_changed" ||
        r.reason === "session_changed"
      ) {
        showNote(actionNoteEl, "");
        render();
        return { action: settled.action, reason: r.reason };
      }
      // Conflict/unknown outcome: refetch history before any retry,
      // never assume the restore did or didn't land.
      showNote(
        actionNoteEl,
        r.reason === "transport_failed"
          ? "Restore outcome unknown — check history before retrying."
          : "Restore didn't finish — this website changed somewhere else. History is reloaded; check before retrying.",
      );
      await history();
      render();
      return { action: settled.action, reason: r.reason };
    }
    const settled = settleRestore(plan, {
      kind: "restored",
      revision: r.payload?.revision,
      sourceRevision: r.payload?.sourceRevision,
    });
    if (settled.action !== "reload") {
      showNote(actionNoteEl, "Restore outcome unknown — check history.");
      await history();
      render();
      return settled;
    }
    open({ projectId: plan.request.projectId, revision: settled.newHeadRevision });
    showNote(
      actionNoteEl,
      `Restored revision ${sourceRevision} as new revision ${settled.newHeadRevision}.`,
    );
    await refreshProjects();
    await history();
    render();
    return { action: "restored", reason: "ok", newHeadRevision: settled.newHeadRevision };
  }

  // Remote save / sign-out from another tab (tab-coordination model):
  // dirty -> conflict prompt, clean -> reload hint + list repaint,
  // foreign account -> ignored, signed_out -> hide everything.
  async function handleRemoteMessage(msg) {
    if (msg?.type === "projects_changed") {
      if (!msg.tabId || msg.tabId === ownTabId) return { action: "none", reason: "own_tab" };
      if (session.identity?.status !== "active" || msg.accountRef !== session.identity.accountRef)
        return { action: "none", reason: "foreign_account" };
      const openId = session.autosave?.projectId;
      if (msg.action === "deleted" && openId && msg.projectId === openId) {
        if (session.autosave.status === "clean") {
          // Deleted elsewhere: close the editor rather than paint Saved.
          session = Object.freeze({ ...session, autosave: null });
          historyModel = null;
          pendingRestore = null;
          historyEl.innerHTML = "";
          showNote(remoteNoteEl, "This website was deleted in another tab.");
        } else {
          showNote(
            remoteNoteEl,
            "This website was deleted in another tab. Your unsaved changes here can't be saved to it.",
          );
        }
      } else {
        showNote(
          remoteNoteEl,
          msg.action === "deleted"
            ? "One of your websites was deleted in another tab."
            : "One of your websites was renamed in another tab.",
        );
      }
      await refreshProjects();
      render();
      return { action: "repaint", reason: msg.action };
    }
    const r = onRemoteMessage(session, msg, ownTabId);
    if (r.session) session = r.session;
    if (r.action === "quarantine") {
      signedOutNotice = true;
      saveUnknown = false;
      remoteRevision = null;
      pendingRestore = null;
      historyModel = null;
      hideAccountUi();
      showNote(actionNoteEl, "");
      showNote(remoteNoteEl, "");
      render();
      return r;
    }
    if (r.action === "prompt_resolve") {
      conflictDismissedFor = null;
      showNote(remoteNoteEl, "This website was updated in another tab while you were editing.");
      render();
      return r;
    }
    if (r.action === "reload") {
      remoteRevision = r.revision;
      showNote(
        remoteNoteEl,
        "This website was updated in another tab. Reload to see the newer version.",
      );
      render();
      await refreshProjects();
      render();
      return r;
    }
    if (r.reason === "remote_saved_other") {
      showNote(remoteNoteEl, "One of your websites was updated in another tab.");
      await refreshProjects();
      render();
    }
    return r;
  }

  // Dot Dec 21 mounted acceptance: a History response held across a
  // Save must not move the editor off the newer saved revision; held
  // across an account switch it must not paint at all.
  async function mountHistoryRestore(payload, head, binding, selection) {
    if (!historyRestoreEnabled || typeof canonicalAdapter.captureRestorePorts !== "function")
      return false;
    const ports = await canonicalAdapter.captureRestorePorts(head.projectId);
    if (
      !ports ||
      selection !== canonicalSelection ||
      canonicalHead !== head ||
      !identityMatches(binding) ||
      !ports.contextIsCurrent()
    )
      return false;
    disposeHistoryRestore();
    const owner = fencedCanonicalOwner();
    if (!owner) return false;
    const leaseKey = String(owner.epoch) + ":" + selection;
    const getHead = () => {
      if (
        fencedCanonicalOwner() !== owner ||
        !ports.contextIsCurrent() ||
        selection !== canonicalSelection ||
        !canonicalHead
      )
        return null;
      return {
        ...canonicalHead,
        leaseKey,
        clean:
          !canonicalBusy &&
          !canonicalConflict &&
          !saveUnknown &&
          !editorBuffer.view().dirty &&
          canonicalEditVersion === canonicalSavedVersion &&
          getDraftHtml() === editorBuffer.view().html,
      };
    };
    const host = doc.createElement("div");
    restorePanelHost = host;
    historyEl.parentNode.insertBefore(host, historyEl.nextSibling);
    let preview;
    const clearPreview = () => {
      preview?.remove();
      preview = null;
    };
    restoreFlow = createProjectRestoreFlow({ ...ports, getHead });
    restoreHistoryView = createProjectRestoreHistory({
      document: doc,
      list: historyEl,
      panelHost: host,
      flow: restoreFlow,
      getHead,
      formatSavedAt,
      renderPreview: async (revision, { isCurrent }) => {
        if (!isCurrent() || !getHead()?.clean || revision.documentContractVersion !== 1)
          return false;
        clearPreview();
        const frame = doc.createElement("iframe");
        frame.setAttribute("title", "Preview saved website");
        frame.setAttribute("sandbox", "");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.className = "workspace-restore-preview";
        frame.srcdoc = previewDocument(revision.html);
        preview = frame;
        host.appendChild(frame);
        return true;
      },
      clearPreview,
      onStateChange: () => render(),
      onRestored: async (result) => {
        if (!getHead()?.clean) throw Error("Reopen to check saved version");
        const advanced = advanceCanonicalHeadFromSectionReceipt({
          projectId: result.projectId,
          accountRef: owner.accountRef,
          baseRevisionId: head.revisionId,
          baseDraftVersion: head.draftVersion,
          revisionId: result.revisionId,
          draftVersion: result.draftVersion,
          html: result.revision.html,
        });
        if (advanced.action !== "accept") {
          canonicalConflict = true;
          externalSaveLabel = "Version saved. Reopen the website to view it.";
          render();
          throw Error("Reopen required");
        }
        clearPreview();
        await history();
      },
    });
    if (!restoreHistoryView.render(payload)) {
      disposeHistoryRestore();
      return false;
    }
    return true;
  }

  async function history() {
    if (canonicalAdapter.enabled) {
      const head = canonicalHead;
      const binding = session.identity;
      const selection = canonicalSelection;
      if (!head || canonicalBusy || restorePending())
        return { stale: true, reason: "no_project_or_busy" };
      // Adapter-level in-flight work (rolling bind read, Check, Save)
      // is not reflected in canonicalBusy, so History can be enabled
      // while the adapter refuses save_in_flight and the click is
      // silently lost (hosted 390 History timeout, Dot HOLD #347).
      // Bounded fenced retry, mirroring the palette reopen wait;
      // any head/selection/identity move cancels it.
      let result = await canonicalAdapter.history(head.projectId);
      for (let attempt = 0; result?.reason === "save_in_flight" && attempt < 30; attempt++) {
        await new Promise((resolve) => setT(resolve, 100));
        if (
          selection !== canonicalSelection ||
          canonicalHead !== head ||
          !identityMatches(binding) ||
          canonicalBusy ||
          restorePending()
        )
          return { stale: true, reason: "stale_selection" };
        result = await canonicalAdapter.history(head.projectId);
      }
      if (
        selection !== canonicalSelection ||
        canonicalHead !== head ||
        !identityMatches(binding) ||
        result.stale
      )
        return { stale: true, reason: result.reason ?? "stale_selection" };
      const adapted = adaptHistory(result.payload, head.projectId);
      if (!adapted) return { stale: true, reason: "malformed_payload" };
      if (result.payload.draftVersion > head.draftVersion) {
        canonicalConflict = true;
        externalSaveLabel = "A newer version exists — reopen before saving";
      }
      if (await mountHistoryRestore(result.payload, head, binding, selection)) {
        render();
        return { stale: false, revisions: adapted.rows };
      }
      if (selection !== canonicalSelection || canonicalHead !== head || !identityMatches(binding))
        return { stale: true, reason: "stale_selection" };
      historyEl.innerHTML = "";
      for (const row of adapted.rows) {
        const li = doc.createElement("li");
        const savedAt = formatSavedAt(row.createdAt);
        li.textContent =
          "Saved version" + (row.current ? " (current)" : "") + (savedAt ? ` — ${savedAt}` : "");
        historyEl.appendChild(li);
      }
      if (!adapted.rows.length) {
        const li = doc.createElement("li");
        li.textContent = "No earlier revisions";
        historyEl.appendChild(li);
      }
      render();
      return { stale: false, revisions: adapted.rows };
    }
    if (!session.autosave?.projectId) {
      render();
      return { stale: true, reason: "no_project" };
    }
    const before = session.autosave.baseRevision ?? null;
    const projectId = session.autosave.projectId;
    const plan = planBoundRead(session, "read", now());
    if (!plan.allowed) return plan;
    const token = capturePresentation(session, now());
    let res, payload;
    try {
      res = await fetchFn(`${ep.projects}/${encodeURIComponent(projectId)}/history`, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: plan.headers,
      });
      payload = await res.json().catch(() => null);
    } catch {
      return { stale: true, reason: "transport_failed" };
    }
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      render();
      return { stale: true, reason: "identity_changed" };
    }
    if (res.status === 401 || (res.status === 409 && payload?.error === "session_changed")) {
      const r = await refreshIdentity();
      if (r.accepted || r.signedOut) {
        render();
        return { stale: true, reason: r.signedOut ? "signed_out" : "session_changed" };
      }
      const settled = settleBoundRead(
        session,
        plan.binding,
        "read",
        { status: res.status, error: payload?.error },
        payload,
        now(),
        projectId,
      );
      session = settled.session ?? session;
      hideAccountUi();
      ackQuarantineIfNeeded();
      render();
      return { stale: true, reason: settled.reason };
    }
    if ((session.autosave?.baseRevision ?? null) !== before)
      return { stale: true, reason: "history_held_across_save" };
    if (!token || settlePresentation(session, token, now())?.action !== "present")
      return { stale: true, reason: "presentation_fenced" };
    if (
      payload &&
      !Array.isArray(payload) &&
      payload.accountRef !== undefined &&
      payload.accountRef !== plan.binding.accountRef
    )
      return { stale: true, reason: "malformed_payload" };
    const adapted = adaptHistory(payload, projectId);
    if (!adapted) return { stale: true, reason: "malformed_payload" };
    const revisions = adapted.rows.map((r) => ({
      revision: r.legacyRevision,
      revisionId: r.revisionId,
      createdAt: r.createdAt,
      current: r.current,
      draftVersion: r.draftVersion,
    }));
    historyEl.innerHTML = "";
    if (!revisions.length) {
      const li = doc.createElement("li");
      li.textContent = "No earlier revisions";
      historyEl.appendChild(li);
    }
    const legacy = revisions.filter((r) => r.revision !== null);
    const headRevision = legacy.length ? Math.max(...legacy.map((r) => r.revision)) : (before ?? 0);
    historyModel = listModel({ projectId, headRevision, revisions: legacy });
    for (const rev of revisions) {
      const li = doc.createElement("li");
      li.textContent = rev.revisionId
        ? `Saved version${rev.draftVersion !== null ? " " + rev.draftVersion : ""}` +
          (rev.current ? " (current)" : "") +
          (formatSavedAt(rev.createdAt) ? ` — ${formatSavedAt(rev.createdAt)}` : "")
        : `Revision ${rev.revision}` + (rev.revision === before ? " (current)" : "");
      if (rev.revision !== null && rev.revision !== headRevision) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.textContent = `Restore revision ${rev.revision}`;
        if (btn.dataset) btn.dataset.revision = rev.revision;
        btn.addEventListener("click", () => restoreRevision(rev.revision));
        li.appendChild(btn);
      }
      historyEl.appendChild(li);
    }
    render();
    return { stale: false, revisions };
  }

  async function checkSaveStatus() {
    if (canonicalAdapter.enabled) {
      const head = canonicalHead;
      const binding = session.identity;
      const selection = canonicalSelection;
      if (!head || canonicalBusy || restorePending() || !identityMatches(binding))
        return { action: "blocked", reason: "no_project_or_busy", unknown: saveUnknown };
      canonicalBusy = true;
      syncHistoryButton();
      let result;
      try {
        result = await canonicalAdapter.check(head.projectId);
      } finally {
        if (selection === canonicalSelection) {
          canonicalBusy = false;
          syncHistoryButton();
        }
      }
      if (selection !== canonicalSelection || canonicalHead !== head || !identityMatches(binding))
        return { action: "discard", reason: "stale_selection", unknown: saveUnknown };
      saveUnknown = result.unknown === true;
      if (result.kind === "saved" && canonicalAttempt) {
        canonicalHead = {
          projectId: head.projectId,
          revisionId: result.revisionId,
          draftVersion: result.draftVersion,
        };
        canonicalSavedVersion = canonicalAttempt.version;
        canonicalStructuredHead =
          head.draftVersion === 0 && !!generatedSectionsFor(canonicalAttempt.html);
        confirmedRollingBaseHtml = canonicalAttempt.html;
        rollingController?.clear({ silent: true });
        void rollingController?.bind(canonicalHead, { structured: canonicalStructuredHead });
        editorBuffer.edit({ html: getDraftHtml() });
        externalSaveLabel = editorBuffer.resolveUnknown({ outcome: "saved" }).saveState;
        canonicalAttempt = null;
        // Lost-acknowledgement first Save confirmed by read-only
        // Check: emit the same verified settlement as the direct
        // Save path, exactly once (canonicalAttempt is now clear, so
        // a repeat Check cannot re-emit), so generation protection
        // clears and the palette mounts without a reopen. Unknown
        // and not_saved outcomes never reach here.
        emitCanonicalSaved(canonicalHead, {
          firstSave: head.revisionId === null && head.draftVersion === 0,
          accountRef: canonicalOwner?.accountRef ?? binding.accountRef ?? null,
        });
      } else if (result.kind === "newer_revision" || result.kind === "conflict") {
        canonicalAttempt = null;
        canonicalConflict = true;
        editorBuffer.resolveUnknown({ outcome: "not_saved" });
        externalSaveLabel = "A newer version exists — reopen before saving";
      } else if (saveUnknown) externalSaveLabel = "Check save status";
      else if (result.kind === "not_saved") {
        canonicalAttempt = null;
        editorBuffer.resolveUnknown({ outcome: "not_saved" });
        externalSaveLabel = "Unsaved changes";
      }
      render();
      return result;
    }
    if (typeof externalCheckSave === "function") {
      const identityKey = (i) =>
        i ? `${i.epoch ?? ""}:${i.accountRef ?? ""}:${i.status ?? ""}` : "";
      const identityAtStart = identityKey(session.identity);
      const r = await externalCheckSave(session.autosave?.projectId ?? null);
      if (identityKey(session.identity) !== identityAtStart) {
        render();
        return { action: "discard", reason: "identity_changed", unknown: saveUnknown };
      }
      saveUnknown = r?.saveUnknown === true;
      externalSaveLabel = r?.label ?? externalSaveLabel;
      render();
      return r;
    }
    // Dot 9d5dfec7: Check resolves the ORIGINAL operation receipt,
    // read-only. History never clears uncertainty. No receipt seam
    // injected (ChatGPT canonical client pending) = stays unknown.
    if (!saveUnknown || !unresolvedReceipt) {
      render();
      return { unknown: saveUnknown, reason: "no_unknown" };
    }
    const receipt = unresolvedReceipt;
    let outcome = null;
    try {
      if (typeof receiptCheck === "function")
        outcome = await receiptCheck({ ...receipt, binding: undefined });
      else if (endpoints.receipt) {
        const plan = planBoundRead(session, "read", now());
        if (!plan.allowed) {
          render();
          return { unknown: true, reason: plan.reason };
        }
        const res = await fetchFn(
          `${endpoints.receipt}/${encodeURIComponent(receipt.projectId)}?seq=${receipt.seq}&epoch=${receipt.epoch}`,
          {
            credentials: "same-origin",
            cache: "no-store",
            redirect: "manual",
            headers: plan.headers,
          },
        );
        outcome = res?.ok ? await res.json().catch(() => null) : null;
      }
    } catch {
      outcome = null;
    }
    if (!identityMatches(receipt.binding)) {
      render();
      return { unknown: saveUnknown, reason: "identity_changed" };
    }
    const kind = outcome?.kind ?? outcome?.outcome;
    if (
      kind === "saved" &&
      Number.isInteger(outcome.revision) &&
      outcome.revision > receipt.baseRevision
    ) {
      const settled = settleBoundSave(
        session,
        receipt.binding,
        { status: 200 },
        {
          kind: "saved",
          seq: receipt.seq,
          epoch: receipt.epoch,
          revision: outcome.revision,
          projectId: receipt.projectId,
        },
        now(),
      );
      session = settled.session ?? session;
      if (session.autosave?.baseRevision !== outcome.revision) {
        // Buffer was unstuck to error on lost ack, so bound settle
        // cannot clean it; receipt rebase (model) onto confirmed
        // revision. Newer edits stay dirty, never fake Saved.
        const rebased = receiptRebase(
          session,
          {
            projectId: receipt.projectId,
            seq: receipt.seq,
            epoch: receipt.epoch,
            revision: outcome.revision,
            hasNewerEdits: editedSinceUnknown,
            accountRef: receipt.binding?.accountRef,
          },
          now(),
        );
        if (rebased.action === "rebased") session = rebased.session;
        else {
          // Settlement failed validation/rebase: keep the exact
          // still-pending receipt, never clear uncertainty (Dot).
          showNote(actionNoteEl, "We still can't confirm that save. Check again before saving.");
          render();
          return { unknown: true, outcome: "still_unknown", reason: rebased.reason };
        }
      }
      editedSinceUnknown = false;
      saveUnknown = false;
      unresolvedReceipt = null;
      showNote(actionNoteEl, "Your save was confirmed.");
    } else if (kind === "not_saved" || kind === "newer_revision") {
      saveUnknown = false;
      unresolvedReceipt = null;
      showNote(
        actionNoteEl,
        kind === "not_saved"
          ? "That save didn't reach your account. Use Save to try again."
          : "A newer version exists. Review it before saving again.",
      );
      if (kind === "newer_revision") await history();
    } else {
      showNote(actionNoteEl, "We still can't confirm that save. Check again before saving.");
    }
    render();
    return { unknown: saveUnknown, outcome: kind ?? "still_unknown" };
  }

  saveBtn.addEventListener("click", () => save());
  historyBtn.addEventListener("click", () => history());
  checkBtn.addEventListener("click", () => checkSaveStatus());
  listRetryBtn.addEventListener("click", () => {
    refreshProjects()
      .then(() => render())
      .catch(() => {});
  });
  // #227 two-tab: reopen the newer saved version. Dirty edits are
  // never discarded implicitly — they route to the existing explicit
  // conflict choice (keep editing, or use newer and discard).
  listReopenBtn.addEventListener("click", async () => {
    if (!canonicalHead || canonicalBusy || saveUnknown) return;
    const dirty =
      canonicalEditVersion !== canonicalSavedVersion || getDraftHtml() !== editorBuffer.view().html;
    if (dirty) {
      canonicalConflict = true;
      externalSaveLabel = "A newer version exists — reopen before saving";
      render();
      return;
    }
    const opened = await openCanonical({ projectId: canonicalHead.projectId });
    if (["opened", "reloaded", "already_open"].includes(opened.action)) {
      listRevisionMismatch = false;
      listFailedAccountRef = null;
      await refreshProjects();
    }
    render();
  });
  recoverBtn.addEventListener("click", () => recoverCanonicalLocalDraft());
  capacityExportBtn.addEventListener("click", () => {
    const binding = session.identity;
    if (
      !canonicalCapacity ||
      !canonicalHead ||
      checking ||
      canonicalBusy ||
      saveUnknown ||
      !editorBuffer.view().dirty ||
      !identityMatches(binding) ||
      (binding.expiresAt ?? 0) <= now() ||
      typeof downloadCurrentDraft !== "function"
    )
      return;
    const owner = verifiedWorkspacePorts?.getIdentity();
    if (
      verifiedWorkspacePorts &&
      (!owner ||
        !canonicalOwner ||
        owner.accountRef !== canonicalOwner.accountRef ||
        owner.epoch !== canonicalOwner.epoch)
    )
      return;
    downloadCurrentDraft();
  });
  createBtn.addEventListener("click", () => {
    createWebsite({ title: createTitle.value, brief: createBrief.value }).catch(() => {});
  });
  conflictKeepBtn.addEventListener("click", () => resolveConflictChoice("keep_mine"));
  conflictTakeBtn.addEventListener("click", () =>
    resolveConflictChoice("take_server_discard_local"),
  );
  conflictLaterBtn.addEventListener("click", () => resolveConflictChoice("decide_later"));
  restoreConfirmBtn.addEventListener("click", () => {
    if (pendingRestore) restoreRevision(pendingRestore.sourceRevision, { confirmed: true });
  });
  restoreCancelBtn.addEventListener("click", () => {
    pendingRestore = null;
    showNote(actionNoteEl, "");
    render();
  });
  remoteReloadBtn.addEventListener("click", async () => {
    if (remoteRevision === null || !session.autosave) return;
    const projectId = session.autosave.projectId;
    await refreshProjects();
    open({ projectId, revision: remoteRevision });
    remoteRevision = null;
    showNote(remoteNoteEl, "");
    await history();
    render();
  });

  // Native Back/Forward + BFCache: hide account-bound UI first,
  // then re-verify identity before repainting anything.
  const onNavShow = () => {
    checking = true;
    hideAccountUi();
    render();
    refreshIdentity()
      .then(() => refreshProjects())
      .catch(() => {})
      .finally(() => {
        checking = false;
        render();
      });
  };
  const ev = events ?? (typeof globalThis.window !== "undefined" ? globalThis.window : null);
  // #227 return path: app.js showStage announces stage changes.
  // Entering My websites refreshes the list (first entry was the
  // only refresh before); editor re-entry restores editor controls.
  doc?.addEventListener?.("liveward:stage", (e) => {
    mountStage = typeof e?.detail === "string" ? e.detail : null;
    if (mountStage !== "projects") disposeDashboardHistory();
    if (mountStage !== "editor") rollingController?.cancelTimer();
    render();
    if (mountStage === "projects")
      refreshProjects()
        .then(() => render())
        .catch(() => {});
  });
  // The joined verified controller owns both navigation events, including
  // synchronous fencing and exactly one resumed identity/list/quota chain.
  // Running another chain here can sample a paused controller before resume
  // or issue a redundant list under the same verification.
  if (!verifiedWorkspacePorts || joinedLifecycleOwnsNavigation !== true) {
    ev?.addEventListener?.("pageshow", onNavShow);
    ev?.addEventListener?.("popstate", onNavShow);
  }
  // Connectivity: offline holds (never claims saved, never
  // dispatches); online dispatches pending work once via the
  // connectivity model, with bounded auto-retry after failures.
  ev?.addEventListener?.("offline", () => {
    isOnline = false;
    rollingController?.cancelTimer();
    const r = onConnectivity(session.autosave, false, session.identity?.epoch ?? 0);
    if (r.action === "hold") showNote(actionNoteEl, r.copy);
    render();
  });
  ev?.addEventListener?.("online", () => {
    isOnline = true;
    if (canonicalCapacity) {
      render();
      return;
    }
    if (saveUnknown) {
      // Reconnect after an uncertain submission: refresh identity/
      // availability only. Never issue another Save; the original
      // receipt stays for the user's explicit read-only Check.
      showNote(actionNoteEl, "Back online — check save status before saving again.");
      refreshIdentity()
        .then(() => render())
        .catch(() => render());
      render();
      return;
    }
    showNote(actionNoteEl, "");
    const r = onConnectivity(session.autosave, true, session.identity?.epoch ?? 0);
    if (r.action === "dispatch") save().catch(() => {});
    else render();
  });
  // Account switch in another tab: hint -> re-verify here. Held
  // responses are fenced by identityMatches at settle time.
  ev?.addEventListener?.("storage", (e) => {
    if (!e || e.key === IDENTITY_STORAGE_KEY || e.key === null) {
      // Ignore stale/duplicate epoch hints (announce loop guard);
      // a cleared key (null) still re-verifies.
      const hintEpoch = Number(e?.newValue);
      if (e?.key === IDENTITY_STORAGE_KEY && Number.isInteger(hintEpoch) && !hintIsNewer(hintEpoch))
        return;
      refreshFromHint();
    } else if (e.key === "liveward:projects-changed") {
      showNote(remoteNoteEl, "Your websites changed in another tab.");
      refreshProjects()
        .then(() => render())
        .catch(() => {});
    } else if (e.key === "liveward:remote-save") {
      // Hint only (no account ref in storage): repaint the list from
      // the server; the channel message carries the fenced model.
      showNote(remoteNoteEl, "One of your websites was updated in another tab.");
      refreshProjects()
        .then(() => render())
        .catch(() => {});
    }
  });
  if (chan) {
    const onMsg = (e) => {
      const msg = e?.data ?? e;
      if (msg?.type === "saved" || msg?.type === "signed_out" || msg?.type === "projects_changed")
        handleRemoteMessage(msg).catch(() => {});
      else if (msg?.type === "identity" && !hintIsNewer(msg.epoch)) {
        // Duplicate/stale identity hint: no read, no re-announce.
      } else refreshFromHint();
    };
    if (typeof chan.addEventListener === "function") chan.addEventListener("message", onMsg);
    else chan.onmessage = onMsg;
  }

  // #69: one owner fence for readCanonicalEditorOwner,
  // readCanonicalHead and the section-receipt head-update port —
  // same verified owner, epoch and expiry, so a signed-out or
  // account-switched tab can never read or advance a stale head.
  const fencedCanonicalOwner = () => {
    if (!canonicalHead || !canonicalOwner) return null;
    if (!verifiedWorkspacePorts) return identityMatches(canonicalOwner) ? canonicalOwner : null;
    const active = verifiedWorkspacePorts.getIdentity();
    return active &&
      active.accountRef === canonicalOwner.accountRef &&
      active.epoch === canonicalOwner.epoch &&
      active.expiresAt === canonicalOwner.expiresAt
      ? canonicalOwner
      : null;
  };

  // #69 head-update port: after a section Apply/Undo receipt the
  // canonical head (and the adapter write base) advance to the
  // receipt revision, so a later whole-draft Save CASes against it
  // instead of conflicting until reopen. Fail-closed throughout:
  // owner fence above, exact project/base match, draftVersion =
  // base + 1, reopened html required (painted through the editor
  // seam so app.js draft state follows), no advance while a save
  // is in flight/unknown/conflicted or whole-draft edits are
  // unsaved (never clobber them — the stale-head conflict and
  // reopen remedy stand). Preview/Cancel/failure never reach here:
  // the host forwards only validated applied/undone receipts.
  function advanceCanonicalHeadFromSectionReceipt(receipt, { paletteOwnSave = false } = {}) {
    const blocked = (reason) => Object.freeze({ action: "blocked", reason });
    const owner = fencedCanonicalOwner();
    if (!owner) return blocked("no_verified_head");
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt))
      return blocked("malformed_receipt");
    const keys = [
      "projectId",
      "accountRef",
      "baseRevisionId",
      "baseDraftVersion",
      "revisionId",
      "draftVersion",
      "html",
    ];
    if (Object.keys(receipt).some((k) => !keys.includes(k))) return blocked("malformed_receipt");
    const { projectId, accountRef, baseRevisionId, baseDraftVersion, revisionId, draftVersion } =
      receipt;
    if (
      accountRef !== owner.accountRef ||
      (Number.isFinite(owner.expiresAt) && owner.expiresAt <= now())
    )
      return blocked("owner_mismatch");
    if (
      projectId !== canonicalHead.projectId ||
      baseRevisionId !== canonicalHead.revisionId ||
      baseDraftVersion !== canonicalHead.draftVersion ||
      typeof revisionId !== "string" ||
      !revisionId ||
      revisionId === baseRevisionId ||
      draftVersion !== baseDraftVersion + 1 ||
      typeof receipt.html !== "string" ||
      !receipt.html
    )
      return blocked("stale_or_mismatched_receipt");
    if (canonicalBusy || creating) return blocked("save_in_flight");
    if (saveUnknown || unresolvedReceipt) return blocked("unknown_receipt_pending");
    if (canonicalConflict) return blocked("reopen_first");
    if (
      editorBuffer.view().dirty ||
      canonicalEditVersion !== canonicalSavedVersion ||
      getDraftHtml() !== editorBuffer.view().html
    )
      return blocked("unsaved_whole_draft_edits");
    if (
      canonicalAdapter.enabled &&
      typeof canonicalAdapter.advanceHeadFromSectionReceipt !== "function"
    )
      return blocked("port_unavailable");
    const next = openProject(session, { projectId, baseRevision: draftVersion }, now());
    if (!["opened", "reloaded", "already_open"].includes(next.action))
      return blocked("session_blocked");
    if (typeof setDraftHtml !== "function") return blocked("paint_failed");
    const previousHtml = getDraftHtml();
    const previousHead = canonicalHead;
    try {
      setDraftHtml(receipt.html, { projectId, revisionId, draftVersion });
    } catch {
      return blocked("paint_failed");
    }
    // Paint reentrancy (sign-out/account switch inside the seam)
    // must not let the advance land under a moved identity.
    if (fencedCanonicalOwner() !== owner || canonicalHead !== previousHead) {
      try {
        setDraftHtml(previousHtml, {
          projectId: previousHead.projectId,
          revisionId: previousHead.revisionId,
          draftVersion: previousHead.draftVersion,
        });
      } catch {
        /* identity already fenced; reopen is the remedy */
      }
      return blocked("identity_changed");
    }
    if (
      canonicalAdapter.enabled &&
      !(
        paletteOwnSave &&
        canonicalAdapter.head?.(projectId)?.revisionId === revisionId &&
        canonicalAdapter.head?.(projectId)?.draftVersion === draftVersion
      )
    ) {
      // Palette Apply saved through the adapter itself, so its write
      // base already sits on the receipt head; advancing again would
      // (correctly) refuse as stale. Any other palette receipt still
      // goes through the adapter port below.
      const advanced = canonicalAdapter.advanceHeadFromSectionReceipt({
        projectId,
        baseRevisionId,
        baseDraftVersion,
        revisionId,
        draftVersion,
      });
      if (advanced?.action !== "accept") {
        try {
          setDraftHtml(previousHtml, {
            projectId: previousHead.projectId,
            revisionId: previousHead.revisionId,
            draftVersion: previousHead.draftVersion,
          });
        } catch {
          /* head unchanged; reopen is the remedy */
        }
        return blocked(advanced?.reason ?? "adapter_blocked");
      }
    }
    session = next.session;
    canonicalHead = { projectId, revisionId, draftVersion };
    canonicalStructuredHead = !paletteOwnSave;
    confirmedRollingBaseHtml = receipt.html;
    rollingController?.clear({ silent: true });
    void rollingController?.bind(canonicalHead, { structured: canonicalStructuredHead });
    canonicalEditVersion = canonicalSavedVersion = 0;
    canonicalAttempt = null;
    editorBuffer.loadSaved({ html: receipt.html });
    externalSaveLabel = "Saved";
    render();
    return Object.freeze({
      action: "accept",
      reason: paletteOwnSave ? "palette_receipt" : "section_receipt",
      head: Object.freeze({ projectId, revisionId, draftVersion, accountRef: owner.accountRef }),
    });
  }

  async function readConfirmedFaviconArtifact(repair) {
    const head = canonicalHead,
      owner = fencedCanonicalOwner(),
      selection = canonicalSelection;
    const version = canonicalEditVersion,
      original = getDraftHtml();
    const current = () =>
      head === canonicalHead &&
      selection === canonicalSelection &&
      owner === fencedCanonicalOwner() &&
      owner?.expiresAt > now() &&
      version === canonicalEditVersion &&
      canonicalSavedVersion === version &&
      !canonicalBusy &&
      !saveUnknown &&
      !canonicalConflict &&
      !restorePending() &&
      !editorBuffer.view().dirty &&
      getDraftHtml() === original &&
      editorBuffer.view().html === original;
    if (
      savedFaviconEnabled !== true ||
      !head?.revisionId ||
      !current() ||
      typeof captureClient !== "function" ||
      typeof repair !== "function"
    )
      return null;
    let captured,
      artifact = null;
    try {
      captured = await captureClient();
      if (!current()) return { interrupted: true };
      if (captured?.contextIsCurrent?.() !== true) return null;
      const result = await captured.client.reopen(head.projectId);
      if (!current() || captured.contextIsCurrent() !== true) return { interrupted: true };
      if (
        result?.status !== "ok" ||
        result.project?.id !== head.projectId ||
        result.project.revisionId !== head.revisionId ||
        result.project.draftVersion !== head.draftVersion ||
        result.project.revision?.html !== original
      )
        return null;
      const { buildConfirmedV1FaviconExport } = await import("./v1-favicon.mjs");
      if (!current() || captured.contextIsCurrent() !== true) return { interrupted: true };
      const built = buildConfirmedV1FaviconExport({
        expectedRevisionId: head.revisionId,
        revision: result.project.revision,
        repair,
      });
      artifact = built.ok ? built.html : null;
    } catch {
      return null;
    } finally {
      try {
        await captured?.close?.();
      } catch {
        /* read only */
      }
    }
    return current() ? artifact : { interrupted: true };
  }

  if (canonicalAdapter.rollingEnabled && typeof createRollingDraftController === "function") {
    const rollingCurrent = (head) =>
      canonicalHead === head &&
      identityMatches(session.identity) &&
      (fencedCanonicalOwner()?.expiresAt ?? 0) > now();
    rollingController = createRollingDraftController({
      adapter: canonicalAdapter,
      isCurrent: rollingCurrent,
      canWrite: (head, html) => {
        if (
          !rollingCurrent(head) ||
          (mountStage !== null && mountStage !== "editor") ||
          !isOnline ||
          canonicalStructuredHead ||
          canonicalBusy ||
          creating ||
          checking ||
          returnChecking ||
          saveUnknown ||
          canonicalConflict ||
          canonicalCapacity ||
          restorePending() ||
          getDraftHtml() !== html ||
          editorBuffer.view().html !== html
        )
          return false;
        try {
          return (
            canAutosaveCanonical(head.projectId) === true &&
            cloudAutosaveConsent(html, confirmedRollingBaseHtml)
          );
        } catch {
          return false;
        }
      },
      applyRecovered: (html, head) => {
        if (
          !rollingCurrent(head) ||
          (mountStage !== null && mountStage !== "editor") ||
          editorBuffer.view().dirty ||
          getDraftHtml() !== editorBuffer.view().html ||
          canonicalBusy ||
          saveUnknown ||
          canonicalConflict ||
          restorePending()
        )
          return false;
        try {
          setDraftHtml(html, head);
          if (!rollingCurrent(head) || getDraftHtml() !== html) return false;
          edit(html, { rolling: false });
          return true;
        } catch {
          return false;
        }
      },
      onChange: () => render(),
      delay: rollingAutosaveMs,
      setTimer: setT,
      clearTimer: clearT,
    });
    rollingRecover.addEventListener("click", async () => {
      if (!rollingRecover.hidden) await rollingController.recover();
    });
    rollingDiscard.addEventListener("click", async () => {
      if (rollingDiscard.hidden || !canonicalHead || !rollingCurrent(canonicalHead)) return;
      const win = doc.defaultView;
      if (
        !win?.confirm?.(
          "Discard the online working draft? Your current editor changes and saved versions will remain.",
        )
      )
        return;
      await rollingController.discard();
    });
    rollingCheck.addEventListener("click", () => {
      if (!rollingCheck.hidden) void rollingController.refresh();
    });
    rollingExport.addEventListener("click", async () => {
      if (rollingExport.hidden || !canonicalHead) return;
      const selected = canonicalHead;
      const html = await rollingController.readExport();
      const win = doc.defaultView;
      if (
        typeof html !== "string" ||
        !rollingCurrent(selected) ||
        (mountStage !== null && mountStage !== "editor") ||
        !win?.URL?.createObjectURL
      )
        return;
      const url = win.URL.createObjectURL(new win.Blob([html], { type: "text/html" }));
      const link = doc.createElement("a");
      link.href = url;
      link.download = "liveward-working-draft.html";
      doc.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
        setT?.(() => win.URL.revokeObjectURL(url), 1000);
      }
    });
  }
  render();
  return Object.freeze({
    enabled: true,
    fe1: fe1Enabled(flags),
    storageDenied,
    publishGate: () =>
      fe1PublishGate({ saved: saveStatusCopy(session, { unknown: saveUnknown }) === "Saved" }),
    refreshIdentity,
    refreshProjects,
    captureReturnView,
    restoreReturnView,
    cancelReturnView,
    open,
    edit,
    save,
    history,
    checkSaveStatus,
    resolveConflictChoice,
    renameProject,
    deleteProject,
    restoreRevision,
    handleRemoteMessage,
    get retryAttempt() {
      return retryAttempt;
    },
    get maxAutoRetries() {
      return MAX_AUTO_RETRIES;
    },
    dashboard: () => {
      cancelReturnView();
      const r = goToDashboard(session, now());
      session = r.session ?? session;
      if (r.hideDraft) hideAccountUi();
      render();
      titleEl.focus?.();
      return r;
    },
    get session() {
      return session;
    },
    get saveUnknown() {
      return saveUnknown;
    },
    get unresolvedReceipt() {
      return unresolvedReceipt ? { ...unresolvedReceipt, binding: undefined } : null;
    },
    announcer,
    editorBuffer,
    canonicalAdapter,
    invalidateCanonicalIdentity() {
      hideAccountUi();
      externalSaveLabel = null;
      saveUnknown = false;
      session = confirmSignOut(session, "sign_out_discard_local").session;
      render();
    },
    setDashboardPublicationLauncher(launcher) {
      dashboardPublicationLauncher = typeof launcher === "function" ? launcher : null;
      if (mountStage === "projects") void refreshProjects().catch(() => {});
    },
    recoverCanonicalLocalDraft,
    readConfirmedFaviconArtifact,
    authorizeRollingDraftTransfer({ projectId, baseRevisionId, draftVersion, html } = {}) {
      const selected = canonicalHead,
        owner = fencedCanonicalOwner();
      if (
        !selected ||
        !owner ||
        owner.expiresAt <= now() ||
        !identityMatches(session.identity) ||
        selected.projectId !== projectId ||
        selected.revisionId !== baseRevisionId ||
        selected.draftVersion !== draftVersion ||
        !selected.revisionId ||
        canonicalStructuredHead ||
        canonicalBusy ||
        creating ||
        checking ||
        returnChecking ||
        saveUnknown ||
        canonicalConflict ||
        canonicalCapacity ||
        restorePending() ||
        !isOnline ||
        (mountStage !== null && mountStage !== "editor") ||
        rollingController?.view().phase !== "writing" ||
        typeof html !== "string" ||
        getDraftHtml() !== html ||
        editorBuffer.view().html !== html
      )
        return false;
      try {
        return (
          canAutosaveCanonical(projectId) === true &&
          cloudAutosaveConsent(html, confirmedRollingBaseHtml)
        );
      } catch {
        return false;
      }
    },
    authorizeCloudDraftTransfer(html) {
      if (
        !canonicalHead ||
        !canonicalOwner ||
        !canonicalBusy ||
        (canonicalAttempt?.html !== html && paletteSaveAttempt?.html !== html) ||
        typeof html !== "string"
      )
        return false;
      const owner = verifiedWorkspacePorts?.getIdentity();
      if (
        !owner ||
        owner.accountRef !== canonicalOwner.accountRef ||
        owner.epoch !== canonicalOwner.epoch
      )
        return false;
      // Pressing Save includes the page's pictures (founder, December 30, 2026).
      return cloudDraftConsent(html, { includeImages: true });
    },
    authorizeCloudBriefTransfer(input) {
      const owner = verifiedWorkspacePorts?.getIdentity();
      return (
        !!owner &&
        creating &&
        !!pendingCreation &&
        !!input &&
        owner.epoch === pendingCreation.owner?.epoch &&
        owner.accountRef === pendingCreation.owner?.accountRef &&
        input.kind === "create" &&
        input.title === pendingCreation.title &&
        input.brief === pendingCreation.brief
      );
    },
    createWebsite,
    focusCreateWebsite() {
      if (!createBox.hidden) createTitle.focus?.();
    },
    readCanonicalEditorOwner: () => fencedCanonicalOwner(),
    // #69 host wiring: the open project's exact revision pointer for
    // the section editor, owner-fenced (fencedCanonicalOwner) so a
    // signed-out or account-switched tab can never hand the editor
    // a stale head. Presentation/transport binding only; the #244
    // routes re-verify.
    readCanonicalHead: () => {
      const owner = fencedCanonicalOwner();
      if (!owner) return null;
      return Object.freeze({
        projectId: canonicalHead.projectId,
        revisionId: canonicalHead.revisionId,
        draftVersion: canonicalHead.draftVersion,
        accountRef: owner.accountRef,
      });
    },
    advanceCanonicalHeadFromSectionReceipt,
    // #68 palette: same owner-fenced advance, for a receipt the
    // adapter's own save already landed (see paletteOwnSave above).
    advanceCanonicalHeadFromPaletteReceipt: (receipt) =>
      advanceCanonicalHeadFromSectionReceipt(receipt, { paletteOwnSave: true }),
    // #68 palette Apply intent (Dot native HOLD #347): explicit Apply
    // must not call the shared adapter directly, because the bound
    // client's transfer authorization only accepts bytes an explicit
    // mount-owned Save intent declared. This narrow port verifies the
    // current owner/project/head and a clean editor, declares exactly
    // the candidate bytes for transfer authorization, and dispatches
    // one adapter save; the receipt head advance and rolling bind
    // stay with advanceCanonicalHeadFromPaletteReceipt. Preview never
    // reaches here and writes nothing.
    async savePaletteCandidate({ projectId, accountRef, baseRevisionId, draftVersion, html } = {}) {
      const blocked = (reason) => Object.freeze({ action: "blocked", reason });
      const owner = fencedCanonicalOwner();
      if (!canonicalAdapter.enabled || !owner || owner.accountRef !== accountRef)
        return blocked("no_verified_head");
      if (Number.isFinite(owner.expiresAt) && owner.expiresAt <= now())
        return blocked("owner_mismatch");
      if (
        !canonicalHead ||
        canonicalHead.projectId !== projectId ||
        canonicalHead.revisionId !== baseRevisionId ||
        canonicalHead.draftVersion !== draftVersion ||
        typeof html !== "string" ||
        !html
      )
        return blocked("stale_or_mismatched_receipt");
      if (canonicalBusy || creating) return blocked("save_in_flight");
      if (saveUnknown || unresolvedReceipt) return blocked("unknown_receipt_pending");
      if (canonicalConflict) return blocked("reopen_first");
      if (restorePending()) return blocked("restore_pending");
      if (
        editorBuffer.view().dirty ||
        canonicalEditVersion !== canonicalSavedVersion ||
        getDraftHtml() !== editorBuffer.view().html
      )
        return blocked("unsaved_whole_draft_edits");
      const selection = canonicalSelection;
      const head = canonicalHead;
      paletteSaveAttempt = { projectId, baseRevisionId, draftVersion, html };
      canonicalBusy = true;
      syncHistoryButton();
      let result;
      try {
        result = await canonicalAdapter.save(projectId, html, { baseRevisionId, draftVersion });
      } finally {
        if (selection === canonicalSelection) {
          canonicalBusy = false;
          syncHistoryButton();
        }
      }
      if (
        selection !== canonicalSelection ||
        canonicalHead !== head ||
        fencedCanonicalOwner() !== owner
      ) {
        paletteSaveAttempt = null;
        return blocked("identity_changed");
      }
      if (result?.kind === "saved") paletteSaveAttempt = null;
      else if (result?.unknown === true || result?.kind === "still_unknown") saveUnknown = true;
      else paletteSaveAttempt = null;
      render();
      return result;
    },
    // Read-only Check for a palette Apply whose acknowledgement was
    // lost: settles only the declared palette attempt, clearing the
    // unknown latch on a confirmed or conclusively-not-saved receipt
    // so the palette receipt port can advance the head. Unknown
    // stays latched; nothing is redispatched.
    // Durable pending probe for palette reopen after reload: the
    // in-memory attempt is gone, but the account-bound journal may
    // still hold the lost Apply. Owner/project/head fenced; read-only.
    async readPalettePending(projectId) {
      const owner = fencedCanonicalOwner();
      if (
        !canonicalAdapter.enabled ||
        !owner ||
        !canonicalHead ||
        canonicalHead.projectId !== projectId ||
        typeof canonicalAdapter.pendingOperation !== "function"
      )
        return Object.freeze({ pending: false, reason: "no_verified_head" });
      if (paletteSaveAttempt?.projectId === projectId || saveUnknown)
        return Object.freeze({ pending: true, reason: "unknown_latched" });
      const selection = canonicalSelection;
      const head = canonicalHead;
      const result = await canonicalAdapter.pendingOperation(projectId);
      if (
        selection !== canonicalSelection ||
        canonicalHead !== head ||
        fencedCanonicalOwner() !== owner
      )
        return Object.freeze({ pending: true, reason: "identity_changed" });
      if (result?.pending === true) {
        // Latch the ordinary unknown state too, so Save stays blocked
        // and the Check remedy is visible outside the palette panel.
        saveUnknown = true;
        externalSaveLabel = "Check save status";
        render();
      }
      return Object.freeze({ pending: result?.pending === true, reason: result?.reason ?? null });
    },
    async checkPaletteCandidate(projectId) {
      const attempt = paletteSaveAttempt;
      const owner = fencedCanonicalOwner();
      if (!canonicalAdapter.enabled || !owner)
        return Object.freeze({ action: "blocked", reason: "no_pending_operation" });
      if (!attempt || attempt.projectId !== projectId) {
        // Reload recovery: no in-memory attempt, so settle the
        // durable journal operation read-only through the adapter.
        // Nothing is redispatched; a confirmed receipt must match
        // the reopened head or advance it by exactly one version.
        if (!canonicalHead || canonicalHead.projectId !== projectId)
          return Object.freeze({ action: "blocked", reason: "no_pending_operation" });
        const selection = canonicalSelection;
        const head = canonicalHead;
        const result = await canonicalAdapter.check(projectId);
        if (
          selection !== canonicalSelection ||
          canonicalHead !== head ||
          fencedCanonicalOwner() !== owner
        )
          return Object.freeze({ action: "discard", reason: "stale_selection" });
        if (
          result?.kind === "saved" &&
          typeof result.revisionId === "string" &&
          result.revisionId &&
          (result.draftVersion === head.draftVersion ||
            result.draftVersion === head.draftVersion + 1)
        )
          saveUnknown = false;
        else if (
          result?.kind === "not_saved" ||
          result?.kind === "no_pending_operation" ||
          result?.kind === "newer_revision" ||
          result?.kind === "conflict"
        )
          saveUnknown = false;
        render();
        return result;
      }
      const selection = canonicalSelection;
      const result = await canonicalAdapter.check(projectId);
      if (selection !== canonicalSelection || paletteSaveAttempt !== attempt)
        return Object.freeze({ action: "discard", reason: "stale_selection" });
      if (
        result?.kind === "saved" &&
        result.draftVersion === attempt.draftVersion + 1 &&
        typeof result.revisionId === "string" &&
        result.revisionId &&
        result.revisionId !== attempt.baseRevisionId
      ) {
        paletteSaveAttempt = null;
        saveUnknown = false;
      } else if (result?.kind === "not_saved") {
        paletteSaveAttempt = null;
        saveUnknown = false;
      }
      render();
      return result;
    },
    // #68 palette dirty guard: fail closed without a verified owner.
    readCanonicalDirty: () =>
      !fencedCanonicalOwner() ||
      (!!rollingController && !["idle", "ready"].includes(rollingController.view().phase)) ||
      editorBuffer.view().dirty ||
      canonicalEditVersion !== canonicalSavedVersion,
    dashboardView: (projects) =>
      buildDashboardView({
        env: flags,
        projects,
        mountBadge: (p) => cardBadge(session, p.projectId ?? p.id),
      }),
    setCanonicalQuotaPresentation(element) {
      quotaPresentationOwner = element ?? null;
      render();
    },
    quotaView: () =>
      quotaState ? buildQuotaView({ env: flags, state: quotaState, nowMs: now(), timeZone }) : null,
  });
}

// No auto-bootstrap in the joined copy: join/studio-join.mjs fetches
// GET /api/studio/config (exact "true" only, default off) and creates
// this mount only when enabled. Flag off = legacy page untouched.
