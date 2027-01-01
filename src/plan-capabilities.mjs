// Which plans a feature is meant for, and how much of it each plan gets.
// A placeholder until plans are sold: `openToAll` gives it to everyone, and
// every account is Free (publication-release.mjs). The plan names match the
// proposed plan model in #125, which will say which plan an account is on.
export const PLAN_CAPABILITIES = Object.freeze({
  // Working forms (docs/V0.6-forms.md). Proposed by Dave, Dec 31, 2026, not
  // final: for paid plans, with one form for everyone for now. `limits` is per website.
  siteForms: Object.freeze({
    plans: Object.freeze(["creator", "pro"]),
    openToAll: true,
    limits: Object.freeze({ free: 1, creator: 1, pro: 1 }),
  }),
});

// How many a plan gets: 0 when the feature isn't for it. A plan we don't know
// counts as Free.
export function planLimit({ plans, openToAll, limits }, plan) {
  const known = Object.hasOwn(limits, plan) ? plan : "free";
  return openToAll === true || plans.includes(known) ? limits[known] : 0;
}
export const formsPerWebsite = (plan) => planLimit(PLAN_CAPABILITIES.siteForms, plan);
