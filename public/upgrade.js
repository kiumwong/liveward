// Upgrade screen (#117, default off). Shown only when GET /api/billing/plans
// answers, which needs Stripe test mode switched on. Pure view logic first,
// so it can be tested without a browser; mountUpgrade wires it to the page.

export const RETURN_MESSAGES = Object.freeze({
  success:
    "Checkout finished. Your plan changes here once Stripe confirms it, so refresh to check. This is Stripe test mode: no real charge.",
  cancel: "Checkout was cancelled. Nothing was charged.",
  portal: "Back from billing. Any plan change shows here once Stripe confirms it.",
});

const money = (cents) => (cents === 0 ? "$0" : "$" + (cents / 100).toFixed(2) + "/mo");
const count = (n, unit) => (n === null ? null : n.toLocaleString("en-US") + " " + unit);

export function planLines(plan) {
  const l = plan.limits ?? {};
  const generations =
    l.generationsPerMonth == null
      ? `Up to ${l.generationsPerDay} site generations a day (shared)`
      : `${count(l.generationsPerMonth, "site generations")} a month, up to ${l.generationsPerDay} a day`;
  return [
    generations,
    l.rewritesPerMonth ? `${count(l.rewritesPerMonth, "AI section rewrites")} a month` : null,
    plan.features?.includes("ai_images") ? "AI images" : null,
    `${l.publishedSites} published ${l.publishedSites === 1 ? "site" : "sites"}`,
    l.htmlExport ? "HTML export" : null,
    l.removeBadge ? "Remove the Liveward badge" : null,
    l.modelChoice ? "Choose any AI model for full generations" : null,
    l.customDomain ? "Custom domain (coming soon)" : null,
  ].filter(Boolean);
}

// The view model: one card per plan, and what its button does.
export function upgradeView(data) {
  if (!data || !Array.isArray(data.plans)) return null;
  const current = data.signedIn ? (data.plan ?? "free") : null;
  return {
    note: data.known === false ? "We couldn't load your current plan. Try again shortly." : "",
    cards: data.plans.map((p) => {
      const isCurrent = current === p.id;
      let action = null;
      // Manage billing only when the server says this account has its own
      // Stripe subscription; a founder-granted plan has nothing to manage.
      if (p.priceCents > 0 && isCurrent)
        action =
          data.canManageBilling === true ? { kind: "portal", label: "Manage billing" } : null;
      else if (p.priceCents > 0)
        action = data.signedIn
          ? { kind: "checkout", label: "Choose " + p.name }
          : { kind: "sign_in", label: "Sign in to choose " + p.name };
      return {
        id: p.id,
        name: p.name,
        price: money(p.priceCents),
        lines: planLines(p),
        current: isCurrent,
        action: data.known === false ? null : action,
      };
    }),
  };
}

export function returnMessage(search) {
  const value = new URLSearchParams(search).get("billing");
  return Object.hasOwn(RETURN_MESSAGES, value) ? RETURN_MESSAGES[value] : "";
}

// What the status line says. The server's answer decides: a return link
// alone never claims a plan. An unreadable plan wins over any return message;
// a success return names the plan only once the server reports it.
export function statusMessage(data, search) {
  const view = upgradeView(data);
  if (view?.note) return view.note;
  const value = new URLSearchParams(search).get("billing");
  if (value === "success" && data?.signedIn && (data.plan === "creator" || data.plan === "pro")) {
    const name = data.plans.find((p) => p.id === data.plan)?.name ?? data.plan;
    return `You're on ${name}. This is Stripe test mode: no real charge.`;
  }
  return returnMessage(search);
}

// Only Stripe-hosted checkout and billing pages are ever opened.
export const safeCheckoutUrl = (url) =>
  typeof url === "string" && url.startsWith("https://checkout.stripe.com/");
export const safePortalUrl = (url) =>
  typeof url === "string" && url.startsWith("https://billing.stripe.com/");

export async function mountUpgrade(
  doc,
  { fetchImpl = fetch, location = doc.defaultView.location } = {},
) {
  const root = doc.getElementById("upgrade");
  if (!root) return false;
  let data;
  try {
    const res = await fetchImpl("/api/billing/plans", { credentials: "same-origin" });
    if (!res.ok) return false;
    data = await res.json();
  } catch {
    return false;
  }
  const view = upgradeView(data);
  if (!view) return false;
  const el = (tag, text, cls) => {
    const n = doc.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const status = el("p", statusMessage(data, location.search), "hint");
  status.setAttribute("role", "status");
  root.replaceChildren(el("h2", "Plans"), status);
  const list = el("div", "", "plan-cards");
  for (const card of view.cards) {
    const box = el("article", "", "plan-card" + (card.current ? " current" : ""));
    box.append(el("h3", card.name), el("p", card.price, "plan-price"));
    const ul = el("ul");
    for (const line of card.lines) ul.append(el("li", line));
    box.append(ul);
    if (card.current) box.append(el("p", "Your plan", "hint"));
    if (card.action) {
      const button = el("button", card.action.label, card.id === "pro" ? "primary" : "");
      button.type = "button";
      button.addEventListener("click", async () => {
        if (card.action.kind === "sign_in") {
          status.textContent = "Sign in with Google first, then choose a plan.";
          return;
        }
        const portal = card.action.kind === "portal";
        button.disabled = true;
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
          status.textContent =
            body.error === "sign_in_required"
              ? "Your session ended. Sign in again, then choose a plan."
              : portal
                ? "Billing isn't available right now. Try again shortly."
                : "Checkout isn't available right now. Nothing was charged.";
        } catch {
          status.textContent = portal
            ? "Billing isn't available right now. Try again shortly."
            : "Checkout isn't available right now. Nothing was charged.";
        }
        button.disabled = false;
      });
      box.append(button);
    }
    list.append(box);
  }
  root.append(list);
  root.hidden = false;
  return true;
}
