// Upgrade screen (#117, default off). Lives in the profile panel and loads
// only when that panel opens or a Stripe checkout returns, so a Studio load
// never asks for plans while billing is off. Shown only when
// GET /api/billing/plans answers in a known mode (test today). Pure view
// logic first, so it can be tested without a browser; mountUpgrade wires it
// to the page.

// Per billing mode: the disclosure shown above the plans, and the copy a
// return from Stripe gets. An unknown or missing mode shows nothing.
export const MODES = Object.freeze({
  test: Object.freeze({
    banner:
      "Test mode: checkout uses Stripe's test cards. No real charge is made and nothing is refunded.",
    success:
      "Checkout finished. Your plan changes here once Stripe confirms it, so refresh to check. Stripe test mode: no real charge.",
    confirmed: "Stripe test mode: no real charge.",
  }),
});
const CANCEL = "Checkout was cancelled. Nothing was charged.";
const PORTAL = "Back from billing. Any plan change shows here once Stripe confirms it.";

export const TERMS =
  "You can cancel a paid plan anytime; it runs to the end of the period you paid for. Plan allowances are a preview and aren't enforced yet.";
export const SHARED_POOL =
  "Every plan generates on one shared daily capacity, so a busy day can pause generation for everyone.";

const PLAN_IDS = new Set(["free", "creator", "pro"]);
const APPROVED_PRICE_CENTS = { free: 0, creator: 999, pro: 1999 };
const PAID = new Set(["creator", "pro"]);
const whole = (n) => Number.isSafeInteger(n) && n >= 0;

const money = (cents) => (cents === 0 ? "$0" : "$" + (cents / 100).toFixed(2) + "/mo");
const count = (n, unit) => n.toLocaleString("en-US") + " " + unit;

// One plan from the server, checked field by field, so a malformed payload
// can't print "undefined" or "$NaN".
function validPlan(p) {
  const l = p?.limits;
  return (
    PLAN_IDS.has(p?.id) &&
    // Pinned to the approved plan table (Dec 12), so a server mistake can't
    // show a wrong price on a checkout button.
    p.priceCents === APPROVED_PRICE_CENTS[p.id] &&
    typeof p.name === "string" &&
    p.name.length > 0 &&
    p.name.length <= 40 &&
    whole(p.priceCents) &&
    Array.isArray(p.features) &&
    !!l &&
    whole(l.generationsPerDay) &&
    (l.generationsPerMonth === null || whole(l.generationsPerMonth)) &&
    whole(l.publishedSites)
  );
}

// Card lines. Features that aren't built yet say so: nothing here reads as
// available today unless it is.
export function planLines(plan) {
  const l = plan.limits;
  const generations =
    l.generationsPerMonth == null
      ? `Up to ${l.generationsPerDay} site generations a day`
      : `Up to ${count(l.generationsPerMonth, "site generations")} a month, up to ${l.generationsPerDay} a day`;
  const sites = `${l.publishedSites} published ${l.publishedSites === 1 ? "site" : "sites"}`;
  return [
    generations,
    whole(l.rewritesPerMonth) && l.rewritesPerMonth > 0
      ? `${count(l.rewritesPerMonth, "AI section rewrites")} a month (coming soon)`
      : null,
    plan.features.includes("ai_images") ? "AI images (coming soon)" : null,
    `${sites} (when publishing opens)`,
    l.htmlExport ? "HTML export" : null,
    l.removeBadge
      ? "Remove the Liveward badge (coming soon)"
      : 'Shows a small "Made with Liveward" line at the end of your site (when publishing opens)',
    l.modelChoice ? "Choose any AI model for full generations (coming soon)" : null,
    l.customDomain ? "Custom domain (coming soon)" : null,
  ].filter(Boolean);
}

// The view model: one card per plan, and what its button does. Fails closed
// (null) on an unknown mode or a malformed plan list.
export function upgradeView(data) {
  if (!data || !Object.hasOwn(MODES, data.mode)) return null;
  if (!Array.isArray(data.plans) || !data.plans.length || !data.plans.every(validPlan)) return null;
  // Fail closed: a missing flag, or a plan this screen doesn't recognise, is
  // treated as unknown rather than shown as Free.
  const known = data.known === true && (!data.signedIn || PLAN_IDS.has(data.plan));
  const current = data.signedIn && known ? data.plan : null;
  // A paid plan is changed or canceled in billing, never by a second checkout.
  const subscribed = PAID.has(current);
  return {
    banner: MODES[data.mode].banner,
    note: known ? "" : "We couldn't load your current plan. Try again shortly.",
    cards: data.plans.map((p) => {
      const isCurrent = current === p.id;
      let action = null;
      let hint = "";
      // Manage billing only when the server says this account has its own
      // Stripe customer; a founder-granted plan has nothing to manage.
      const manage = data.canManageBilling === true;
      // Shown on the current card whatever its price, so an account that
      // dropped to Free after a cancel or a failed payment can still fix it.
      if (known && isCurrent && manage) {
        action = { kind: "portal", label: "Manage billing" };
        hint = "Change your card, cancel, or see invoices.";
      } else if (known && p.priceCents > 0 && !isCurrent) {
        if (!data.signedIn) hint = "Customer sign-in opens soon. Plans can be chosen then.";
        else if (subscribed && manage) hint = "To switch plans, use Manage billing.";
        else if (!subscribed) action = { kind: "checkout", label: "Choose " + p.name };
      }
      return {
        id: p.id,
        name: p.name,
        price: money(p.priceCents),
        lines: planLines(p),
        current: isCurrent,
        hint,
        action,
      };
    }),
  };
}

// Return copy for ?billing=, by mode. Without a known mode only the
// neutral cancel line is safe to show.
// The ?billing= values Liveward's own return URLs use. Anything else is
// ignored: it neither opens the panel nor writes a status.
export const RETURN_VALUES = new Set(["success", "cancel", "portal"]);

export function returnMessage(search, mode) {
  const value = new URLSearchParams(search).get("billing");
  if (value === "cancel") return CANCEL;
  if (value === "portal") return PORTAL;
  if (value === "success" && Object.hasOwn(MODES, mode)) return MODES[mode].success;
  return "";
}

// What the status line says. The server's answer decides: a return link
// alone never claims a plan. An unreadable plan wins over any return message;
// a success return names the plan only once the server reports it.
export function statusMessage(data, search) {
  const view = upgradeView(data);
  if (!view) return returnMessage(search, null);
  if (view.note) return view.note;
  const value = new URLSearchParams(search).get("billing");
  if (value === "success" && data.signedIn && PAID.has(data.plan)) {
    const name = data.plans.find((p) => p.id === data.plan)?.name ?? data.plan;
    return `You're on ${name}. ${MODES[data.mode].confirmed}`;
  }
  return returnMessage(search, data.mode);
}

export const PORTAL_ERRORS = Object.freeze({
  sign_in_required: "Your session ended. Sign in again to manage billing.",
  no_subscription: "There's no billing account to manage yet.",
});
export const CHECKOUT_ERRORS = Object.freeze({
  sign_in_required: "Your session ended. Sign in again, then choose a plan.",
  already_subscribed: "You already have a plan. To switch plans, use Manage billing.",
  plan_granted: "Your account already has a plan, so there's nothing to buy.",
});
const CHECKOUT_DOWN = "Checkout isn't available right now. Nothing was charged.";

// Only Stripe-hosted checkout and billing pages are ever opened.
export const safeCheckoutUrl = (url) =>
  typeof url === "string" && url.startsWith("https://checkout.stripe.com/");
export const safePortalUrl = (url) =>
  typeof url === "string" && url.startsWith("https://billing.stripe.com/");
const PORTAL_DOWN = "Billing isn't available right now. Try again shortly.";

export async function mountUpgrade(
  doc,
  { fetchImpl = fetch, location = doc.defaultView.location } = {},
) {
  const root = doc.getElementById("upgrade");
  if (!root) return false;
  const el = (tag, text, cls) => {
    const n = doc.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const status = el("p", "", "hint");
  status.setAttribute("role", "status");
  let data = null;
  try {
    const res = await fetchImpl("/api/billing/plans", { credentials: "same-origin" });
    if (res.ok) data = await res.json();
  } catch {
    data = null;
  }
  const view = upgradeView(data);
  status.textContent = statusMessage(data, location.search);
  if (!view) {
    // Billing off or unreadable: still answer a return from Stripe.
    if (!status.textContent) return false;
    root.replaceChildren(el("h2", "Plans"), status);
    root.hidden = false;
    return true;
  }
  root.replaceChildren(el("h2", "Plans"), el("p", view.banner, "plan-banner"), status);
  const list = el("div", "", "plan-cards");
  const buttons = [];
  for (const card of view.cards) {
    const box = el("article", "", "plan-card" + (card.current ? " current" : ""));
    box.append(el("h3", card.name), el("p", card.price, "plan-price"));
    const ul = el("ul");
    for (const line of card.lines) ul.append(el("li", line));
    box.append(ul);
    if (card.current) box.append(el("p", "Your plan", "hint"));
    if (card.hint) box.append(el("p", card.hint, "hint"));
    if (card.action) {
      const button = el("button", card.action.label, card.id === "pro" ? "primary" : "");
      button.type = "button";
      buttons.push(button);
      button.addEventListener("click", async () => {
        // One checkout at a time, across every card.
        if (buttons.some((b) => b.disabled)) return;
        for (const b of buttons) b.disabled = true;
        const portal = card.action.kind === "portal";
        const down = portal ? PORTAL_DOWN : CHECKOUT_DOWN;
        status.textContent = portal ? "Opening billing…" : "Opening secure checkout…";
        try {
          const res = await fetchImpl(portal ? "/api/billing/portal" : "/api/billing/checkout", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
            body: JSON.stringify(portal ? {} : { plan: card.id }),
          });
          const body = await res.json().catch(() => ({}));
          if (res.ok && (portal ? safePortalUrl(body.url) : safeCheckoutUrl(body.url))) {
            location.assign(body.url);
            return;
          }
          const errors = portal ? PORTAL_ERRORS : CHECKOUT_ERRORS;
          status.textContent = Object.hasOwn(errors, body?.error) ? errors[body.error] : down;
        } catch {
          status.textContent = down;
        }
        for (const b of buttons) b.disabled = false;
      });
      box.append(button);
    }
    list.append(box);
  }
  root.append(list, el("p", SHARED_POOL, "hint"), el("p", TERMS, "hint"));
  root.hidden = false;
  return true;
}
