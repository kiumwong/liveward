// #184/V0.5.9 workspace-session controller (local prep, 2026-12-17 21:01 ET).
// Composes identity-epoch + autosave + revisions as pure logic: no network,
// storage, timers, or secrets. Invariants: a project opens only under a
// live identity; opening/switching never silently drops unsaved work;
// sign-out is ALWAYS reachable (never trapped by an unknown save state)
// but discarding local work is an explicit, plainly-worded choice;
// identity switch/rotation/expiry quarantines the buffer with no resend.
import {
  initialState,
  acceptIdentity,
  endSession,
  mayUseBuffer,
  clearQuarantine,
} from "./identity-epoch.mjs";
import {
  initialAutosave,
  edit,
  dispatch,
  settle,
  quarantine as quarantineSave,
  saveLabel,
} from "./autosave-controller.mjs";
import { restorePlan } from "./revisions-controller.mjs";
import {
  markerRevision,
  markerOverflow,
  withRemoteMarker,
  withoutRemoteMarker,
  syncRemoteMarkers,
} from "./remote-markers.mjs";

// Project ids are canonical server tokens: whitespace anywhere (incl.
// padding) is malformed, never a distinct project or a guard bypass.
// Bounded to the marker map's key cap (remote-markers.mjs): opening a
// longer id would create a project whose remote marker can never be
// recorded, leaving edit unblocked against an unseen newer head.
const str = (v) => typeof v === "string" && v.length > 0 && v.length <= 256 && !/\s/.test(v);
const int = (v) => Number.isInteger(v) && v >= 0;
const freeze = (s) => Object.freeze(s);

// Round 45: throwing accessors / revoked proxies fail closed at the
// core session layer too (rounds 43-44 did bound-request/bound-
// session). Previously a throwing getter on session/identity/
// autosave/read/target/model/result crashed accept/open/switch/
// edit/dispatch/settle/sign-out/restore instead of refusing — a
// crash mid-settle or mid-sign-out strands the buffer with no
// quarantine/hide decision, and sign-out must never be trapped.
// Every export snapshots its inputs once through get(); an
// unreadable identity/autosave becomes a quarantined placeholder
// (never live, never dispatchable, buffer never claimed saved),
// unreadable marker state sets overflow (the established
// malformed-marker semantics), and unreadable input fields read
// as malformed. Snapshot-once also closes getter TOCTOU: the
// value checked is the value used.
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function isArr(v) {
  try {
    return Array.isArray(v);
  } catch {
    return false;
  }
}
const unreadableSnapshots = new WeakSet();
function snapIdentity(id) {
  if (!id || typeof id !== "object")
    return {
      value: freeze({
        epoch: 0,
        accountRef: null,
        keyId: null,
        expiresAt: null,
        status: "quarantined",
      }),
      bad: true,
    };
  const epoch = get(id, "epoch"),
    accountRef = get(id, "accountRef");
  const keyId = get(id, "keyId"),
    expiresAt = get(id, "expiresAt");
  const status = get(id, "status");
  if ([epoch, accountRef, keyId, expiresAt, status].includes(UNREADABLE))
    return {
      value: freeze({
        epoch: int(epoch) ? epoch : 0,
        accountRef: null,
        keyId: null,
        expiresAt: null,
        status: "quarantined",
      }),
      bad: true,
    };
  return { value: freeze({ epoch, accountRef, keyId, expiresAt, status }), bad: false };
}
function snapAutosave(a) {
  if (a === null || a === undefined) return { value: null, bad: false };
  const fields = [
    "projectId",
    "baseRevision",
    "epoch",
    "status",
    "seq",
    "inFlight",
    "pending",
    "conflictRevision",
    "lastError",
  ];
  const v = {};
  let bad = !a || typeof a !== "object";
  for (const f of fields) {
    v[f] = bad ? UNREADABLE : get(a, f);
    if (v[f] === UNREADABLE) bad = true;
  }
  const snapSlot = (slot, keys) => {
    if (slot === null || slot === undefined) return null;
    if (!slot || typeof slot !== "object") {
      bad = true;
      return null;
    }
    const o = {};
    for (const k of keys) {
      o[k] = get(slot, k);
      if (o[k] === UNREADABLE) bad = true;
    }
    return freeze(o);
  };
  const inFlight = snapSlot(v.inFlight, ["seq", "epoch", "snapshot", "baseRevision"]);
  const pending = snapSlot(v.pending, ["snapshot"]);
  if (bad)
    return {
      value: freeze({
        projectId: str(v.projectId) ? v.projectId : null,
        baseRevision: int(v.baseRevision) ? v.baseRevision : 0,
        epoch: int(v.epoch) ? v.epoch : 0,
        status: "quarantined",
        seq: int(v.seq) ? v.seq : 0,
        inFlight: null,
        pending: null,
        conflictRevision: int(v.conflictRevision) ? v.conflictRevision : null,
        lastError: null,
      }),
      bad: true,
    };
  return { value: freeze({ ...v, inFlight, pending }), bad: false };
}
const KNOWN_KEYS = new Set([
  "identity",
  "autosave",
  "remoteRevisions",
  "remoteRevision",
  "remoteMarkerOrder",
  "remoteMarkersOverflow",
  "remoteMarkersOverflowGeneration",
]);
function snapSession(session) {
  if (!session || typeof session !== "object") return session;
  const id = snapIdentity(get(session, "identity"));
  const as = snapAutosave(get(session, "autosave"));
  let bad = id.bad || as.bad;
  const out = { identity: id.value, autosave: as.value };
  // Marker state: copy readable entries; anything unreadable is
  // malformed marker state -> overflow, generation advanced.
  let markerBad = false;
  const map = get(session, "remoteRevisions");
  if (map === UNREADABLE) markerBad = true;
  else if (map !== undefined && map !== null) {
    if (typeof map !== "object" || isArr(map)) out.remoteRevisions = map;
    else {
      let keys = null;
      try {
        keys = Object.keys(map);
      } catch {
        markerBad = true;
      }
      if (keys) {
        const entries = [];
        for (const k of keys) {
          const rev = get(map, k);
          if (rev === UNREADABLE) markerBad = true;
          else entries.push([k, rev]);
        }
        out.remoteRevisions = freeze(Object.fromEntries(entries));
      }
    }
  }
  const legacy = get(session, "remoteRevision");
  if (legacy === UNREADABLE) markerBad = true;
  else if (legacy !== undefined && legacy !== null) {
    if (typeof legacy === "object") {
      const pid = get(legacy, "projectId"),
        rev = get(legacy, "revision");
      if (pid === UNREADABLE || rev === UNREADABLE) markerBad = true;
      else out.remoteRevision = freeze({ projectId: pid, revision: rev });
    } else out.remoteRevision = legacy;
  }
  const order = get(session, "remoteMarkerOrder");
  if (order === UNREADABLE) markerBad = true;
  else if (order !== undefined && order !== null) {
    if (isArr(order)) {
      const copy = [];
      const len = get(order, "length");
      if (!int(len)) markerBad = true;
      else
        for (let i = 0; i < len; i++) {
          const pid = get(order, i);
          if (pid === UNREADABLE) markerBad = true;
          else copy.push(pid);
        }
      if (!markerBad) out.remoteMarkerOrder = freeze(copy);
    } else out.remoteMarkerOrder = order;
  }
  const overflow = get(session, "remoteMarkersOverflow");
  if (overflow === UNREADABLE) markerBad = true;
  else if (overflow !== undefined) out.remoteMarkersOverflow = overflow;
  const generation = get(session, "remoteMarkersOverflowGeneration");
  if (generation === UNREADABLE) markerBad = true;
  else if (generation !== undefined) out.remoteMarkersOverflowGeneration = generation;
  if (markerBad) {
    out.remoteMarkersOverflow = true;
    out.remoteMarkersOverflowGeneration = (int(generation) ? generation : 0) + 1;
  }
  // Preserve readable extra fields; unreadable extras are dropped,
  // never a reason to quarantine identity/buffer by themselves.
  let keys = null;
  try {
    keys = Object.keys(session);
  } catch {
    bad = true;
  }
  if (keys)
    for (const k of keys) {
      if (KNOWN_KEYS.has(k)) continue;
      const v = get(session, k);
      if (v !== UNREADABLE) out[k] = v;
    }
  const snap = freeze(out);
  if (bad) unreadableSnapshots.add(snap);
  return snap;
}
function snapFields(obj, fields) {
  if (!obj || typeof obj !== "object" || isArr(obj)) return null;
  const o = {};
  for (const f of fields) {
    const v = get(obj, f);
    o[f] = v === UNREADABLE ? null : v;
  }
  return freeze(o);
}

export function createSession() {
  return freeze({ identity: initialState(), autosave: null });
}

const identityLive = (session, now) =>
  session?.identity?.status === "active" &&
  Number.isFinite(now) &&
  Number.isFinite(session.identity.expiresAt) &&
  session.identity.expiresAt > now;

// Accept an identity read. Same account+key renewal revalidates the open
// buffer onto the new epoch (an in-flight save keeps its dispatch epoch,
// so its ack still settles exactly; the NEXT dispatch uses the new epoch).
// Account switch / key rotation / expiry quarantines and drops the buffer:
// explicit re-open under the new identity is the only way back.
export function acceptIdentityRead(session, read, now) {
  if (!session || typeof session !== "object")
    return { session: createSession(), accepted: false, reason: "bad_state", hideDraft: true };
  session = snapSession(session);
  const wasUnreadable = unreadableSnapshots.has(session);
  read = snapFields(read, ["epoch", "accountRef", "keyId", "expiresAt"]);
  // Bound/normalize markers on every identity transition (expiry,
  // renewal, switch, rejected read): a crafted/restored oversized
  // map must not ride through identity changes unbounded and
  // unflagged. The buffer's project is protected from eviction,
  // overflow/generation are set/carried, markers otherwise stand.
  const base = syncRemoteMarkers(session);
  const r = acceptIdentity(session.identity, read, now);
  if (!r.accepted) {
    const drop = r.hideDraft && base.autosave;
    return {
      session: freeze({
        ...base,
        identity: r.state,
        autosave: drop ? quarantineSave(base.autosave).state : base.autosave,
      }),
      accepted: false,
      reason: r.reason,
      hideDraft: r.hideDraft,
    };
  }
  if (r.quarantineBuffers || wasUnreadable) {
    return {
      session: freeze({
        ...base,
        identity: r.state,
        autosave: base.autosave ? quarantineSave(base.autosave).state : null,
      }),
      accepted: true,
      reason: r.reason,
      hideDraft: true,
      quarantineBuffers: true,
    };
  }
  const autosave =
    base.autosave && base.autosave.status !== "quarantined"
      ? freeze({ ...base.autosave, epoch: r.state.epoch })
      : base.autosave;
  return {
    session: freeze({ ...base, identity: r.state, autosave }),
    accepted: true,
    reason: "ok",
    hideDraft: false,
  };
}

// After quarantine buffers are dropped, clear to active so a fresh explicit
// open can proceed. Never resurrects the old buffer.
export function acknowledgeQuarantine(session) {
  if (!session || typeof session !== "object") return createSession();
  const original = session;
  session = snapSession(session);
  // Only a quarantined identity/buffer may be acknowledged away. A stale
  // ack landing on a live session must never silently discard unsaved
  // work; the remote marker survives too, so re-open below it stays
  // blocked until the newer head is actually loaded.
  if (session.identity?.status !== "quarantined" && session.autosave?.status !== "quarantined")
    return original;
  // An unreadable session acknowledges to a fresh signed-out
  // session (markers preserved), never a manufactured active
  // identity from placeholder fields.
  if (unreadableSnapshots.has(session)) {
    const base = syncRemoteMarkers(session, null);
    const markers = { ...base };
    delete markers.identity;
    delete markers.autosave;
    return freeze({ identity: initialState(), autosave: null, ...markers });
  }
  // Normalize BEFORE dropping the buffer, so the quarantined
  // project's marker is protected from eviction during bounding.
  const base = syncRemoteMarkers(session);
  return freeze({ ...base, identity: clearQuarantine(session.identity), autosave: null });
}

const unsaved = (a) => a && a.status !== "clean";

// Open a project. Same project re-open returns the existing buffer
// untouched (Back/Forward must not reset dirty work). A different project
// while unsaved is blocked — switchProject with an explicit choice is the
// only path. Malformed input and dead identity fail closed.
export function openProject(session, target, now) {
  session = snapSession(session);
  const { projectId, baseRevision } = snapFields(target, ["projectId", "baseRevision"]) ?? {};
  if (!session || typeof session !== "object" || !str(projectId) || !int(baseRevision))
    return { session, action: "blocked", reason: "malformed" };
  if (!identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in", hideDraft: true };
  // Bound markers first, protecting both the open buffer's and the
  // target project's markers from eviction during normalization,
  // so no return path (already_open/blocked/opened) carries a
  // crafted oversized map forward.
  const base = syncRemoteMarkers(session, projectId);
  if (base.autosave?.projectId === projectId && base.autosave.status !== "quarantined") {
    // Re-open carrying a newer server base: clean buffer advances to it
    // (content reloaded by caller); unsaved buffer is blocked with the
    // marker recorded, never silently edited against the stale base.
    if (baseRevision > base.autosave.baseRevision) {
      if (base.autosave.status === "clean") {
        const marker = markerRevision(base, projectId);
        const next =
          marker !== null && baseRevision >= marker ? withoutRemoteMarker(base, projectId) : base;
        return {
          session: freeze({ ...next, autosave: freeze({ ...base.autosave, baseRevision }) }),
          action: "reloaded",
          reason: "newer_base",
          revision: baseRevision,
        };
      }
      // Marker is monotonic: a re-open base below an already-known newer
      // remote head must not downgrade it (a later reload/ack at the
      // lower revision would then unblock editing against a stale base).
      const known = Math.max(baseRevision, markerRevision(base, projectId) ?? 0);
      return {
        session: freeze(withRemoteMarker(base, projectId, known)),
        action: "blocked",
        reason: "remote_newer",
        revision: known,
      };
    }
    return { session: freeze(base), action: "already_open", reason: "same_project" };
  }
  if (unsaved(base.autosave))
    return {
      session: freeze(base),
      action: "blocked",
      reason: "unsaved_changes",
      saveLabel: saveLabel(base.autosave),
    };
  const autosave = initialAutosave({ projectId, baseRevision, epoch: base.identity.epoch });
  if (!autosave) return { session: freeze(base), action: "blocked", reason: "malformed" };
  // This project's marker at/below the revision just opened is already
  // satisfied; a newer one stays and keeps editing blocked. Other
  // projects' markers are untouched either way (per-project map).
  const marker = markerRevision(base, projectId);
  const next =
    marker !== null && baseRevision >= marker
      ? withoutRemoteMarker(base, projectId, projectId)
      : base;
  return { session: freeze({ ...next, autosave }), action: "opened", reason: "ok" };
}

// Switch projects: clean switches freely; unsaved needs the explicit
// "discard_local" choice. No default, junk choice changes nothing.
export function switchProject(session, target, now, choice) {
  session = snapSession(session);
  target = snapFields(target, ["projectId", "baseRevision"]);
  // Validate the destination before any discard: discarding local work
  // for a malformed target or dead identity loses it for nothing.
  if (!session || !str(target?.projectId) || !int(target?.baseRevision))
    return { session, action: "blocked", reason: "malformed" };
  if (!identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in", hideDraft: true };
  if (unsaved(session?.autosave) && session.autosave.projectId !== target?.projectId) {
    if (choice !== "discard_local")
      return {
        session,
        action: "prompt",
        reason: "unsaved_changes",
        choices: Object.freeze(["stay", "discard_local"]),
        copy: `You have unsaved changes (${saveLabel(session.autosave)}). Switching projects discards them on this device.`,
      };
    const discardedId = session.autosave.projectId;
    const kept = withoutRemoteMarker(session, discardedId, null);
    session = freeze({ ...kept, autosave: null });
  }
  return openProject(session, target, now);
}

const remotePending = (session) => markerRevision(session, session?.autosave?.projectId) !== null;
export function editProject(session, snapshot) {
  session = snapSession(session);
  if (!session?.autosave) return { session, action: "none", reason: "no_project" };
  const base = syncRemoteMarkers(session); // bound crafted maps; open marker protected
  if (remotePending(base))
    return {
      session: freeze(base),
      action: "none",
      reason: "remote_newer",
      revision: markerRevision(base, base.autosave.projectId),
    };
  const r = edit(base.autosave, snapshot);
  return { session: freeze({ ...base, autosave: r.state }), action: r.action, reason: r.reason };
}

// Dispatch only if the buffer still belongs to the live identity epoch.
export function dispatchSave(session, now) {
  session = snapSession(session);
  if (!session?.autosave) return { session, action: "none", reason: "no_project" };
  const base = syncRemoteMarkers(session); // bound crafted maps; open marker protected
  if (remotePending(base))
    return {
      session: freeze(base),
      action: "none",
      reason: "remote_newer",
      revision: markerRevision(base, base.autosave.projectId),
      autoResend: false,
    };
  const gate = mayUseBuffer(
    base.identity,
    {
      epoch: base.autosave.epoch,
      accountRef: base.identity.accountRef,
      keyId: base.identity.keyId,
    },
    now,
  );
  if (!gate.allowed) {
    return {
      session: freeze({ ...base, autosave: quarantineSave(base.autosave).state }),
      action: "quarantine",
      reason: gate.reason,
      hideDraft: true,
      autoResend: false,
    };
  }
  const r = dispatch(base.autosave, base.identity.epoch);
  return {
    session: freeze({ ...base, autosave: r.state }),
    action: r.action,
    reason: r.reason,
    request: r.request,
  };
}

export function settleSave(session, result) {
  session = snapSession(session);
  result = snapFields(result, ["kind", "revision", "seq", "epoch"]);
  if (!session?.autosave) return { session, action: "none", reason: "no_project" };
  const r = settle(session.autosave, result);
  if (r.reason === "unauthorized") {
    // Bound markers on the identity-end path too; they survive
    // revocation (re-login below a known head stays blocked).
    const base = syncRemoteMarkers(session);
    return {
      session: freeze({
        ...base,
        identity: endSession(session.identity, "revoked"),
        autosave: r.state,
      }),
      action: "quarantine",
      reason: "unauthorized",
      hideDraft: true,
      autoResend: false,
    };
  }
  // An ack at/above the known remote head satisfies the marker; an ack
  // below it keeps editing/announcing blocked until reload.
  const marker = markerRevision(session, session.autosave.projectId);
  const clear =
    r.reason === "saved" &&
    result?.kind === "saved" &&
    int(result.revision) &&
    marker !== null &&
    result.revision >= marker;
  const next = clear
    ? withoutRemoteMarker(session, session.autosave.projectId)
    : syncRemoteMarkers(session);
  return { session: freeze({ ...next, autosave: r.state }), action: r.action, reason: r.reason };
}

// Safe sign-out (Dot's PRD point): always reachable, even when the save
// outcome is unknown. Clean signs out at once; anything else prompts with
// honest copy — a save in flight is "may or may not have saved", never
// "Saved" — and only the explicit discard choice signs out.
export function signOutPlan(session) {
  session = snapSession(session);
  if (!session || typeof session !== "object" || !unsaved(session.autosave))
    return { action: "sign_out", reason: "clean", copy: "Sign out?" };
  const saving = session.autosave.status === "saving";
  return {
    action: "prompt",
    reason: session.autosave.status,
    choices: Object.freeze(["stay", "sign_out_discard_local"]),
    copy: saving
      ? "A save is still in flight, so it may or may not have saved. Signing out now discards anything not saved on this device."
      : `You have unsaved changes (${saveLabel(session.autosave)}). Signing out discards them on this device.`,
  };
}

export function confirmSignOut(session, choice) {
  session = snapSession(session);
  const plan = signOutPlan(session);
  // An explicit "stay" (or junk choice) never signs out, even when clean:
  // only no choice (the clean confirm) or the discard token proceeds.
  if (choice === "stay") return { session, action: "none", reason: "stayed" };
  if (plan.action === "prompt" && choice !== "sign_out_discard_local")
    return { session, action: "none", reason: "unknown_choice" };
  if (
    plan.action !== "prompt" &&
    choice !== undefined &&
    choice !== null &&
    choice !== "sign_out_discard_local"
  )
    return { session, action: "none", reason: "unknown_choice" };
  // Preserve every project's remote marker across local sign-out, as
  // remote sign-out, 401, and quarantine-ack already do: re-login +
  // re-open below a known newer head must stay blocked until loaded.
  const kept = session ? syncRemoteMarkers(session, null) : {};
  const markers = {};
  if (kept.remoteRevisions) markers.remoteRevisions = kept.remoteRevisions;
  if (kept.remoteRevision) markers.remoteRevision = kept.remoteRevision;
  if (kept.remoteMarkerOrder) markers.remoteMarkerOrder = kept.remoteMarkerOrder;
  if (kept.remoteMarkersOverflow) markers.remoteMarkersOverflow = true;
  if (kept.remoteMarkersOverflowGeneration)
    markers.remoteMarkersOverflowGeneration = kept.remoteMarkersOverflowGeneration;
  return {
    session: freeze({
      identity: endSession(session?.identity, "signed_out"),
      autosave: null,
      ...markers,
    }),
    action: "signed_out",
    reason: plan.reason,
    hideDraft: true,
    autoResend: false,
  };
}

function snapModel(model) {
  if (!model || typeof model !== "object" || isArr(model)) return null;
  const projectId = get(model, "projectId");
  const headRevision = get(model, "headRevision");
  const rows = get(model, "rows");
  // Preserve restorePlan's malformed/not_found distinction: junk
  // shape passes through as junk (never readable-as-valid), only
  // throwing accessors are neutralized to null fields.
  let snappedRows = rows === UNREADABLE ? null : rows;
  if (isArr(rows)) {
    snappedRows = [];
    const len = get(rows, "length");
    if (!int(len)) snappedRows = null;
    else
      for (let i = 0; i < len; i++) {
        const row = get(rows, i);
        if (!row || typeof row !== "object" || row === UNREADABLE) {
          snappedRows.push(freeze({ revision: null, isCurrent: null }));
          continue;
        }
        const revision = get(row, "revision");
        const isCurrent = get(row, "isCurrent");
        snappedRows.push(
          freeze({
            revision: revision === UNREADABLE ? null : revision,
            isCurrent: isCurrent === UNREADABLE ? null : isCurrent,
          }),
        );
      }
    if (snappedRows) snappedRows = freeze(snappedRows);
  }
  return freeze({
    projectId: projectId === UNREADABLE ? null : projectId,
    headRevision: headRevision === UNREADABLE ? null : headRevision,
    rows: snappedRows,
  });
}

// Restore gate composed with identity + project binding. A model for a
// different project is indistinguishable from missing (no existence leak).
export function planRestore(session, model, options, now) {
  session = snapSession(session);
  const { sourceRevision, liveHead } = snapFields(options, ["sourceRevision", "liveHead"]) ?? {};
  model = snapModel(model);
  if (!identityLive(session, now))
    return { action: "blocked", reason: "not_signed_in", hideDraft: true };
  if (!session.autosave || !model || model.projectId !== session.autosave.projectId)
    return { action: "blocked", reason: "not_found" };
  // Known newer remote revision: the list/head is stale by definition;
  // reload first instead of CASing a restore against the old head.
  const marker = markerRevision(session, session.autosave.projectId);
  if (marker !== null) return { action: "blocked", reason: "remote_newer", revision: marker };
  // Overflow: an evicted marker may mean liveHead is already stale;
  // restoring over an unseen newer head is exactly what the marker
  // guard exists to prevent, so fail closed until a refetch.
  if (markerOverflow(session))
    return { action: "blocked", reason: "remote_markers_overflow", refetch: true };
  // The session's own known base is a floor/ceiling on liveHead: a list
  // fetched before our own save acked (base > liveHead) is stale even
  // though caller-supplied liveHead matches the list, and a buffer
  // behind liveHead is viewing an older revision than the head a
  // restore would CAS against. Both fail closed until a refetch/reload
  // instead of minting a restore with wrong confirm copy.
  const base = session.autosave.baseRevision;
  if (Number.isInteger(base) && Number.isInteger(liveHead) && base > liveHead)
    return { action: "blocked", reason: "stale_list_refetch", refetch: true };
  // Buffer behind a list that is itself current (liveHead == list head):
  // remote_newer. A list behind liveHead stays stale_list_refetch via
  // restorePlan (round-56 pinned precedence).
  if (
    Number.isInteger(base) &&
    Number.isInteger(liveHead) &&
    base < liveHead &&
    model.headRevision === liveHead
  )
    return { action: "blocked", reason: "remote_newer", revision: liveHead };
  return restorePlan(model, { sourceRevision, liveHead, autosaveStatus: session.autosave.status });
}

// Receipt-confirmed rebase (local prep Dec 21, Dot 9d5dfec7 follow-up):
// original-receipt Check proved the lost-ack save landed at `revision`.
// Only from error/offline (unstuck unknown) or dirty-with-newer-edits
// (edit() moves error -> dirty), exact project+seq, live identity,
// revision > base. Receipt epoch is the DISPATCH epoch: identity
// refresh rebases the buffer epoch forward, so receipt epoch may be
// older than the buffer epoch (never newer); accountRef, when given,
// must match the live identity. Newer edits stay dirty at new base;
// otherwise clean. Anything else changes nothing. Needs Dot/ChatGPT
// review before any push; canonical client may supersede this.
export function receiptRebase(session, receipt, now) {
  session = snapSession(session);
  const r =
    snapFields(receipt, ["projectId", "seq", "epoch", "revision", "hasNewerEdits", "accountRef"]) ??
    {};
  if (!session || typeof session !== "object" || !identityLive(session, now))
    return { session, action: "blocked", reason: "not_signed_in" };
  const a = session.autosave;
  const statusOk =
    a &&
    (a.status === "error" ||
      a.status === "offline" ||
      (a.status === "dirty" && r.hasNewerEdits === true));
  if (!a || a.projectId !== r.projectId || !statusOk)
    return { session: freeze(session), action: "blocked", reason: "no_unknown_buffer" };
  if (
    !int(r.seq) ||
    r.seq !== a.seq ||
    !int(r.epoch) ||
    r.epoch < 1 ||
    r.epoch > a.epoch ||
    (r.accountRef !== undefined && r.accountRef !== session.identity?.accountRef) ||
    !int(r.revision) ||
    r.revision <= a.baseRevision
  )
    return { session: freeze(session), action: "blocked", reason: "receipt_mismatch" };
  const autosave = freeze({
    ...a,
    baseRevision: r.revision,
    inFlight: null,
    lastError: null,
    conflictRevision: null,
    status: r.hasNewerEdits === true ? "dirty" : "clean",
    pending: r.hasNewerEdits === true ? a.pending : null,
  });
  const next = withoutRemoteMarker(session, r.projectId, r.projectId);
  return {
    session: freeze({ ...next, autosave }),
    action: "rebased",
    reason: "receipt_saved",
    revision: r.revision,
  };
}
