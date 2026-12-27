// #184/V0.5.9 connectivity + save-retry guards (local prep, 2026-12-18 01:01 ET).
// Pure logic over autosave state: caller owns online/offline events,
// timers, and transport. Invariants: going offline never marks work
// saved and never dispatches; reconnect triggers at most one dispatch
// of the latest pending snapshot (autosave coalescing owns content);
// only offline/error outcomes retry, with capped exponential backoff;
// conflict (409), quarantine, and 401 never auto-retry — they need the
// conflict prompt / re-sign-in; a retry token is bound to project+epoch
// so a project switch or identity change makes a stale timer inert.
const int = (v) => Number.isInteger(v) && v >= 0;
const str = (v) => typeof v === "string" && v.length > 0;

export const MAX_AUTO_RETRIES = 5;
export const BASE_DELAY_MS = 1000;
export const MAX_DELAY_MS = 30000;

// Round 49: throwing accessors / revoked proxies fail closed here and
// in tab-coordination (rounds 43-48 did the other mount modules).
// Previously an evil getter on autosave/token/opts crashed the
// connectivity/retry decision — or, flipping between reads, could
// present one status/epoch to the check and another to the action.
// Every input is snapshotted once through get(); anything unreadable
// is malformed: no dispatch, no scheduled retry, no saved claim.
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function snapAutosave(autosave) {
  return {
    status: get(autosave, "status"),
    epoch: get(autosave, "epoch"),
    pending: get(autosave, "pending"),
    projectId: get(autosave, "projectId"),
    pendingUnknown: get(autosave, "pendingUnknown"),
  };
}
const unreadableSnap = (snap) => Object.values(snap).includes(UNREADABLE);

// attempt 0 = first retry. jitterMs is caller-supplied (0..base) so this
// stays deterministic/testable; out-of-range jitter is clamped, and a
// malformed attempt fails closed (null = do not schedule).
export function retryDelayMs(attempt, jitterMs = 0) {
  if (!int(attempt) || attempt >= MAX_AUTO_RETRIES) return null;
  const base = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  const jitter = Number.isFinite(jitterMs) ? Math.min(Math.max(jitterMs, 0), base) : 0;
  return base + jitter;
}

// Decide what a connectivity change means for the current autosave state.
// Returns an action for the caller; never mutates state.
export function onConnectivity(autosave, online, epoch) {
  const none = (reason) => ({ action: "none", reason });
  const a = snapAutosave(autosave);
  if (
    !autosave ||
    typeof autosave !== "object" ||
    unreadableSnap(a) ||
    typeof online !== "boolean" ||
    !int(epoch)
  )
    return none("malformed");
  if (a.status === "quarantined") return none("quarantined_no_resend");
  if (epoch !== a.epoch) return { action: "quarantine", reason: "epoch_mismatch" };
  if (!online) {
    return a.pending || a.status === "saving"
      ? { action: "hold", reason: "offline_pending", copy: "Offline — changes not saved yet" }
      : none("offline_clean");
  }
  if (a.status === "saving") return none("save_in_flight");
  if (a.status === "conflict") return { action: "prompt_resolve", reason: "conflict_unresolved" };
  if (a.status === "unknown" || a.pendingUnknown === true)
    return { action: "prompt_check", reason: "unknown_outcome_no_resend" };
  if (a.pending && ["dirty", "offline", "error"].includes(a.status))
    return { action: "dispatch", reason: "reconnected_pending" };
  return none("nothing_pending");
}

// After a settle() outcome, may the caller schedule an automatic retry?
// Only transient offline/error, bounded attempts, same project+epoch.
export function planRetry(autosave, opts = {}) {
  const none = (reason) => ({ action: "none", reason });
  const a = snapAutosave(autosave);
  const attempt = get(opts, "attempt");
  const jitterRaw = get(opts, "jitterMs");
  const jitterMs = jitterRaw === undefined ? 0 : jitterRaw;
  if (
    !autosave ||
    typeof autosave !== "object" ||
    unreadableSnap(a) ||
    attempt === UNREADABLE ||
    jitterMs === UNREADABLE ||
    !int(attempt)
  )
    return none("malformed");
  if (a.status === "quarantined") return none("quarantined_no_resend");
  if (a.status === "conflict") return { action: "prompt_resolve", reason: "conflict_no_retry" };
  if (!["offline", "error"].includes(a.status) || !a.pending) return none("not_retryable");
  const delayMs = retryDelayMs(attempt, jitterMs);
  if (delayMs === null)
    return { action: "manual_retry", reason: "attempts_exhausted", copy: "Couldn't save — retry" };
  return {
    action: "schedule_retry",
    reason: a.status,
    delayMs,
    token: Object.freeze({ projectId: a.projectId, epoch: a.epoch, attempt }),
  };
}

// A fired retry timer is honoured only if project, epoch, and pending
// work still match; anything else makes it inert — never a resend.
export function retryDue(autosave, token, online) {
  const none = (reason) => ({ action: "none", reason });
  const a = snapAutosave(autosave);
  const tokenProjectId = get(token, "projectId");
  const tokenEpoch = get(token, "epoch");
  if (
    !autosave ||
    typeof autosave !== "object" ||
    unreadableSnap(a) ||
    !token ||
    typeof token !== "object" ||
    !str(tokenProjectId) ||
    !int(tokenEpoch)
  )
    return none("malformed");
  if (tokenProjectId !== a.projectId) return none("project_switched");
  if (tokenEpoch !== a.epoch || a.status === "quarantined")
    return none("identity_changed_no_resend");
  if (online !== true) return { action: "hold", reason: "still_offline" };
  if (a.status === "conflict") return { action: "prompt_resolve", reason: "conflict_unresolved" };
  if (!a.pending || !["dirty", "offline", "error"].includes(a.status))
    return none("nothing_pending");
  return { action: "dispatch", reason: "retry_due" };
}
