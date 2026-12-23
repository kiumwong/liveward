// #184/V0.5.9 leave-page + hide-flush + bfcache-restore guards
// (local prep, 2026-12-18 02:01 ET). Pure logic over autosave state:
// caller owns beforeunload/pagehide/visibilitychange/pageshow events
// and transport (keepalive fetch). Invariants: leaving NEVER claims
// unsaved work is saved; a hide-flush dispatches at most once per
// pending snapshot (visibilitychange + pagehide both firing is one
// flush), never duplicates an in-flight save, and never flushes a
// conflict/quarantine (those need a choice / re-sign-in, not a resend);
// a bfcache restore never assumes an in-flight save landed — it
// revalidates identity + server revision before editing resumes.
import { dispatch } from "./autosave-controller.mjs";

const int = (v) => Number.isInteger(v) && v >= 0;

// Round 48 (with conflict-resolution): throwing accessors / revoked
// proxies fail closed. Previously a throwing getter on state/opts
// crashed leaveGuard/hideFlushPlan/pageshowPlan — a crash in a
// beforeunload handler can let unsaved work leave silently, the
// exact outcome this guard exists to prevent. State and opts are
// snapshotted once through get(); unreadable reads as unknown state
// (warn / revalidate / no flush), never as saved, and snapshot-once
// closes getter TOCTOU (status flipping clean after the check).
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function snapState(state) {
  const pending = get(state, "pending");
  return {
    projectId: get(state, "projectId"),
    baseRevision: get(state, "baseRevision"),
    epoch: get(state, "epoch"),
    status: get(state, "status"),
    pending,
    pendingSnapshot: get(pending, "snapshot"),
    inFlight: get(state, "inFlight"),
  };
}
const valid = (snap) =>
  typeof snap.projectId === "string" &&
  snap.projectId.length > 0 &&
  int(snap.baseRevision) &&
  int(snap.epoch) &&
  typeof snap.status === "string" &&
  snap.pending !== UNREADABLE &&
  snap.pendingSnapshot !== UNREADABLE &&
  snap.inFlight !== UNREADABLE;

// beforeunload decision. Warn = browser shows its generic prompt;
// message is for in-app navigation copy (browsers ignore custom
// beforeunload text). Clean (or no project open) never warns —
// trapping a saved user is its own bug. Unknown status warns:
// fail safe toward keeping work, user can still leave.
export function leaveGuard(state) {
  if (!state) return Object.freeze({ warn: false, reason: "no_project", message: null });
  const snap = snapState(state);
  if (!valid(snap))
    return Object.freeze({
      warn: true,
      reason: "unknown_state",
      message: "Your changes may not be saved yet.",
    });
  const messages = {
    dirty: "You have unsaved changes.",
    saving: "Your changes are still saving.",
    conflict: "There's a save conflict to resolve — your version isn't saved yet.",
    offline: "You're offline — your changes aren't saved yet.",
    error: "Your last save didn't go through.",
    quarantined: "You're signed out — your changes aren't saved.",
  };
  if (snap.status === "clean" && !snap.pending && !snap.inFlight)
    return Object.freeze({ warn: false, reason: "saved", message: null });
  return Object.freeze({
    warn: true,
    reason: messages[snap.status] ? snap.status : "unknown_state",
    message: messages[snap.status] ?? "Your changes may not be saved yet.",
  });
}

const flushKey = (snap) =>
  `${snap.projectId}:${snap.epoch}:${snap.baseRevision}:${snap.pendingSnapshot ?? ""}`;

// pagehide / visibilitychange(hidden) flush plan. Returns the
// autosave dispatch result plus flushKey so the caller can pass it
// back as alreadyFlushedKey on the second hide event. Only
// dirty/offline/error with pending work flushes, and only online;
// epoch mismatch goes through dispatch, which quarantines with no
// send. Saving is left alone — its ack/409 is the exact outcome,
// and a duplicate send could race it.
export function hideFlushPlan(state, opts = {}) {
  const online = get(opts, "online");
  const epoch = get(opts, "epoch");
  const alreadyFlushedKey = get(opts, "alreadyFlushedKey") ?? null;
  const none = (reason) => Object.freeze({ state, action: "none", reason, flushKey: null });
  const snap = snapState(state);
  if (
    !valid(snap) ||
    typeof online !== "boolean" ||
    !int(epoch) ||
    alreadyFlushedKey === UNREADABLE
  )
    return none("malformed");
  if (snap.status === "clean") return none("saved");
  if (snap.status === "saving") return none("in_flight");
  if (snap.status === "conflict") return none("conflict_needs_choice");
  if (snap.status === "quarantined") return none("quarantined_no_resend");
  if (!["dirty", "offline", "error"].includes(snap.status) || !snap.pending)
    return none("not_dispatchable");
  if (!online) return none("offline");
  const key = flushKey(snap);
  if (alreadyFlushedKey === key) return none("duplicate_hide_event");
  const result = dispatch(state, epoch);
  return Object.freeze({ ...result, flushKey: result.action === "send" ? key : null });
}

// pageshow plan. Non-persisted = normal load, caller does its usual
// identity read + open. Persisted (bfcache restore): the page's
// memory may be stale — identity could have ended and another tab
// could have saved. Never mark anything saved, never redispatch an
// in-flight save (its outcome is unknown; revalidate first).
export function pageshowPlan(state, opts = {}) {
  const persisted = get(opts, "persisted");
  if (persisted === UNREADABLE)
    return Object.freeze({ action: "revalidate", reason: "unknown_state" });
  if (persisted !== true) return Object.freeze({ action: "normal_load", reason: "not_persisted" });
  const snap = snapState(state);
  if (!valid(snap)) return Object.freeze({ action: "revalidate", reason: "unknown_state" });
  switch (snap.status) {
    case "clean":
      return Object.freeze({ action: "revalidate", reason: "check_identity_and_head" });
    case "dirty":
    case "offline":
    case "error":
      return Object.freeze({ action: "revalidate_then_schedule", reason: snap.status });
    case "saving":
      return Object.freeze({ action: "revalidate_in_flight", reason: "outcome_unknown" });
    case "conflict":
      return Object.freeze({ action: "prompt_resolve", reason: "conflict" });
    case "quarantined":
      return Object.freeze({ action: "sign_in", reason: "quarantined_no_resend" });
    default:
      return Object.freeze({ action: "revalidate", reason: "unknown_state" });
  }
}
