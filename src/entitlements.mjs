// Plans and entitlements (#117 item 14, default off). Founder decisions
// (Dec 10 and Dec 12): Free, Creator ($9.99/month) and Pro ($19.99/month);
// AI section refinement and AI-generated images are paid features, for
// Creator and Pro. Dave approved the plan table on Dec 12 and revised it on
// Dec 13 (09:42 UTC): plans are built around one site, since most businesses
// publish one. Creator gets 1 live site with a custom domain; Pro gets up to
// 5 sites and more AI. `limits` records
// those allowances as data; enforcing each one is separate, later work, and
// paid allowances are maximums when there is capacity, not guarantees.
//
// Storage is migrations/0008_entitlements.sql (proposed, not applied). With
// ENTITLEMENTS absent, nothing reads it: paid features stay limited to the
// founder pilot, exactly as today. Every failure reads as the Free plan.

export const FEATURES = Object.freeze(["ai_refine", "ai_images", "custom_domain", "remove_badge"]);

export const PLANS = Object.freeze({
  free: Object.freeze({
    id: "free",
    name: "Free",
    priceCents: 0,
    features: Object.freeze([]),
    limits: Object.freeze({
      generationsPerMonth: null,
      generationsPerDay: 5,
      rewritesPerMonth: 0,
      publishedSites: 1,
      removeBadge: false,
      htmlExport: true,
      modelChoice: false,
      customDomain: false,
    }),
  }),
  creator: Object.freeze({
    id: "creator",
    name: "Creator",
    priceCents: 999,
    features: Object.freeze(["ai_refine", "ai_images", "custom_domain", "remove_badge"]),
    limits: Object.freeze({
      generationsPerMonth: 60,
      generationsPerDay: 10,
      rewritesPerMonth: 300,
      publishedSites: 1,
      removeBadge: true,
      htmlExport: true,
      modelChoice: false,
      customDomain: true,
    }),
  }),
  pro: Object.freeze({
    id: "pro",
    name: "Pro",
    priceCents: 1999,
    features: Object.freeze(["ai_refine", "ai_images", "custom_domain", "remove_badge"]),
    limits: Object.freeze({
      generationsPerMonth: 300,
      generationsPerDay: 30,
      rewritesPerMonth: 1000,
      publishedSites: 5,
      removeBadge: true,
      htmlExport: true,
      modelChoice: true,
      customDomain: true,
    }),
  }),
});

const PAID_STATUSES = new Set(["active", "trialing"]);
// A past_due subscription keeps access for a short grace period, so a card
// retry doesn't cut someone off mid-edit. Stripe reports "cancel at period
// end" as active until then; a canceled subscription has ended.
export const PAST_DUE_GRACE_MS = 3 * 86400000;

export function entitlementsEnabled(env) {
  return env?.ENTITLEMENTS === "on";
}

// Pure: the plan a stored row grants at `now`. `now`, current_period_end and
// updated_at are epoch milliseconds (UTC). Anything unexpected is Free.
export function planFromRow(row, now) {
  if (!row || typeof row !== "object") return "free";
  if (row.plan !== "creator" && row.plan !== "pro") return "free";
  const end = row.current_period_end;
  if (!Number.isSafeInteger(end) || !Number.isSafeInteger(now)) return "free";
  if (PAID_STATUSES.has(row.status) && end > now) return row.plan;
  if (row.status === "past_due" && end + PAST_DUE_GRACE_MS > now) return row.plan;
  return "free";
}

export const hasFeature = (plan, feature) =>
  FEATURES.includes(feature) && (PLANS[plan]?.features ?? []).includes(feature);

// Which stored grants count, decided only by server configuration, never by
// the request. A founder grant always counts. A Stripe grant counts only in
// the matching Stripe mode: `stripe_test` rows only with STRIPE_MODE=test,
// `stripe_live` rows only with STRIPE_MODE=live. So a test subscription kept
// in the table grants nothing once test mode ends, and live and test grants
// never mix. Anything else (absent, mistyped) admits founder grants only.
export function grantSources(env) {
  if (env?.STRIPE_MODE === "test") return ["founder", "stripe_test"];
  if (env?.STRIPE_MODE === "live") return ["founder", "stripe_live"];
  return ["founder"];
}

// Reads one account's plan. Returns { plan, known }: known is false when the
// store couldn't be read, and the plan is then Free (fail closed). A row
// whose source the server's mode doesn't admit reads as Free.
export async function readPlan(db, accountId, now, env) {
  if (typeof accountId !== "string" || !accountId) return { plan: "free", known: true };
  try {
    const r = await db
      .prepare(
        "SELECT plan, status, source, current_period_end FROM account_entitlements WHERE account_id = ?1",
      )
      .bind(accountId)
      .all();
    if (r?.success !== true || !Array.isArray(r.results)) return { plan: "free", known: false };
    const row = r.results[0];
    if (!row || !grantSources(env).includes(row.source)) return { plan: "free", known: true };
    return { plan: planFromRow(row, now), known: true };
  } catch {
    return { plan: "free", known: false };
  }
}

// The one access decision for a paid feature. `pilot` is true for a request
// carrying the founder pilot token. Returns { allowed, reason, plan }.
export async function featureAccess({ env, db, accountId, pilot, now, feature }) {
  if (!FEATURES.includes(feature))
    return { allowed: false, reason: "unknown_feature", plan: "free" };
  if (!entitlementsEnabled(env))
    return pilot
      ? { allowed: true, reason: "founder_pilot", plan: "pro" }
      : { allowed: false, reason: "entitlements_off", plan: "free" };
  if (!accountId) return { allowed: false, reason: "sign_in_required", plan: "free" };
  const { plan, known } = await readPlan(db, accountId, now, env);
  if (!known) return { allowed: false, reason: "plan_unavailable", plan };
  return hasFeature(plan, feature)
    ? { allowed: true, reason: "plan", plan }
    : { allowed: false, reason: "upgrade_required", plan };
}

// Public plan list for an upgrade screen: names, prices and features only.
// `limitsEnforced: false` marks the allowances as not yet enforced (LW125
// Muse P1-1): a screen must not present them as live until enforcement is
// wired and this flips.
export function publicPlans() {
  return Object.values(PLANS).map((p) => ({
    id: p.id,
    name: p.name,
    priceCents: p.priceCents,
    features: [...p.features],
    limits: { ...p.limits },
    limitsEnforced: false,
  }));
}
