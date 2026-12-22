// Quota wire (joined copy, Job Dec 21 21:28 ET). Replaces the stale
// free-5 / guest-pool / midnight-UTC wire: v0.5.9 is token-free
// verified accounts only, 2 generations + 3 refinements per day,
// "Resets daily" and nothing more specific. Display-only; the server
// is the admission authority. Unknown quota invents no numbers.
import { presentQuota, FROZEN_QUOTA_COPY } from "../join/quota-presenter.mjs";

export function buildQuotaView({ env = {}, state = {} } = {}) {
  if (env?.WORKSPACE_MOUNT_ENABLED !== "true")
    return { mounted: false, state: "off", copy: null };
  const known =
    state?.known === true &&
    Number.isInteger(state.generateRemaining) &&
    Number.isInteger(state.refineRemaining);
  const presented = presentQuota(
    known
      ? {
          generations: { remaining: state.generateRemaining },
          refinements: { remaining: state.refineRemaining },
          sharedPool:
            state.sharedAttemptsRemaining === 0 ? "exhausted" : "available",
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
