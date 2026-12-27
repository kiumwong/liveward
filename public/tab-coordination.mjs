// #184/V0.5.9 multi-tab coordination guards (local prep, 2026-12-18 00:01 ET).
// Pure logic over workspace-session state: caller owns BroadcastChannel /
// storage events. Invariants: a message from another tab is a hint, never
// authority — it carries no content and cannot mark anything saved; only
// same-account, same-project, strictly-newer revisions count; a clean tab
// is told to reload (editing blocked until it does), a dirty tab enters
// the existing conflict prompt with its local work intact, and a saving
// tab is left alone (its own settle/409 is the exact outcome); a sign-out
// in another tab quarantines this tab with no resend. Own-tab echoes,
// stale/duplicate revisions, and foreign/malformed messages are ignored.
import { quarantine as quarantineSave } from "./autosave-controller.mjs";
import { endSession } from "./identity-epoch.mjs";
import {
  markerRevision,
  markerOverflow,
  withRemoteMarker,
  withoutRemoteMarker,
} from "./remote-markers.mjs";

const str = (v) => typeof v === "string" && v.length > 0;
const int = (v) => Number.isInteger(v) && v >= 0;
const freeze = (s) => Object.freeze(s);

// Round 49: throwing accessors / revoked proxies fail closed here and
// in connectivity-retry (rounds 43-48 did the other mount modules).
// Previously an evil getter on session/identity/autosave/msg crashed
// announce/mayEdit/onRemoteMessage/acceptReload — or, flipping
// between reads, could announce/edit/reload on a value the check
// never saw. Inputs are snapshotted once through get(); unreadable
// state announces nothing, allows no edit, records no marker, and
// claims no reload. A remote sign-out whose local state cannot be
// rebuilt still hides the draft and never resends.
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function snapSession(session) {
  const identity = get(session, "identity");
  const autosave = get(session, "autosave");
  return {
    identity,
    autosave,
    identityStatus: get(identity, "status"),
    accountRef: get(identity, "accountRef"),
    autosaveStatus: get(autosave, "status"),
    projectId: get(autosave, "projectId"),
    baseRevision: get(autosave, "baseRevision"),
    conflictRevision: get(autosave, "conflictRevision"),
  };
}
const unreadableSnap = (snap) => Object.values(snap).includes(UNREADABLE);
function safeMarker(session, projectId) {
  try {
    return markerRevision(session, projectId);
  } catch {
    return UNREADABLE;
  }
}
function safeOverflow(session) {
  try {
    return markerOverflow(session);
  } catch {
    return true;
  }
}

// Message this tab may broadcast after a server-confirmed save. Only a
// clean buffer at a known revision announces; never announce a pending,
// in-flight, or conflicted state as saved.
export function announceSaved(session, tabId) {
  const s = snapSession(session);
  if (
    !str(tabId) ||
    unreadableSnap(s) ||
    s.identityStatus !== "active" ||
    !s.autosave ||
    s.autosaveStatus !== "clean" ||
    !int(s.baseRevision) ||
    !str(s.projectId) ||
    !str(s.accountRef)
  )
    return null;
  // A known newer remote revision (or unreadable marker state, or
  // overflow that may have evicted it) means this clean buffer's head
  // is unproven: never announce its older revision as the saved head.
  if (safeMarker(session, s.projectId) !== null) return null;
  if (safeOverflow(session)) return null;
  return freeze({
    type: "saved",
    tabId,
    accountRef: s.accountRef,
    projectId: s.projectId,
    revision: s.baseRevision,
  });
}

export function announceSignedOut(session, tabId) {
  const identity = get(session, "identity");
  const accountRef = get(identity, "accountRef");
  if (!str(tabId) || !str(accountRef)) return null;
  return freeze({ type: "signed_out", tabId, accountRef });
}

// Editing is allowed only with no known newer remote revision pending
// reload/conflict resolution.
export function mayEdit(session) {
  const s = snapSession(session);
  return (
    Boolean(s.autosave) &&
    !unreadableSnap(s) &&
    safeMarker(session, s.projectId) === null &&
    s.autosaveStatus !== "conflict" &&
    s.autosaveStatus !== "quarantined"
  );
}

const overflowField = (session) => (safeOverflow(session) ? { markersOverflow: true } : {});

export function onRemoteMessage(session, msg, ownTabId) {
  const none = (reason) => ({ session, action: "none", reason });
  const m = {
    tabId: get(msg, "tabId"),
    accountRef: get(msg, "accountRef"),
    type: get(msg, "type"),
    projectId: get(msg, "projectId"),
    revision: get(msg, "revision"),
  };
  const s = snapSession(session);
  if (
    !session ||
    typeof session !== "object" ||
    !msg ||
    typeof msg !== "object" ||
    unreadableSnap(m)
  )
    return none("malformed");
  if (!str(m.tabId) || m.tabId === ownTabId) return none("own_tab");
  if (!str(m.accountRef) || s.accountRef === UNREADABLE || m.accountRef !== s.accountRef)
    return none("foreign_account");
  if (m.type === "signed_out") {
    try {
      return {
        session: freeze({
          ...session,
          identity: endSession(s.identity, "signed_out"),
          autosave: s.autosave ? quarantineSave(s.autosave).state : null,
        }),
        action: "quarantine",
        reason: "remote_sign_out",
        hideDraft: true,
        autoResend: false,
      };
    } catch {
      // Local state unreadable beyond the snapshot: still hide the
      // draft and never resend; claim no rebuilt session.
      return {
        session,
        action: "quarantine",
        reason: "unreadable",
        hideDraft: true,
        autoResend: false,
      };
    }
  }
  if (m.type !== "saved") return none("unknown_type");
  if (!str(m.projectId) || !int(m.revision) || unreadableSnap(s)) return none("malformed");
  try {
    if (!s.autosave || m.projectId !== s.projectId) {
      const marker = safeMarker(session, m.projectId);
      if (marker === UNREADABLE) return none("unreadable");
      if (marker !== null && m.revision <= marker) return none("stale_revision");
      const next = freeze(withRemoteMarker(session, m.projectId, m.revision));
      return {
        session: next,
        action: "none",
        reason: "remote_saved_other",
        revision: m.revision,
        ...overflowField(next),
      };
    }
    const remote = safeMarker(session, s.projectId);
    if (remote === UNREADABLE) return none("unreadable");
    const known = Math.max(
      int(s.baseRevision) ? s.baseRevision : 0,
      remote ?? 0,
      int(s.conflictRevision) ? s.conflictRevision : 0,
    );
    if (m.revision <= known) return none("stale_revision");
    if (s.autosaveStatus === "saving" || s.autosaveStatus === "quarantined") {
      const next = freeze(withRemoteMarker(session, s.projectId, m.revision));
      return {
        session: next,
        action: "none",
        reason: s.autosaveStatus === "saving" ? "save_in_flight" : "quarantined",
        revision: m.revision,
        ...overflowField(next),
      };
    }
    if (s.autosaveStatus === "clean") {
      const next = freeze(withRemoteMarker(session, s.projectId, m.revision));
      return {
        session: next,
        action: "reload",
        reason: "remote_saved",
        revision: m.revision,
        ...overflowField(next),
        copy: "This website was updated in another tab. Reloading the newer version.",
      };
    }
    const next = freeze({
      ...withRemoteMarker(session, s.projectId, m.revision),
      autosave: freeze({ ...s.autosave, status: "conflict", conflictRevision: m.revision }),
    });
    return {
      session: next,
      action: "prompt_resolve",
      reason: "remote_saved",
      revision: m.revision,
      ...overflowField(next),
    };
  } catch {
    return none("unreadable");
  }
}

// Caller reloaded content at `revision`: clear the remote marker only if
// the reload actually reached it; a short reload keeps editing blocked.
export function acceptReload(session, revision) {
  const s = snapSession(session);
  const remote = unreadableSnap(s) ? UNREADABLE : safeMarker(session, s.projectId);
  if (remote === UNREADABLE) return { session, action: "none", reason: "unreadable" };
  if (remote === null || !int(revision)) return { session, action: "none", reason: "no_remote" };
  if (revision < remote)
    return { session, action: "reload", reason: "short_reload", revision: remote };
  if (s.autosaveStatus !== "clean")
    return {
      session,
      action: "prompt_resolve",
      reason: "reload_blocked_unsaved",
      revision: remote,
    };
  try {
    const rest = withoutRemoteMarker(session, s.projectId);
    return {
      session: freeze({ ...rest, autosave: freeze({ ...s.autosave, baseRevision: revision }) }),
      action: "reloaded",
      reason: "ok",
      revision,
    };
  } catch {
    return { session, action: "none", reason: "unreadable" };
  }
}
