// Landing composer persistence (founder decision 2026-12-27): the
// brief can be restored in this browser for up to 7 days
// (localStorage), not session-only. State older than the retention
// window, or with a missing/invalid/far-future savedAt, is removed
// on a later visit and never restored; removal is not a guaranteed
// timed deletion while the browser stays closed.
//
// Two-tab guard (#58 acceptance addition 8129616777): an older open
// tab must not restore an intentionally cleared brief or replace
// newer work from another tab. Clearing therefore writes a
// timestamped tombstone (no brief content) instead of removing the
// key, each tab tracks the savedAt and exact bytes it last wrote,
// restored, or adopted, persist() re-reads storage before writing,
// and a storage event applies the same adoption immediately.
export const LANDING_STATE_KEY = "lw-landing-state-v1";
export const LANDING_STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// Monotonic nextSavedAt can legitimately stamp a value slightly
// ahead of the wall clock (lastKnown+1 within the same millisecond,
// accumulating over rapid writes). Treating any future savedAt as
// expired made a tab's own clear tombstone unreadable to a
// same-millisecond reader, so a stale tab could resurrect the
// cleared brief. Allow a bounded future tolerance; anything further
// ahead (clock moved backwards, corrupt value) is still expired and
// never adopted. Cost: retention can extend by at most this much.
export const FUTURE_TOLERANCE_MS = 60 * 1000;

export function landingStateExpired(savedAt, nowMs) {
  return (
    !Number.isFinite(savedAt) ||
    !Number.isFinite(nowMs) ||
    savedAt > nowMs + FUTURE_TOLERANCE_MS ||
    nowMs - savedAt > LANDING_STATE_RETENTION_MS
  );
}

// Classify a raw stored value. Legacy session state (no savedAt)
// is reported separately so existing migration behaviour is kept.
export function parseStoredLandingState(raw, nowMs) {
  if (raw == null || raw === "") return { kind: "empty", savedAt: null };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid", savedAt: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { kind: "invalid", savedAt: null };
  if (!Number.isFinite(parsed.savedAt))
    return { kind: "legacy", savedAt: null, state: parsed, raw };
  if (landingStateExpired(parsed.savedAt, nowMs))
    return { kind: "expired", savedAt: parsed.savedAt, raw };
  if (parsed.cleared === true) return { kind: "cleared", savedAt: parsed.savedAt, raw };
  return { kind: "state", savedAt: parsed.savedAt, state: parsed, raw };
}

export function nextSavedAt(nowMs, lastKnownSavedAt) {
  const base = Number.isFinite(lastKnownSavedAt) ? lastKnownSavedAt + 1 : 0;
  // A non-finite clock must not produce a NaN savedAt (JSON would
  // store it as null and the value would parse as legacy, losing
  // the clear/write ordering). Fall back to the monotonic base.
  if (!Number.isFinite(nowMs)) return base;
  return Math.max(nowMs, base);
}

export function clearedTombstone(nowMs, lastKnownSavedAt) {
  return JSON.stringify({ cleared: true, savedAt: nextSavedAt(nowMs, lastKnownSavedAt) });
}

// Decide what a tab may do when it wants to persist, given the
// state currently in storage (already parsed) and what this tab
// last knew. Returns:
//  {action:"write"}                          safe to persist local
//  {action:"adopt", stored}                  newer state elsewhere;
//                                            load it, drop stale local
//  {action:"adopt-clear", stored}            cleared elsewhere;
//                                            empty composer, no write
export function decidePersist({ lastKnownSavedAt, lastKnownRaw, stored }) {
  // Only a live state or clear can win. An expired stored value
  // (including a far-future-dated one, e.g. clock moved backwards)
  // must never be adopted even when its savedAt is newer than this
  // tab last knew, or a brief past the 7-day window would
  // resurrect; the tab instead writes fresh (the integration layer
  // must only call persist on user action, never a bare pageshow
  // re-save).
  if (
    stored &&
    (stored.kind === "state" || stored.kind === "cleared") &&
    Number.isFinite(stored.savedAt) &&
    (!Number.isFinite(lastKnownSavedAt) ||
      stored.savedAt > lastKnownSavedAt ||
      // Same-millisecond cross-tab tie: monotonic savedAt is
      // per-tab, so two tabs can both write savedAt=N. If the
      // stored bytes are not the bytes this tab last wrote,
      // restored, or adopted, another tab won the tie and its
      // intent must be adopted, not silently overwritten.
      (stored.savedAt === lastKnownSavedAt &&
        typeof lastKnownRaw === "string" &&
        typeof stored.raw === "string" &&
        stored.raw !== lastKnownRaw))
  ) {
    return stored.kind === "cleared"
      ? { action: "adopt-clear", stored }
      : { action: "adopt", stored };
  }
  return { action: "write" };
}

// Same decision for a storage event (another tab already wrote).
// Identical semantics: newer-than-known wins, including clears.
export function decideStorageEvent({ lastKnownSavedAt, lastKnownRaw, stored }) {
  const decision = decidePersist({ lastKnownSavedAt, lastKnownRaw, stored });
  return decision.action === "write" ? { action: "ignore", stored } : decision;
}

// Decide which stored copy restore() should use when both durable
// (localStorage) and session (sessionStorage fallback / legacy)
// copies may exist. A session copy is written when a durable write
// failed, so it can be NEWER than the durable copy; the older
// durable copy must not win on reload. A newer clear tombstone in
// either store beats an older state in the other. Legacy session
// state (no savedAt) only wins when there is no live durable copy.
// Returns {source:"durable"|"session"|"none", stored, migrate};
// migrate means the session winner should be copied to durable
// storage (preserving its savedAt) and dropped only on success.
export function decideRestore({ durable, session }) {
  const live = (s) =>
    s && (s.kind === "state" || s.kind === "cleared") && Number.isFinite(s.savedAt);
  const dLive = live(durable);
  const sLive = live(session);
  if (dLive && sLive) {
    if (session.savedAt > durable.savedAt)
      return { source: "session", stored: session, migrate: true };
    if (
      session.savedAt === durable.savedAt &&
      typeof session.raw === "string" &&
      session.raw !== durable.raw
    )
      return { source: "session", stored: session, migrate: true };
    return { source: "durable", stored: durable, migrate: false };
  }
  if (sLive) return { source: "session", stored: session, migrate: true };
  if (dLive) return { source: "durable", stored: durable, migrate: false };
  if (session && session.kind === "legacy")
    return { source: "session", stored: session, migrate: true };
  return { source: "none", stored: null, migrate: false };
}
