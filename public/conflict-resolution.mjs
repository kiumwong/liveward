// #184/V0.5.9 save-conflict resolution guards (local prep, 2026-12-17 23:01 ET).
// Pure logic over workspace-session + autosave state: no network/storage.
// Invariants: a conflict is NEVER auto-resolved and has no default choice;
// the prompt is bound to the exact server revision it was shown for — if
// the server moved again, the stale prompt cannot resolve (refetch first);
// "take server" discards local work so it needs its own explicit discard
// choice, distinct from merely viewing/dismissing the prompt; dismissing
// keeps the conflict (editing stays blocked) rather than stacking edits;
// a dead/switched identity cannot resolve — quarantine, no resend.
import { resolveConflict } from "./autosave-controller.mjs";
import { markerRevision, withoutRemoteMarker, syncRemoteMarkers } from "./remote-markers.mjs";

const int = (v) => Number.isInteger(v) && v >= 0;
const str = (v) => typeof v === "string" && v.length > 0;
const freeze = (s) => Object.freeze(s);

// Round 48: throwing accessors / revoked proxies fail closed here and
// in leave-guard (rounds 43-47 did the controllers below). Previously
// a throwing getter on session/identity/autosave/prompt crashed the
// prompt/resolve instead of refusing — and resolve could claim
// schedule/reload even when resolveConflict refused an unreadable
// autosave. Every input is snapshotted once through get(); unreadable
// identity/autosave/prompt/marker refuses (hide + refetch), never
// resolves, and snapshot-once closes getter TOCTOU.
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
    identityStatus: get(identity, "status"),
    identityExpiresAt: get(identity, "expiresAt"),
    autosave,
    autosaveStatus: get(autosave, "status"),
    conflictRevision: get(autosave, "conflictRevision"),
    projectId: get(autosave, "projectId"),
  };
}
const unreadableSnap = (snap) =>
  [
    snap.identity,
    snap.identityStatus,
    snap.identityExpiresAt,
    snap.autosave,
    snap.autosaveStatus,
    snap.conflictRevision,
    snap.projectId,
  ].includes(UNREADABLE);
const identityLive = (snap, now) =>
  snap.identityStatus === "active" &&
  Number.isFinite(now) &&
  Number.isFinite(snap.identityExpiresAt) &&
  snap.identityExpiresAt > now;
const inConflict = (snap) =>
  snap.autosaveStatus === "conflict" && int(snap.conflictRevision) && str(snap.projectId);
function safeMarker(session, projectId) {
  try {
    return markerRevision(session, projectId);
  } catch {
    return UNREADABLE;
  }
}

// Prompt model, or null when there is nothing resolvable to show. Copy is
// plain: neither version is claimed saved/lost, and both outcomes name
// what happens to the other version. shownRevision binds the prompt.
export function conflictPrompt(session, now) {
  const snap = snapSession(session);
  if (unreadableSnap(snap) || !inConflict(snap)) return null;
  // A known-newer remote head past the conflict revision makes this
  // prompt stale even if the caller passes no liveRevision.
  const marker = safeMarker(session, snap.projectId);
  if (marker === UNREADABLE || (marker !== null && marker > snap.conflictRevision)) return null;
  if (!identityLive(snap, now)) return null; // hide; quarantine path owns it
  return freeze({
    action: "prompt",
    projectId: snap.projectId,
    shownRevision: snap.conflictRevision,
    choices: freeze(["keep_mine", "take_server_discard_local", "decide_later"]),
    copy:
      "This website changed somewhere else while you were editing. " +
      "Your changes here are not saved yet. Keep yours to save them on top " +
      "of the newer version, or use the newer version and discard your " +
      "changes here. Nothing is overwritten until you choose.",
  });
}

// Resolve from a shown prompt. liveRevision is the newest server head the
// caller knows: any mismatch with the prompt's shownRevision means the
// prompt is stale — refuse and refetch, never resolve against a version
// the user did not see. Junk/missing choice changes nothing.
export function resolveFromPrompt(session, prompt, choice, liveRevision, now) {
  const none = (reason, extra = {}) => ({ session, action: "none", reason, ...extra });
  const snap = snapSession(session);
  if (unreadableSnap(snap)) return none("unreadable", { hideDraft: true, refetch: true });
  if (!inConflict(snap)) return none("not_conflict");
  if (!identityLive(snap, now)) return none("not_signed_in", { hideDraft: true });
  const promptProjectId = get(prompt, "projectId");
  const shownRevision = get(prompt, "shownRevision");
  if (
    !prompt ||
    typeof prompt !== "object" ||
    promptProjectId !== snap.projectId ||
    !int(shownRevision)
  )
    return none("bad_prompt");
  const marker = safeMarker(session, snap.projectId);
  if (
    marker === UNREADABLE ||
    (marker !== null && marker > shownRevision) ||
    shownRevision !== snap.conflictRevision ||
    (int(liveRevision) && liveRevision !== shownRevision)
  )
    return none("stale_prompt", { refetch: true });
  if (choice === "decide_later") return none("deferred"); // conflict stands; edit() stays blocked
  // Resolving at the shown revision satisfies a marker at/below it:
  // keeping it would block edit/dispatch/announce forever at the new base.
  let cleared;
  try {
    cleared =
      marker !== null && marker <= shownRevision
        ? withoutRemoteMarker(session, snap.projectId)
        : syncRemoteMarkers(session);
  } catch {
    return none("unreadable", { hideDraft: true, refetch: true });
  }
  const finish = (r, action, reason, extra) => {
    // resolveConflict refusing (e.g. unreadable autosave fields beyond
    // the snapshot) must not be reported as a successful resolution.
    if (!r || r.action === "none") return none("unreadable", { hideDraft: true, refetch: true });
    try {
      return { session: freeze({ ...cleared, autosave: r.state }), action, reason, ...extra };
    } catch {
      return none("unreadable", { hideDraft: true, refetch: true });
    }
  };
  if (choice === "keep_mine") {
    // Rebased to dirty only — dispatch still goes through the epoch guard.
    return finish(resolveConflict(snap.autosave, "keep_mine"), "schedule", "keep_mine", {
      autoResend: false,
    });
  }
  if (choice === "take_server_discard_local") {
    return finish(resolveConflict(snap.autosave, "take_server"), "reload", "take_server", {
      discardedLocal: true,
    });
  }
  return none("unknown_choice"); // includes bare "take_server": not explicit enough
}
