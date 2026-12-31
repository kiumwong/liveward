// Quota presenter — v0.5.9 token-free mount slice (Job lane, local only).
//
// Pure presentation logic: server quota state in, display/ARIA state out.
// The server remains the authority on admission; this module never debits,
// never decrements optimistically, and never invents a counter.
//
// Frozen customer copy (exact, do not paraphrase):
export const FROZEN_QUOTA_COPY = "2 generations + 3 refinements per day. Resets daily.";

// Separate personal pools: exhausting one never exhausts the other.
export const QUOTA_CAPS = Object.freeze({ generations: 2, refinements: 3 });

const POOL_LABELS = Object.freeze({
  generations: "Generations",
  refinements: "Refinements",
});

// ---------------------------------------------------------------------------
// Stale-copy lint
//
// Rejects copy from superseded policies so it cannot creep back into the
// mount: the old free-5 allowance, guest generation/pool copy (guest
// inference is off in v0.5.9), and midnight-UTC reset copy (frozen copy
// says only "Resets daily."). The frozen copy itself passes clean.
// ---------------------------------------------------------------------------

const STALE_PATTERNS = Object.freeze([
  {
    code: "stale_free_five",
    message:
      "Stale free-5 quota copy; the frozen allowance is 2 generations + 3 refinements per day.",
    patterns: [
      /\b(?:5|five)\s+(?:free\s+)?(?:generations?|refinements?|attempts?)\b/i,
      /\bfree\b[^.!?]{0,40}\b(?:5|five)\b/i,
      /\b(?:5|five)\s*(?:\/|per)\s*day\b/i,
      /\bfive\s*-\s*a\s*-\s*day\b/i,
      /\ballowance\s+of\s+(?:5|five)\b/i,
      /\b(?:5|five)\b[^.!?]{0,20}\bper\s+day\b/i,
      /\b(?:5|five)\s+(?:sites?|websites?)\b[^.!?]{0,20}\b(?:day|daily)\b/i,
    ],
  },
  {
    code: "stale_guest",
    message:
      "Stale guest quota copy; guest inference is off, so quota copy must not mention guests.",
    patterns: [/\bguests?\b/i],
  },
  {
    code: "stale_midnight_utc",
    message: 'Stale midnight-UTC reset copy; frozen copy says only "Resets daily."',
    patterns: [
      /\bmid-?night\b/i,
      /\bUTC\b/,
      /\b0?0:00\s*(?:GMT|Z|UTC)\b/i,
      /\b12\s*(?:am\b|a\.m\.)/i,
      /\b12:00\s*(?:am\b|a\.m\.)/i,
      /\b(?:00:00|24:00)\b/,
    ],
  },
]);

/**
 * Lint quota copy for stale policy language.
 * Accepts a string or an array of strings (non-strings are ignored).
 * Returns { ok, violations: [{ code, excerpt, message }] } — never throws
 * on copy content, so callers can surface every violation at once.
 */
export function lintQuotaCopy(input) {
  // Strip zero-width/format chars so an evasion spelling cannot pass.
  const texts = (Array.isArray(input) ? input : [input])
    .filter((t) => typeof t === "string")
    .map((t) =>
      t
        .normalize("NFKC")
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
        // Cyrillic/Greek confusables that spell stale words (guest…).
        .replace(
          /[\u0430\u0435\u043e\u0440\u0441\u0445\u0443\u0456\u0458\u03bf\u03b1\u03b5]/g,
          (c) =>
            ({
              "\u0430": "a",
              "\u0435": "e",
              "\u043e": "o",
              "\u0440": "p",
              "\u0441": "c",
              "\u0445": "x",
              "\u0443": "y",
              "\u0456": "i",
              "\u0458": "j",
              "\u03bf": "o",
              "\u03b1": "a",
              "\u03b5": "e",
            })[c],
        ),
    );
  const violations = [];
  for (const text of texts) {
    for (const rule of STALE_PATTERNS) {
      for (const pattern of rule.patterns) {
        const match = pattern.exec(text);
        if (match) {
          violations.push({
            code: rule.code,
            excerpt: match[0],
            message: rule.message,
          });
          break; // one violation per rule per string is enough to reject it
        }
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/** Throwing variant for build/mount-time guards. */
export function assertQuotaCopyClean(input) {
  const { ok, violations } = lintQuotaCopy(input);
  if (!ok) {
    const codes = [...new Set(violations.map((v) => v.code))].join(", ");
    throw new Error(`Stale quota copy rejected (${codes})`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Pool normalization — honest unknown
//
// A pool reading is known only when it is a well-formed server value:
//   { used: <int 0..cap> } and/or { remaining: <int 0..cap> }
// (both present must agree), with an optional limit that must equal the
// frozen cap. Anything else — null, missing, malformed, out of range, or a
// limit that contradicts the frozen copy — is UNKNOWN. Unknown is never
// rendered as 0 used, 0 left, or exhausted.
// ---------------------------------------------------------------------------

function isCountInRange(value, cap) {
  return Number.isInteger(value) && value >= 0 && value <= cap;
}

function normalizePool(kind, reading) {
  try {
    return normalizePoolInner(kind, reading);
  } catch {
    const cap = QUOTA_CAPS[kind],
      label = POOL_LABELS[kind];
    return {
      kind,
      label,
      known: false,
      state: "unknown",
      used: null,
      remaining: null,
      limit: cap,
      exhausted: null,
      text: `${label}: usage unavailable right now.`,
      progressbar: null,
    };
  }
}
function normalizePoolInner(kind, reading) {
  const cap = QUOTA_CAPS[kind];
  const label = POOL_LABELS[kind];
  const unknown = {
    kind,
    label,
    known: false,
    state: "unknown",
    used: null,
    remaining: null,
    limit: cap,
    exhausted: null, // unknown is not exhausted, and not "not exhausted"
    text: `${label}: usage unavailable right now.`,
    progressbar: null, // no aria progressbar without a known value
  };

  if (reading == null || typeof reading !== "object") return unknown;
  // Snapshot fields exactly once (getter TOCTOU cannot render an
  // inconsistent used/remaining pair as known).
  const limit = reading.limit;
  const usedRaw = reading.used;
  const remainingRaw = reading.remaining;
  if (limit !== undefined && limit !== cap) return unknown;
  const hasUsed = usedRaw !== undefined;
  const hasRemaining = remainingRaw !== undefined;
  if (!hasUsed && !hasRemaining) return unknown;
  if (hasUsed && !isCountInRange(usedRaw, cap)) return unknown;
  if (hasRemaining && !isCountInRange(remainingRaw, cap)) return unknown;
  const used = hasUsed ? usedRaw : cap - remainingRaw;
  const remaining = cap - used;
  if (hasUsed && hasRemaining && remainingRaw !== remaining) return unknown;

  const exhausted = remaining === 0;
  const noun = kind; // "generations" | "refinements"
  const text = exhausted
    ? `${label}: ${used} of ${cap} used today. No ${noun} left today.`
    : `${label}: ${used} of ${cap} used today, ${remaining} left.`;

  return {
    kind,
    label,
    known: true,
    state: exhausted ? "exhausted" : "available",
    used,
    remaining,
    limit: cap,
    exhausted,
    text,
    // Rendered only for a known value; valuenow tracks usage toward the cap.
    progressbar: {
      role: "progressbar",
      "aria-label": `${label} used today`,
      "aria-valuemin": 0,
      "aria-valuemax": cap,
      "aria-valuenow": used,
      "aria-valuetext": `${used} of ${cap} ${noun} used today, ${remaining} left`,
    },
  };
}

// ---------------------------------------------------------------------------
// Presenter
//
// Input:
//   {
//     generations: { used } | { remaining } | null,   // null/missing = unknown
//     refinements: { used } | { remaining } | null,
//     sharedPool: "available" | "exhausted" | "unknown" (optional),
//   }
//
// The shared pool is a distinct capacity ceiling: its exhaustion blocks AI
// actions without claiming either personal pool is exhausted, and personal
// counters are reported exactly as read. An unknown/unreported shared pool
// does not block here — the server still decides admission — but it is
// never presented as available capacity either.
//
// Exhaustion (personal or shared) and unknown readings NEVER lock manual
// work: edit, save, and reopen are always enabled.
// ---------------------------------------------------------------------------

export function presentQuota(input = {}) {
  const source = input != null && typeof input === "object" ? input : {};
  const read = (k) => {
    try {
      return source[k];
    } catch {
      return undefined;
    }
  };
  if (
    read("sharedOnly") === true &&
    isCountInRange(read("sharedAttemptsRemaining"), 25) &&
    ["available", "exhausted"].includes(read("sharedPool"))
  ) {
    const remaining = read("sharedAttemptsRemaining");
    const exhausted = remaining === 0 || read("sharedPool") === "exhausted";
    const copy = "No personal limit. Shared daily allowance applies.";
    const announcement = `${copy} ${remaining} shared attempts left today.${exhausted ? " Shared daily capacity reached. You can still edit, save, and reopen your work." : ""}`;
    const action = { enabled: !exhausted, reasons: exhausted ? ["shared_exhausted"] : [] };
    const manual = { enabled: true, reasons: [] };
    return {
      copy,
      pools: {
        generations: normalizePool("generations", null),
        refinements: normalizePool("refinements", null),
      },
      sharedPool: {
        state: exhausted ? "exhausted" : "available",
        distinct: true,
        blocksAi: exhausted,
        text: announcement,
      },
      actions: { generate: action, refine: action, edit: manual, save: manual, reopen: manual },
      announcer: { "aria-live": "polite", "aria-atomic": true, text: announcement },
      announcement,
    };
  }
  const generations = normalizePool("generations", read("generations"));
  const refinements = normalizePool("refinements", read("refinements"));

  const sharedRaw = read("sharedPool");
  const sharedState =
    sharedRaw === "exhausted" || sharedRaw === "available" ? sharedRaw : "unknown";
  const sharedExhausted = sharedState === "exhausted";
  const sharedPool = {
    state: sharedState,
    // Kept verbally and structurally distinct from the personal pools.
    distinct: true,
    blocksAi: sharedExhausted,
    text: sharedExhausted
      ? "Liveward's shared daily capacity is full right now. " +
        "This is separate from your own generations and refinements."
      : null,
  };

  function aiAction(pool) {
    const reasons = [];
    if (!pool.known) reasons.push("unknown");
    else if (pool.exhausted) reasons.push("personal_exhausted");
    if (sharedExhausted) reasons.push("shared_exhausted");
    return { enabled: reasons.length === 0, reasons };
  }

  const actions = {
    generate: aiAction(generations),
    refine: aiAction(refinements),
    // Manual work is never quota-gated.
    edit: { enabled: true, reasons: [] },
    save: { enabled: true, reasons: [] },
    reopen: { enabled: true, reasons: [] },
  };

  // Announcer text for a polite live region. Summarizes only what is
  // known; unknown pools say so plainly instead of implying 0/exhausted.
  const parts = [generations.text, refinements.text];
  if (sharedPool.text) parts.push(sharedPool.text);
  const anyBlocked = !actions.generate.enabled || !actions.refine.enabled;
  if (anyBlocked) {
    parts.push("You can still edit, save, and reopen your work.");
  }
  const announcement = parts.join(" ");

  return {
    copy: FROZEN_QUOTA_COPY,
    pools: { generations, refinements },
    sharedPool,
    actions,
    announcer: {
      "aria-live": "polite",
      "aria-atomic": true,
      text: announcement,
    },
    announcement,
  };
}
