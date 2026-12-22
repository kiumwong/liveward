// Quota wire (joined copy, Job Dec 21 21:28 ET). Replaces the stale
// free-5 / guest-pool / midnight-UTC wire: v0.5.9 is token-free
// verified accounts only, 2 generations + 3 refinements per day,
// "Resets daily" and nothing more specific. Display-only; the server
// is the admission authority. Unknown quota invents no numbers.
import { presentQuota, FROZEN_QUOTA_COPY } from "../join/quota-presenter.mjs";

const OFF_KEYS = new Set(
  [
    "guest",
    "guestGeneration",
    "sectionEditing",
    "publishing",
    "publish",
    "billing",
    "payments",
    "aiPhotos",
    "subscriptions",
    "customDomain",
    "customDomains",
    "checkout",
  ].map((k) => k.toLowerCase()),
);
const normKey = (k) =>
  String(k)
    .toLowerCase()
    .replace(/[-_\s]/g, "")
    .replace(/enabled$/, "");

export function buildQuotaView({ env = {}, state = {} } = {}) {
  // Any off-feature claim in env refuses the wire, any spelling.
  try {
    for (const [k, v] of Object.entries(env ?? {}))
      if (OFF_KEYS.has(normKey(k)) && v !== false)
        return { mounted: false, state: "off", copy: null };
  } catch {
    return { mounted: false, state: "off", copy: null };
  }
  // Canonical boolean flag (join) or legacy env string; conflicting
  // spellings fail closed off.
  const boolFlag = env?.workspaceMountEnabled;
  const strFlag = env?.WORKSPACE_MOUNT_ENABLED;
  const mounted =
    (boolFlag === true || strFlag === "true") &&
    (boolFlag === undefined || boolFlag === true) &&
    (strFlag === undefined || strFlag === "true");
  if (!mounted) return { mounted: false, state: "off", copy: null };
  const inRange = (v, cap) => Number.isInteger(v) && v >= 0 && v <= cap;
  const known =
    state?.known === true &&
    inRange(state.generateRemaining, 2) &&
    inRange(state.refineRemaining, 3) &&
    inRange(state.sharedAttemptsRemaining, 25);
  const presented = presentQuota(
    known
      ? {
          generations: { remaining: state.generateRemaining },
          refinements: { remaining: state.refineRemaining },
          sharedPool: state.sharedAttemptsRemaining === 0 ? "exhausted" : "available",
        }
      : { generations: null, refinements: null, sharedPool: "unknown" },
  );
  return {
    mounted: true,
    known,
    copy: FROZEN_QUOTA_COPY,
    allowanceCopy: presented.announcement,
    sharedCopy: presented.sharedPool.text,
    resetCopy: "Resets daily.",
    canGenerate: known ? presented.actions.generate.enabled : null,
    canRefine: known ? presented.actions.refine.enabled : null,
    presented,
  };
}
