// R9.2 FE-4 quota display (flag-off, fixtures only). Copy is
// Founder confirmed #58 free 5/day Dec 19 23:02 ET; numbers are
// never invented — unknown quota shows no count and blocks nothing
// by itself (server admission remains authoritative).
export function fe4Enabled(env = {}) {
  return env?.R92_FE4_ENABLED === "true" && env?.R92_FE1_ENABLED === "true";
}
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
export function fe4Quota(state = {}) {
  const personal = num(state.personalRemaining),
    shared = num(state.sharedRemaining),
    guest = num(state.guestRemaining);
  const reset = typeof state.resetAtUtc === "string" && state.resetAtUtc ? state.resetAtUtc : null;
  if (state.known !== true || personal === null || shared === null)
    return {
      known: false,
      copy: "We'll confirm today's remaining generations before you generate.",
      personalRemaining: null,
      sharedRemaining: null,
      resetAtUtc: null,
      canGenerate: null,
    };
  const effective = Math.min(personal, shared);
  const limitedBy = effective === 0 ? (personal === 0 ? "personal" : "shared") : null;
  return {
    known: true,
    personalRemaining: personal,
    sharedRemaining: shared,
    guestRemaining: guest,
    resetAtUtc: reset,
    effectiveRemaining: effective,
    limitedBy,
    canGenerate: effective > 0,
    copy:
      effective === 0
        ? limitedBy === "personal"
          ? "You've used today's generations."
          : "Today's shared generation pool is full."
        : `${effective} generation${effective === 1 ? "" : "s"} left today.`,
    resetCopy: formatResetLocal(reset),
    failedCountsCopy: "A generation that fails still counts toward today.",
    copyStatus: "confirmed_58_free5",
  };
}

// Founder rule (2026-12-24): exact local reset time; the raw
// resetAtUtc timestamp is never rendered. Invalid instants claim
// nothing rather than echoing the input.
function formatResetLocal(reset) {
  if (!reset) return null;
  const parsed = Date.parse(reset);
  if (!Number.isFinite(parsed)) return null;
  try {
    const when = new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(parsed));
    return parsed % 86_400_000 === 0 ? `Resets ${when} (midnight UTC).` : `Resets ${when}.`;
  } catch {
    return parsed % 86_400_000 === 0 ? "Resets at midnight UTC." : null;
  }
}
export function fe4GuestQuota(state = {}) {
  const guest = num(state.guestRemaining);
  if (state.guestAdmission !== "confirmed" || guest === null)
    return {
      known: false,
      canGenerate: null,
      copy:
        state.guestAdmission === "unavailable"
          ? "Guest previews aren't available right now — sign in to continue."
          : state.guestAdmission === "exhausted" || guest === 0
            ? "Guest previews are full today — sign in to continue."
            : null,
    };
  return {
    known: true,
    guestRemaining: guest,
    canGenerate: guest > 0,
    copy:
      guest > 0
        ? "Guest preview available today."
        : "Guest previews are full today — sign in to continue.",
  };
}
// Stale quota must not be shown as current: if observedAt is older
// than maxAgeMs or reset already passed, treat as unknown.
export function fe4QuotaFresh(state = {}, nowMs = Date.now(), maxAgeMs = 60000) {
  const observed =
    typeof state.observedAtMs === "number" && Number.isFinite(state.observedAtMs)
      ? state.observedAtMs
      : null;
  if (observed === null || nowMs - observed > maxAgeMs || observed > nowMs + 5000)
    return fe4Quota({ known: false });
  if (typeof state.resetAtUtc === "string") {
    const resetMs = Date.parse(state.resetAtUtc);
    if (Number.isFinite(resetMs) && resetMs <= nowMs) return fe4Quota({ known: false });
    if (!Number.isFinite(resetMs)) return fe4Quota({ ...state, resetAtUtc: null });
  }
  return fe4Quota(state);
}
