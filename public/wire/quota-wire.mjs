// Task 3 — FE-4 quota wiring + copy fixes (flag default-off, #58).
// Fixes from studio-fe23-quota-prep-dec21.md: (1) free 5/day shown and
// remaining clamped to cap, (2) shared 25/day pool + guest pool
// (5/day, 1 per guest, inside the 25) disclosed up front, (3) reset
// rendered in local time with UTC basis named. Guards: strings,
// fractions, negatives, NaN/Infinity are untrusted -> unknown, no
// invented numbers. Server caps win when valid; confirmed caps are
// only the fallback display basis. Display-only: never gates locally
// beyond server-confirmed admission (canGenerate null when unknown).
import { fe4Enabled } from "../r92-fe4.mjs";

export const CONFIRMED_CAPS = { personalCap: 5, sharedCap: 25, guestPoolCap: 5, guestCap: 1 };
const strictInt = (v) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const capOr = (v, fallback) => {
  const n = strictInt(v);
  return n !== null && n > 0 ? n : fallback;
};

export function localizedResetCopy(resetAtUtc, timeZone) {
  if (typeof resetAtUtc !== "string" || !resetAtUtc) return null;
  const ms = Date.parse(resetAtUtc);
  if (!Number.isFinite(ms)) return null;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      ...(timeZone ? { timeZone } : {}),
    });
    const d = new Date(ms);
    const isMidnightUtc =
      d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
    return `Resets ${fmt.format(d)}${isMidnightUtc ? " (midnight UTC)" : ""}.`;
  } catch {
    return null;
  }
}

export function buildQuotaView({ env = {}, state = {}, nowMs = Date.now(), timeZone } = {}) {
  if (!fe4Enabled(env)) return { mounted: false, state: "off", copy: null };
  const personalCap = capOr(state.personalCap, CONFIRMED_CAPS.personalCap);
  const sharedCap = capOr(state.sharedCap, CONFIRMED_CAPS.sharedCap);
  const guestPoolCap = capOr(state.guestPoolCap, CONFIRMED_CAPS.guestPoolCap);
  const allowanceCopy = `Free plan: ${personalCap} generations a day.`;
  const sharedCopy =
    `Generations also draw from a shared pool of ${sharedCap} a day for everyone, ` +
    `so a generation isn't guaranteed even if you have some left.`;
  const unknown = {
    mounted: true,
    known: false,
    canGenerate: null,
    allowanceCopy,
    sharedCopy,
    copy: "We'll confirm today's remaining generations before you generate.",
    failedCountsCopy: "A generation that fails still counts toward today.",
  };

  const observed =
    typeof state.observedAtMs === "number" && Number.isFinite(state.observedAtMs)
      ? state.observedAtMs
      : null;
  if (
    state.known !== true ||
    observed === null ||
    nowMs - observed > 60000 ||
    observed > nowMs + 5000
  )
    return unknown;
  const resetMs = typeof state.resetAtUtc === "string" ? Date.parse(state.resetAtUtc) : NaN;
  if (Number.isFinite(resetMs) && resetMs <= nowMs) return unknown;

  const personalRaw = strictInt(state.personalRemaining);
  const sharedRaw = strictInt(state.sharedRemaining);
  if (personalRaw === null || sharedRaw === null) return unknown;
  const overCap = personalRaw > personalCap || sharedRaw > sharedCap;
  const personal = Math.min(personalRaw, personalCap);
  const shared = Math.min(sharedRaw, sharedCap);
  const effective = Math.min(personal, shared);
  const limitedBy = effective === 0 ? (personal === 0 ? "personal" : "shared") : null;
  return {
    mounted: true,
    known: true,
    personalRemaining: personal,
    sharedRemaining: shared,
    personalCap,
    sharedCap,
    guestPoolCap,
    effectiveRemaining: effective,
    limitedBy,
    overCap,
    clamped: overCap,
    canGenerate: effective > 0,
    allowanceCopy,
    sharedCopy,
    copy:
      effective === 0
        ? limitedBy === "personal"
          ? "You've used today's generations."
          : "Today's shared generation pool is full."
        : `${effective} of ${personalCap} generation${personalCap === 1 ? "" : "s"} left today.`,
    resetCopy: localizedResetCopy(state.resetAtUtc, timeZone),
    failedCountsCopy: "A generation that fails still counts toward today.",
    copyStatus: "confirmed_58_free5",
  };
}

export function buildGuestQuotaView({ env = {}, state = {} } = {}) {
  if (!fe4Enabled(env)) return { mounted: false, state: "off", copy: null };
  const guestCap = capOr(state.guestCap, CONFIRMED_CAPS.guestCap);
  const guestPoolCap = capOr(state.guestPoolCap, CONFIRMED_CAPS.guestPoolCap);
  const disclosure =
    `Guests get ${guestCap} preview a day, from a shared guest pool of ` +
    `${guestPoolCap} a day. Sign up free for ${CONFIRMED_CAPS.personalCap} generations a day.`;
  const guestRaw = strictInt(state.guestRemaining);
  if (state.guestAdmission !== "confirmed" || guestRaw === null)
    return {
      mounted: true,
      known: false,
      canGenerate: null,
      disclosure,
      copy:
        state.guestAdmission === "unavailable"
          ? "Guest previews aren't available right now — sign in to continue."
          : state.guestAdmission === "exhausted" || guestRaw === 0
            ? "Guest previews are full today — sign in to continue."
            : disclosure,
    };
  const guest = Math.min(guestRaw, guestCap);
  return {
    mounted: true,
    known: true,
    guestRemaining: guest,
    guestCap,
    guestPoolCap,
    overCap: guestRaw > guestCap,
    canGenerate: guest > 0,
    disclosure,
    copy:
      guest > 0
        ? `Guest preview available today (${guest} of ${guestCap}).`
        : "Guest previews are full today — sign in to continue.",
  };
}
