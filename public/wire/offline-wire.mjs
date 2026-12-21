// Task 8 — offline-retry UI prep (flag default-off).
// Known-not-sent (offline before dispatch) may schedule a retry with
// capped backoff. Unknown outcome (dispatched, ack lost) must NEVER
// redispatch the mutation — receipt check only (contract M8, no replay).
import { fe3Enabled } from "../r92-fe3.mjs";

export const MAX_RETRY_ATTEMPTS = 5;
export function retryDelayMs(attempt) {
  if (!Number.isInteger(attempt) || attempt < 0) return null;
  return Math.min(1000 * 2 ** attempt, 30000);
}

export function buildOfflineView({
  env = {},
  online = true,
  saveState = "Saved",
  outcome = "none",
  attempt = 0,
} = {}) {
  if (!fe3Enabled(env)) return { mounted: false, state: "off" };
  if (outcome === "unknown")
    return {
      mounted: true,
      state: "unknown",
      saveState: "Check save status",
      copy:
        "We lost connection while saving, so we don't know yet whether it saved. " +
        "We'll check before saving again — nothing will be overwritten.",
      action: "receipt_check",
      autoRetryAllowed: false,
      manualRetryAllowed: false,
    };
  if (!online)
    return {
      mounted: true,
      state: "offline",
      saveState,
      copy: "You're offline. Your changes stay here and will save when you reconnect.",
      action: "wait_for_connection",
      autoRetryAllowed: false,
      manualRetryAllowed: false,
    };
  if (outcome === "not_sent") {
    const delay = retryDelayMs(attempt);
    if (attempt >= MAX_RETRY_ATTEMPTS || delay === null)
      return {
        mounted: true,
        state: "retry_exhausted",
        saveState: "Not saved yet",
        copy: "Saving didn't go through. Your changes are still here — try saving again.",
        action: "manual_retry",
        autoRetryAllowed: false,
        manualRetryAllowed: true,
      };
    return {
      mounted: true,
      state: "retry_scheduled",
      saveState: "Not saved yet",
      copy: "Connection hiccup — we'll try saving again shortly. Your changes are still here.",
      action: "schedule_retry",
      delayMs: delay,
      attempt,
      autoRetryAllowed: true,
      manualRetryAllowed: true,
    };
  }
  if (outcome === "error")
    return {
      mounted: true,
      state: "error",
      saveState: "Not saved yet",
      copy: "Saving didn't go through. Your changes are still here — try saving again.",
      action: "manual_retry",
      autoRetryAllowed: false,
      manualRetryAllowed: true,
    };
  return {
    mounted: true,
    state: "online",
    saveState,
    copy: null,
    action: "none",
    autoRetryAllowed: false,
    manualRetryAllowed: false,
  };
}
