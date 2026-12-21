// Task 2 — FE-3 autosave/revisions wiring prep (flag default-off).
// Debounce scheduler around FE-3 states; dispatch itself is injected
// (mount bound-session owns the wire). No auto-resend: unknown outcome
// blocks further saves until receipt check (contract M8).
import { fe3Enabled, fe3Autosave, fe3History } from "../r92-fe3.mjs";

export function createAutosaveWire({
  env = {},
  dispatch,
  makeIdempotencyKey,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
  debounceMs = 1500,
} = {}) {
  let timer = null,
    dirty = false,
    saveUnknown = false,
    conflict = false,
    inFlight = false;
  const enabled = () => fe3Enabled(env);
  function state() {
    return {
      dirty,
      saveUnknown,
      conflict,
      inFlight,
      saveState: saveUnknown
        ? "Check save status"
        : conflict
          ? "A newer version exists"
          : inFlight
            ? "Saving…"
            : dirty
              ? "Unsaved changes"
              : "Saved",
    };
  }
  return {
    state,
    edit(session = {}) {
      if (!enabled()) return { action: "blocked", reason: "flag_off" };
      const r = fe3Autosave(
        { accountBound: session.accountBound === true, saveUnknown, dirty },
        { type: "edit" },
      );
      if (r.action !== "schedule") return r;
      dirty = true;
      if (timer) clearTimer(timer);
      timer = setTimer(() => this.flush(session), debounceMs);
      return { action: "schedule", debounceMs, saveState: "Unsaved changes", dirty: true };
    },
    flush(session = {}) {
      if (timer) {
        clearTimer(timer);
        timer = null;
      }
      if (!enabled() || !dirty || inFlight) return { action: "noop", ...state() };
      const key = typeof makeIdempotencyKey === "function" ? makeIdempotencyKey() : null;
      const r = fe3Autosave(
        { accountBound: session.accountBound === true, saveUnknown, dirty },
        { type: "debounce_fired", idempotencyKey: key },
      );
      if (r.action !== "save") return r;
      if (typeof dispatch !== "function") return { action: "blocked", reason: "no_dispatch" };
      inFlight = true;
      dispatch({ idempotencyKey: key });
      return { action: "save", idempotencyKey: key, saveState: "Saving…" };
    },
    settle(result = {}) {
      inFlight = false;
      if (result.kind === "saved" && result.confirmed === true && result.revision != null) {
        dirty = false;
        saveUnknown = false;
        conflict = false;
        return { action: "saved", saveState: "Saved", dirty: false, revision: result.revision };
      }
      if (result.kind === "conflict") {
        conflict = true;
        dirty = true;
        return {
          action: "conflict",
          saveState: "A newer version exists",
          copy: "Review the newer version before saving again.",
          dirty: true,
        };
      }
      // Anything unconfirmed is unknown, never "Saved", never auto-resent.
      saveUnknown = true;
      dirty = true;
      return {
        action: "unknown",
        saveState: "Check save status",
        saveUnknown: true,
        dirty: true,
        nextStep: "receipt_check",
      };
    },
    resolveUnknown(receipt = {}) {
      if (receipt.outcome === "saved") {
        saveUnknown = false;
        dirty = false;
        return { action: "saved", saveState: "Saved", dirty: false };
      }
      if (receipt.outcome === "not_saved") {
        saveUnknown = false;
        return { action: "retry_allowed", saveState: "Not saved yet", dirty: true };
      }
      return { action: "unknown", saveState: "Check save status", saveUnknown: true, dirty: true };
    },
  };
}

// History list view: current marker + labels; restore control itself is
// task 7. Unconfirmed revisions never render (FE-3 filter kept).
export function buildHistoryView({ env = {}, revisions = [], currentRevision = null } = {}) {
  if (!fe3Enabled(env)) return { mounted: false, items: [], state: "off" };
  const h = fe3History(revisions);
  const items = h.items.map((it) => ({
    ...it,
    isCurrent: String(it.revision) === String(currentRevision),
    label: String(it.revision) === String(currentRevision) ? `${it.label} (current)` : it.label,
  }));
  return { mounted: true, items, emptyCopy: h.emptyCopy, state: items.length ? "ready" : "empty" };
}
