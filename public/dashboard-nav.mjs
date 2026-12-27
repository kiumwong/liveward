// #184/V0.5.9 dashboard ("My websites") navigation guards (local prep,
// 2026-12-17 22:01 ET). Pure logic over workspace-session state: no
// network, storage, or timers. Invariants: navigation NEVER discards
// unsaved work (the buffer is retained and badged, switching projects
// stays guarded by switchProject); starting a new site or deleting the
// open project while unsaved needs an explicit discard choice; a
// project list read under a previous identity/epoch is never shown.
import { saveLabel } from "./autosave-controller.mjs";
import {
  markerRevision,
  markerOverflow,
  withoutRemoteMarker,
  syncRemoteMarkers,
} from "./remote-markers.mjs";

// Canonical project id: whitespace anywhere (incl. padding that would
// dodge the open-project/remote guards) is malformed, not another project.
const str = (v) => typeof v === "string" && v.length > 0 && !/\s/.test(v);

// Snapshot-once (round 51): throwing getters / revoked proxies in the
// session, identity, autosave, list read, or rename argument fail
// closed (hide/block/prompt) instead of crashing navigation. An
// unreadable autosave counts as unsaved-and-retained: unknown work is
// never discarded, badged, deleted over, or renamed over.
function snap(raw, fields) {
  const out = {};
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const f of fields) out[f] = raw[f];
  } catch {
    return null;
  } // incl. Array.isArray on a revoked proxy
  return out;
}
const field = (raw, name) => {
  if (!raw || typeof raw !== "object") return { ok: true, value: undefined };
  try {
    return { ok: true, value: raw[name] };
  } catch {
    return { ok: false, value: undefined };
  }
};
// { present, unreadable, projectId, status, conflictRevision }
function autosaveOf(session) {
  const f = field(session, "autosave");
  if (!f.ok) return { present: true, unreadable: true };
  if (!f.value || typeof f.value !== "object") return { present: false, unreadable: false };
  const a = snap(f.value, ["projectId", "status", "conflictRevision"]);
  if (!a) return { present: true, unreadable: true };
  return { present: true, unreadable: false, ...a };
}
const unsaved = (session) => {
  const a = autosaveOf(session);
  return a.present && (a.unreadable || (a.status !== "clean" && a.status !== "quarantined"));
};
const identityOf = (session) => {
  const f = field(session, "identity");
  return f.ok ? snap(f.value, ["status", "expiresAt", "epoch", "accountRef"]) : null;
};
// Marker reads over unreadable session state throw inside
// remote-markers; surface that as overflow (fail closed), not a crash.
const safeMarkerRevision = (session, projectId) => {
  try {
    return { ok: true, value: markerRevision(session, projectId) };
  } catch {
    return { ok: false, value: null };
  }
};
const safeMarkerOverflow = (session) => {
  try {
    return markerOverflow(session);
  } catch {
    return true;
  }
};

const remoteNewerFor = (session, projectId) => {
  const marker = safeMarkerRevision(session, projectId);
  if (!marker.ok) return { unreadable: true };
  if (marker.value !== null) return marker.value;
  // A 409 conflict revision is equally a newer unseen head: deleting or
  // renaming over it would act on a version the user has not seen.
  const a = autosaveOf(session);
  if (
    a.present &&
    !a.unreadable &&
    a.projectId === projectId &&
    a.status === "conflict" &&
    Number.isInteger(a.conflictRevision)
  )
    return a.conflictRevision;
  return null;
};

const identityLive = (session, now) => {
  const id = identityOf(session);
  return (
    id?.status === "active" &&
    Number.isFinite(now) &&
    Number.isFinite(id.expiresAt) &&
    id.expiresAt > now
  );
};

// A list response is only displayable under the exact identity epoch it
// was read with. Account switch, key rotation, renewal, or expiry hides
// it (refetch under the live identity) — one account's project names
// must never flash on another account's dashboard.
export function listVisibility(session, listRead, now) {
  if (!identityLive(session, now))
    return { action: "hide", reason: "not_signed_in", hideDraft: true };
  const read = snap(listRead, ["epoch", "accountRef"]);
  const id = identityOf(session);
  if (!read || read.epoch !== id.epoch || read.accountRef !== id.accountRef)
    return { action: "hide", reason: "stale_identity", refetch: true };
  return { action: "show", reason: "ok" };
}

// Going back to the dashboard is always allowed and never discards: an
// unsaved buffer is retained (its card carries the save badge) and an
// in-flight save still settles on its dispatch epoch. Opening a
// different project from the list remains switchProject-guarded.
export function goToDashboard(session, now) {
  if (!identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in", hideDraft: true };
  const a = autosaveOf(session);
  const retained = unsaved(session);
  return {
    session,
    action: "navigate",
    reason: "ok",
    retainedUnsaved: Boolean(retained),
    badge: retained && !a.unreadable ? saveLabel(field(session, "autosave").value) : null,
  };
}

// Badge for the currently-open project's dashboard card; other cards
// show their server state only (never a local save claim).
export function cardBadge(session, projectId) {
  const a = autosaveOf(session);
  if (!str(projectId) || !a.present || a.unreadable || a.projectId !== projectId) return null;
  if (a.status === "quarantined") return null; // hidden, not badged
  return unsaved(session) ? saveLabel(field(session, "autosave").value) : null;
}

// Starting a new site replaces the editor buffer, so unsaved work needs
// the explicit discard choice first. Clean/no project starts freely.
export function createNewPlan(session, now, choice) {
  if (!identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in", hideDraft: true };
  if (unsaved(session) && choice !== "discard_local")
    return {
      session,
      action: "prompt",
      reason: "unsaved_changes",
      choices: Object.freeze(["stay", "discard_local"]),
      copy: `You have unsaved changes (${saveLabel(field(session, "autosave").value)}). Starting a new website discards them on this device.`,
    };
  // Discarding the buffer also discards its project's remote marker,
  // else the abandoned project stays delete/rename-blocked forever.
  // Other projects' markers stand; a clean create-new keeps them all.
  const a = autosaveOf(session);
  // Explicit discard of an unreadable buffer cannot clear its marker
  // or prove what was dropped: block instead of silently discarding.
  if (choice === "discard_local" && a.present && a.unreadable)
    return { session, action: "blocked", reason: "malformed" };
  let kept;
  try {
    kept =
      choice === "discard_local" && a.present
        ? withoutRemoteMarker(session, a.projectId, null)
        : syncRemoteMarkers(session, null);
  } catch {
    return { session, action: "blocked", reason: "malformed" };
  }
  return { session: Object.freeze({ ...kept, autosave: null }), action: "create", reason: "ok" };
}

// Deleting a project is destructive and always needs its own explicit
// confirm; deleting the OPEN project while unsaved additionally names
// the local discard. Junk/missing choice changes nothing.
export function deleteProjectPlan(session, projectId, now, choice) {
  if (!str(projectId)) return { session, action: "blocked", reason: "malformed" };
  if (!identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in", hideDraft: true };
  const a = autosaveOf(session);
  if (a.present && a.unreadable) return { session, action: "blocked", reason: "malformed" };
  const open = a.present && a.projectId === projectId;
  // An in-flight save may still land on the server: deleting now races
  // it (the ack would settle against a deleted project). Wait it out.
  if (open && a.status === "saving")
    return {
      session,
      action: "blocked",
      reason: "save_in_flight",
      copy: "A save is still in flight. Wait for it to finish before deleting.",
    };
  const remoteRev = remoteNewerFor(session, projectId);
  if (remoteRev !== null && typeof remoteRev === "object")
    return { session, action: "blocked", reason: "remote_markers_overflow", refetch: true };
  if (remoteRev !== null)
    return {
      session,
      action: "blocked",
      reason: "remote_newer",
      revision: remoteRev,
      copy: "This website changed somewhere else. Reload it before deleting, so you don't delete a newer version you haven't seen.",
    };
  // Marker overflow: a newer-head marker may have been evicted and
  // could have been this project's. Delete has no CAS to fall back
  // on, so fail closed until the caller refetches the list/heads
  // and clears the overflow (remote-markers clearMarkerOverflow).
  if (safeMarkerOverflow(session))
    return {
      session,
      action: "blocked",
      reason: "remote_markers_overflow",
      refetch: true,
      copy: "This website may have changed somewhere else. Reload the list before deleting, so you don't delete a newer version you haven't seen.",
    };
  if (choice !== "confirm_delete")
    return {
      session,
      action: "prompt",
      reason: "confirm_delete",
      choices: Object.freeze(["cancel", "confirm_delete"]),
      copy:
        open && unsaved(session)
          ? `Delete this website? It has unsaved changes (${saveLabel(field(session, "autosave").value)}) that will also be discarded on this device. This cannot be undone.`
          : "Delete this website? This cannot be undone.",
    };
  let after;
  try {
    after = withoutRemoteMarker(
      session,
      projectId,
      open ? null : a.present ? a.projectId : undefined,
    );
  } catch {
    return { session, action: "blocked", reason: "malformed" };
  }
  return {
    session: Object.freeze(open ? { ...after, autosave: null } : after),
    action: "delete",
    reason: "ok",
    projectId,
  };
}

// Rename: trimmed, non-empty, bounded; same name is a no-op, never a
// server write. Control characters are rejected, not silently kept.
export function renamePlan(session, rawArg = {}, now) {
  const arg = snap(rawArg, ["projectId", "currentName", "nextName"]);
  if (!arg) return { action: "blocked", reason: "malformed" };
  const { projectId, currentName, nextName } = arg;
  if (
    !str(projectId) ||
    typeof nextName !== "string" ||
    (currentName !== undefined && currentName !== null && typeof currentName !== "string")
  )
    return { action: "blocked", reason: "malformed" };
  if (!identityLive(session, now))
    return { action: "blocked", reason: "not_signed_in", hideDraft: true };
  const remoteRev = remoteNewerFor(session, projectId);
  if (remoteRev !== null && typeof remoteRev === "object")
    return { action: "blocked", reason: "remote_markers_overflow", refetch: true };
  if (remoteRev !== null) return { action: "blocked", reason: "remote_newer", revision: remoteRev };
  if (safeMarkerOverflow(session))
    // evicted marker may be this project's
    return { action: "blocked", reason: "remote_markers_overflow", refetch: true };
  // Store canonically (NFC) and bound by characters, not UTF-16 units,
  // so astral-plane names get the same 80-character allowance.
  const name = nextName.trim().normalize("NFC");
  if (!name) return { action: "blocked", reason: "empty_name" };
  if ([...name].length > 80) return { action: "blocked", reason: "name_too_long" };
  // Bidi overrides/isolates and direction marks can make the displayed
  // name differ from the stored one (spoofing another project's name);
  // a name of only zero-width characters displays as blank. C1 controls
  // and line/paragraph separators break the name across lines just like
  // \n; lone surrogates and noncharacters are not interchange-valid text
  // and mangle or vanish in storage/encoding.
  /* eslint-disable no-control-regex, no-misleading-character-class -- intentional control/invisible-char name guards */
  const badChar =
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufdd0-\ufdef]/;
  if (
    badChar.test(name) ||
    (typeof name.isWellFormed === "function" && !name.isWellFormed()) ||
    [...name].some((ch) => ch.codePointAt(0) % 0x10000 >= 0xfffe)
  )
    return { action: "blocked", reason: "bad_characters" };
  // Invisible-only classes beyond zero-width: invisible math operators
  // and deprecated format chars (2061-206f), Hangul fillers (115f/1160/
  // 3164/ffa0), braille blank (2800), specials (fff0-fff8), plus mark-like
  // Mongolian FVS / Khmer inherent / shorthand+Egyptian format controls —
  // the mark-like ones count toward empty but are NOT stripped from the
  // visible comparison, since they can carry meaning inside real text.
  if (
    !name
      .replace(
        /[\u200b\ufeff\u200d\u2060-\u206f\u00ad\ufe0e\ufe0f\u0300-\u036f\u034f\u180b-\u180f\u17b4\u17b5\u115f\u1160\u3164\uffa0\u2800\ufff0-\ufffc\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}\u{1bca0}-\u{1bca3}\u{13430}-\u{1343f}]/gu,
        "",
      )
      .trim()
  )
    return { action: "blocked", reason: "empty_name" };
  // Same visible name is a no-op even across NFC/NFD spelling or with
  // invisible characters wrapped around it — never a server write.
  const visible = (v) =>
    v
      .trim()
      .normalize("NFC")
      .replace(
        /[\u200b\ufeff\u200d\u2060-\u206f\u00ad\ufe0e\ufe0f\u034f\u180e\u115f\u1160\u3164\uffa0\u2800\ufff0-\ufffc\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu,
        "",
      );
  /* eslint-enable no-control-regex, no-misleading-character-class */
  if (visible(name) === visible(currentName ?? "")) return { action: "none", reason: "unchanged" };
  return { action: "rename", reason: "ok", projectId, name };
}
