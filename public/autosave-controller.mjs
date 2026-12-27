// #184/V0.5.9 dashboard-autosave controller (local prep, 2026-12-17 19:01 ET).
// Pure logic only: no network, storage, timers, or secrets. Caller owns
// debounce + transport and must pass the identity-epoch guard
// (identity-epoch.mjs mayUseBuffer) before dispatching any save.
// Invariants: one save in flight; edits during a save coalesce to the
// latest snapshot; acks apply only to the exact seq+epoch dispatched;
// 409 conflict preserves local work and never auto-overwrites; identity
// end/switch quarantines queued work with NO auto-resend.
//
// Round 46: throwing accessors / revoked proxies fail closed at the
// autosave layer too (rounds 43-45 did bound-request/bound-session/
// workspace-session). Previously a throwing getter on state/pending/
// inFlight/result crashed edit/dispatch/settle/resolve/quarantine/
// saveLabel instead of refusing — a crash mid-settle strands the
// buffer with no quarantine decision, and direct callers (bound-
// session, tab-coordination, conflict-resolution, leave-guard) had
// no snapshot layer of their own. Every export snapshots its inputs
// once through get(); an unreadable state becomes the same
// quarantined placeholder workspace-session uses (never live, never
// dispatchable, never claimed saved, pending/in-flight dropped),
// unreadable result fields read as malformed, and snapshot-once
// closes getter TOCTOU: the value checked is the value used.
const int = (v) => Number.isInteger(v) && v >= 0;
const str = (v) => typeof v === "string" && v.length > 0;
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
const FIELDS = [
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
// Snapshot a state once. Returns { state, bad }: bad means some known
// field/slot was unreadable and state is the quarantined placeholder.
// Readable extra fields are preserved; unreadable extras are dropped,
// never a reason to quarantine by themselves.
function snapState(state) {
  if (!state || typeof state !== "object") return { state, bad: false, identity: state };
  const v = {};
  let bad = false;
  // Accessor fields can change/throw on a later read, so a no-change
  // result must hand back the snapshot, not the original. Plain
  // data-property states keep identity on no-change paths.
  let accessor = false;
  const hasAccessor = (obj, k) => {
    try {
      let o = obj;
      while (o) {
        const d = Object.getOwnPropertyDescriptor(o, k);
        if (d) return typeof d.get === "function";
        o = Object.getPrototypeOf(o);
      }
    } catch {
      return true;
    }
    return false;
  };
  for (const f of FIELDS) {
    v[f] = get(state, f);
    if (v[f] === UNREADABLE) bad = true;
    if (hasAccessor(state, f)) accessor = true;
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
      if (hasAccessor(slot, k)) accessor = true;
    }
    return Object.freeze(o);
  };
  const inFlight = snapSlot(v.inFlight, ["seq", "epoch", "snapshot", "baseRevision"]);
  const pending = snapSlot(v.pending, ["snapshot"]);
  if (bad) {
    const placeholder = Object.freeze({
      projectId: str(v.projectId) ? v.projectId : null,
      baseRevision: int(v.baseRevision) ? v.baseRevision : 0,
      epoch: int(v.epoch) ? v.epoch : 0,
      status: "quarantined",
      seq: int(v.seq) ? v.seq : 0,
      inFlight: null,
      pending: null,
      conflictRevision: int(v.conflictRevision) ? v.conflictRevision : null,
      lastError: null,
    });
    return { bad: true, state: placeholder, identity: placeholder };
  }
  const out = { ...v, inFlight, pending };
  let keys = null;
  try {
    keys = Object.keys(state);
  } catch {
    keys = null;
  }
  if (keys)
    for (const k of keys) {
      if (FIELDS.includes(k)) continue;
      const extra = get(state, k);
      if (extra !== UNREADABLE) out[k] = extra;
    }
  const snap = Object.freeze(out);
  return { state: snap, bad: false, identity: accessor ? snap : state };
}

// status: clean|dirty|saving|conflict|offline|error|quarantined
export function initialAutosave(input = {}) {
  const projectId = get(input, "projectId");
  const baseRevision = get(input, "baseRevision");
  const epoch = get(input, "epoch");
  if (!str(projectId) || !int(baseRevision) || !int(epoch)) return null; // fail closed
  return Object.freeze({
    projectId,
    baseRevision,
    epoch,
    status: "clean",
    seq: 0,
    inFlight: null,
    pending: null,
    conflictRevision: null,
    lastError: null,
  });
}

const bad = (state, reason) => ({ state, action: "none", reason });

// Record a local edit. snapshot is an opaque caller-owned token (e.g. hash);
// content itself never enters this controller.
export function edit(rawState, snapshot) {
  const { state, bad: unreadable, identity } = snapState(rawState);
  if (!state || typeof state !== "object" || !str(snapshot)) return bad(identity, "malformed");
  if (unreadable) return bad(state, "unreadable");
  if (state.status === "quarantined") return bad(identity, "quarantined");
  if (state.status === "conflict") return bad(identity, "conflict_unresolved"); // resolve first, no silent stack
  const pending = Object.freeze({ snapshot });
  if (state.status === "saving")
    return {
      state: Object.freeze({ ...state, pending }),
      action: "coalesced",
      reason: "in_flight",
    };
  return {
    state: Object.freeze({ ...state, status: "dirty", pending }),
    action: "schedule",
    reason: "dirty",
  };
}

// Dispatch the pending snapshot. Caller must have passed the epoch guard;
// epoch here must still match the epoch the buffer was opened under.
export function dispatch(rawState, epoch) {
  const { state, bad: unreadable, identity } = snapState(rawState);
  if (!state || typeof state !== "object" || !int(epoch)) return bad(identity, "malformed");
  if (unreadable) return { state, action: "quarantine", reason: "unreadable" };
  if (state.status === "quarantined") return bad(identity, "quarantined_no_resend");
  if (epoch !== state.epoch) {
    // Drop pending too, like quarantine()/401: quarantined work is never
    // retained in a dispatchable (or resurrectable) form.
    return {
      state: Object.freeze({ ...state, status: "quarantined", inFlight: null, pending: null }),
      action: "quarantine",
      reason: "epoch_mismatch",
    };
  }
  if (state.status !== "dirty" && state.status !== "offline" && state.status !== "error")
    return bad(identity, "not_dispatchable");
  if (!state.pending || !str(state.pending.snapshot)) return bad(identity, "nothing_pending");
  const seq = state.seq + 1;
  const inFlight = Object.freeze({
    seq,
    epoch,
    snapshot: state.pending.snapshot,
    baseRevision: state.baseRevision,
  });
  return {
    state: Object.freeze({
      ...state,
      status: "saving",
      seq,
      inFlight,
      pending: null,
      lastError: null,
    }),
    action: "send",
    reason: "ok",
    request: Object.freeze({
      projectId: state.projectId,
      baseRevision: state.baseRevision,
      seq,
      snapshot: inFlight.snapshot,
    }),
  };
}

// Apply a transport result. Stale acks (wrong seq/epoch, or after
// quarantine) are ignored — they must not mark newer work saved.
export function settle(rawState, rawResult) {
  const { state, bad: unreadable, identity } = snapState(rawState);
  if (!state || typeof state !== "object" || !rawResult || typeof rawResult !== "object")
    return bad(identity, "malformed");
  if (unreadable) return bad(state, "unreadable"); // never marks saved
  const result = {
    kind: get(rawResult, "kind"),
    seq: get(rawResult, "seq"),
    epoch: get(rawResult, "epoch"),
    revision: get(rawResult, "revision"),
  };
  if (Object.values(result).includes(UNREADABLE)) return bad(identity, "malformed");
  if (state.status === "quarantined") return bad(identity, "quarantined_ack_ignored");
  if (!state.inFlight || result.seq !== state.inFlight.seq || result.epoch !== state.inFlight.epoch)
    return bad(identity, "stale_ack");
  const done = { ...state, inFlight: null };
  if (result.kind === "saved") {
    if (!int(result.revision) || result.revision <= state.baseRevision)
      return bad(identity, "bad_revision_ack");
    const next = {
      ...done,
      baseRevision: result.revision,
      status: state.pending ? "dirty" : "clean",
      lastError: null,
    };
    return {
      state: Object.freeze(next),
      action: state.pending ? "schedule" : "none",
      reason: "saved",
    };
  }
  if (result.kind === "conflict") {
    // 409: server moved; keep local snapshot, never retry-overwrite
    if (!int(result.revision) || result.revision <= state.baseRevision)
      return bad(identity, "bad_conflict_ack");
    const pending = state.pending ?? Object.freeze({ snapshot: state.inFlight.snapshot });
    return {
      state: Object.freeze({
        ...done,
        status: "conflict",
        pending,
        conflictRevision: result.revision,
      }),
      action: "prompt_resolve",
      reason: "conflict",
    };
  }
  if (result.kind === "offline" || result.kind === "error") {
    // Restore the dispatched snapshot unless a newer edit already coalesced.
    const pending = state.pending ?? Object.freeze({ snapshot: state.inFlight.snapshot });
    return {
      state: Object.freeze({ ...done, status: result.kind, pending, lastError: result.kind }),
      action: "await_retry",
      reason: result.kind,
    };
  }
  if (result.kind === "unauthorized") {
    // 401/session ended: quarantine, no auto-resend
    return {
      state: Object.freeze({ ...done, status: "quarantined", pending: null }),
      action: "quarantine",
      reason: "unauthorized",
    };
  }
  return bad(identity, "unknown_result");
}

// Explicit conflict resolution only. "keep_mine" rebases onto the server
// revision for a fresh CAS dispatch; "take_server" drops local pending.
// No default: an unrecognised choice changes nothing.
export function resolveConflict(rawState, choice) {
  const { state, bad: unreadable, identity } = snapState(rawState);
  if (!state || typeof state !== "object") return bad(identity, "not_conflict");
  if (unreadable) return bad(state, "unreadable");
  if (state.status !== "conflict") return bad(identity, "not_conflict");
  if (choice === "keep_mine")
    return {
      state: Object.freeze({
        ...state,
        status: "dirty",
        baseRevision: state.conflictRevision,
        conflictRevision: null,
      }),
      action: "schedule",
      reason: "keep_mine",
    };
  if (choice === "take_server")
    return {
      state: Object.freeze({
        ...state,
        status: "clean",
        baseRevision: state.conflictRevision,
        conflictRevision: null,
        pending: null,
      }),
      action: "reload",
      reason: "take_server",
    };
  return bad(identity, "unknown_choice");
}

// Identity ended/switched/rotated: quarantine immediately. Pending and
// in-flight work is dropped from the dispatchable set; recovery is an
// explicit re-open under the new identity, never a resend.
export function quarantine(rawState) {
  const { state, bad: unreadable, identity } = snapState(rawState);
  if (!state || typeof state !== "object") return bad(identity, "malformed");
  if (unreadable) return { state, action: "quarantine", reason: "unreadable" };
  return {
    state: Object.freeze({ ...state, status: "quarantined", inFlight: null, pending: null }),
    action: "quarantine",
    reason: "identity_change",
  };
}

// User-visible save label; never claims "Saved" while dirty/in flight.
export function saveLabel(rawState) {
  if (!rawState || typeof rawState !== "object") return "Save unavailable";
  const { state } = snapState(rawState);
  return (
    {
      clean: "Saved",
      dirty: "Unsaved changes",
      saving: "Saving…",
      conflict: "Save conflict — choose which version to keep",
      offline: "Offline — changes not saved yet",
      error: "Couldn't save — retry",
      quarantined: "Signed out — changes not saved",
    }[state.status] ?? "Save unavailable"
  );
}
