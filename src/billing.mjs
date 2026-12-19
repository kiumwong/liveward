// Stripe in test mode (#117 item 15, default off). Checkout for the Creator
// and Pro plans, and a signature-verified, idempotent webhook that keeps
// account_entitlements (#125, migration 0008) in step with the
// subscription. Test mode only: a live secret key, a live event, or any
// mode other than "test" disables everything here. Live charges are a
// separate founder decision.
//
// Secrets (founder-added, never in the repo): STRIPE_SECRET_KEY (sk_test_),
// STRIPE_WEBHOOK_SECRET (whsec_). Variables: STRIPE_MODE=test,
// STRIPE_PRICE_CREATOR and STRIPE_PRICE_PRO (price_ ids from the test
// dashboard). Nothing here logs keys, signatures, emails or card data.
import { digestToken, readSessionCookie } from "./auth/session.mjs";
import { createD1GoogleAccountStore } from "./auth/google-account-store.mjs";
import { allowSessionMutation } from "./auth/request-security.mjs";
import { PAST_DUE_GRACE_MS, publicPlans, readPlan } from "./entitlements.mjs";

const API = "https://api.stripe.com/v1/checkout/sessions";
const TIMEOUT_MS = 10000;
const MAX_RESPONSE = 64 * 1024;
export const MAX_WEBHOOK_BODY = 64 * 1024;
export const SIGNATURE_TOLERANCE_S = 300;
const PRICE = /^price_[A-Za-z0-9]{8,64}$/;
const PLAN_PRICE = { creator: "STRIPE_PRICE_CREATOR", pro: "STRIPE_PRICE_PRO" };

export function billingEnabled(env) {
  return (
    env?.STRIPE_MODE === "test" &&
    typeof env.STRIPE_SECRET_KEY === "string" &&
    env.STRIPE_SECRET_KEY.startsWith("sk_test_") &&
    typeof env.STRIPE_WEBHOOK_SECRET === "string" &&
    env.STRIPE_WEBHOOK_SECRET.startsWith("whsec_")
  );
}

// The signed-in account behind a request, or null. Same checks as the
// session reader: an active account, an unrevoked and unexpired session.
export async function accountFromRequest(req, db, now) {
  try {
    const token = readSessionCookie(req.headers.get("cookie"));
    if (!token) return null;
    const record = await createD1GoogleAccountStore(db).lookupActive(await digestToken(token));
    if (!record || record.revoked !== false || record.principalKind !== "account") return null;
    if (!Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now) return null;
    return typeof record.principalId === "string" ? record.principalId : null;
  } catch {
    return null;
  }
}

async function readBounded(res) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE) {
      await reader.cancel();
      throw Error("oversized");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(
    chunks.reduce((all, c) => {
      const next = new Uint8Array(all.length + c.length);
      next.set(all);
      next.set(c, all.length);
      return next;
    }, new Uint8Array()),
  );
}

// The plan a configured price id sells, or null. The webhook takes the plan
// from the subscription's price, never from metadata, so a plan switched in
// the customer portal (or edited metadata) can't grant the wrong plan, and
// a price we don't sell fails closed.
export function planFromPrice(env, priceId) {
  if (typeof priceId !== "string" || !PRICE.test(priceId)) return null;
  for (const [plan, key] of Object.entries(PLAN_PRICE)) if (env?.[key] === priceId) return plan;
  return null;
}

const CUSTOMER = /^cus_[A-Za-z0-9]{6,64}$/;

// The account's entitlement row as checkout needs it: whether a plan is
// current (any source), and a Stripe test customer to reuse. Fails closed:
// a read error is reported as "unknown" so checkout is refused.
export async function billingState(db, accountId, now) {
  try {
    const row = await db
      .prepare(
        "SELECT plan, status, source, current_period_end, stripe_customer FROM account_entitlements WHERE account_id = ?1",
      )
      .bind(accountId)
      .first();
    if (!row) return { current: false, source: null, customer: null };
    // Same rule as the plan itself: a past_due subscription keeps its plan
    // through the grace period after its period end, so it is still current
    // here and a second checkout is refused (LW130 Muse P2-3).
    const end = Number(row.current_period_end);
    const current =
      row.status !== "canceled" &&
      (end > now || (row.status === "past_due" && end + PAST_DUE_GRACE_MS > now));
    const customer =
      row.source === "stripe_test" && CUSTOMER.test(row.stripe_customer ?? "")
        ? row.stripe_customer
        : null;
    return { current, source: row.source, customer };
  } catch {
    return { unknown: true };
  }
}

// Creates a Checkout Session for one plan. Returns { ok, url } or
// { ok: false, code }. The account id travels as client_reference_id and in
// the subscription's metadata (account only; the plan comes from the price).
// A returning customer is reused, so one account maps to one customer.
export async function createCheckout({
  env,
  accountId,
  plan,
  origin,
  customer = null,
  fetchImpl = fetch,
}) {
  if (!billingEnabled(env)) return { ok: false, code: "billing_off" };
  if (!Object.hasOwn(PLAN_PRICE, plan)) return { ok: false, code: "invalid_plan" };
  const price = env[PLAN_PRICE[plan]];
  if (typeof price !== "string" || !PRICE.test(price)) return { ok: false, code: "billing_off" };
  if (typeof accountId !== "string" || !accountId) return { ok: false, code: "sign_in_required" };
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    client_reference_id: accountId,
    "subscription_data[metadata][account_id]": accountId,
    success_url: origin + "/?billing=success",
    cancel_url: origin + "/?billing=cancel",
  });
  if (customer !== null) {
    if (!CUSTOMER.test(customer)) return { ok: false, code: "billing_off" };
    form.set("customer", customer);
  }
  return stripePost({ env, url: API, form, hostPrefix: "https://checkout.stripe.com/", fetchImpl });
}

// One bounded, timed POST to Stripe. The reply must be test mode and carry
// a URL on the expected Stripe host; anything else is provider_error.
async function stripePost({ env, url, form, hostPrefix, fetchImpl }) {
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.STRIPE_SECRET_KEY,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Never follow a redirect with the Stripe key attached: a 3xx is refused.
      redirect: "error",
    });
    const text = await readBounded(res);
    if (!res.ok) return { ok: false, code: "provider_error" };
    const data = JSON.parse(text);
    if (data?.livemode !== false) return { ok: false, code: "not_test_mode" };
    if (typeof data.url !== "string" || !data.url.startsWith(hostPrefix))
      return { ok: false, code: "provider_error" };
    return { ok: true, url: data.url };
  } catch {
    return { ok: false, code: "provider_error" };
  }
}

const PORTAL_API = "https://api.stripe.com/v1/billing_portal/sessions";

// Opens Stripe's customer portal (change card, cancel, invoices) for the
// account's own test-mode customer. Only the customer recorded by the
// verified webhook is used; an account without one gets no_subscription.
// The account's own test-mode Stripe customer, as recorded by the verified
// webhook. Shared by the portal route and the plans response, so the
// "Manage billing" button shows exactly when the route would accept it.
// Returns { customer } (null when there is none) or { error }.
// With a session ({ digest, now }) the customer is read in the same statement
// that proves the session is still live: unrevoked and unexpired, issued by the
// public sign-in (it has a public_oauth_session_links row), and owned by an
// account that is still active (closure deactivates it and revokes sessions).
// A legacy session with no link row gets no customer.
export async function portalCustomer(db, accountId, session = null) {
  if (typeof accountId !== "string" || !accountId) return { customer: null };
  try {
    // Fresh trusted time for every lookup; invalid or rolled-back time fails closed.
    let at = null;
    if (session) {
      at = session.clock();
      if (!Number.isSafeInteger(at) || at < 0 || at < (session.last ?? 0))
        return { customer: null, live: false };
      session.last = at;
    }
    if (!session) return { customer: null, live: false };
    const row = await db
      .prepare(
        `SELECT e.stripe_customer FROM auth_account_sessions s
             JOIN public_oauth_session_links l ON l.digest = s.digest
             JOIN auth_accounts a ON a.id = s.account_id
             LEFT JOIN account_entitlements e ON e.account_id = s.account_id AND e.source = 'stripe_test'
             WHERE s.digest = ?1 AND s.account_id = ?2 AND s.revoked = 0 AND a.active = 1
               AND s.expires_at > ?3`,
      )
      .bind(session.digest, accountId, at)
      .first();
    const customer = row?.stripe_customer;
    return {
      customer: typeof customer === "string" && CUSTOMER.test(customer) ? customer : null,
      live: Boolean(row),
    };
  } catch {
    return { error: "plan_unavailable" };
  }
}

export async function createPortal({ env, db, accountId, origin, fetchImpl = fetch, session }) {
  if (!billingEnabled(env)) return { ok: false, code: "billing_off" };
  if (typeof accountId !== "string" || !accountId) return { ok: false, code: "sign_in_required" };
  // No caller can dispatch on a raw account id alone: a live session is required.
  if (!session || typeof session.clock !== "function" || typeof session.digest !== "string")
    return { ok: false, code: "sign_in_required" };
  // Fresh session and customer lookup immediately before the external call.
  const found = await portalCustomer(db, accountId, session);
  if (found.error) return { ok: false, code: found.error };
  if (!found.live) return { ok: false, code: "sign_in_required" };
  const customer = found.customer;
  if (!customer) return { ok: false, code: "no_subscription" };
  const form = new URLSearchParams({ customer, return_url: origin + "/?billing=portal" });
  const out = await stripePost({
    env,
    url: PORTAL_API,
    form,
    hostPrefix: "https://billing.stripe.com/",
    fetchImpl,
  });
  if (!out.ok) return out;
  // The session may have ended, or the customer changed, while Stripe worked:
  // revalidate before the portal URL leaves the server.
  const after = await portalCustomer(db, accountId, session);
  if (after.error) return { ok: false, code: after.error };
  if (!after.live || after.customer !== customer) return { ok: false, code: "sign_in_required" };
  return out;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function equalHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Verifies a Stripe-Signature header ("t=...,v1=...") over the raw body:
// HMAC-SHA256 of "t.body" with the endpoint secret, any v1 may match, and t
// must be within the tolerance of now.
export async function verifySignature(payload, header, secret, nowMs) {
  if (typeof payload !== "string" || typeof header !== "string" || typeof secret !== "string")
    return false;
  let t = null;
  const signatures = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t" && /^\d{1,12}$/.test(v ?? "")) t = Number(v);
    if (k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "")) signatures.push(v);
  }
  if (t === null || !signatures.length) return false;
  if (Math.abs(nowMs / 1000 - t) > SIGNATURE_TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + payload)),
  );
  return signatures.some((s) => equalHex(s, expected));
}

const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);
// Stripe status -> our status. past_due keeps a short grace (entitlements
// PAST_DUE_GRACE_MS) while Stripe retries the card. unpaid (retries used
// up) and paused (trial ended with no card) end access. incomplete (first
// payment not done yet) grants nothing and is ignored; it becomes active or
// incomplete_expired later.
const STATUS = {
  active: "active",
  trialing: "trialing",
  past_due: "past_due",
  unpaid: "canceled",
  paused: "canceled",
  canceled: "canceled",
  incomplete_expired: "canceled",
};

// The single plan the subscription's items sell, or null when there are no
// items, more than one plan, or any price we don't sell (fail closed).
function planFromItems(env, sub) {
  const items = sub.items?.data;
  if (!Array.isArray(items) || !items.length) return null;
  const plans = new Set(items.map((item) => planFromPrice(env, item?.price?.id)));
  if (plans.size !== 1 || plans.has(null)) return null;
  return [...plans][0];
}

// Maps a subscription event to an entitlement row, or null to ignore it.
// The account comes from metadata (set by our checkout); the plan comes from
// the subscription's price ids against STRIPE_PRICE_CREATOR / _PRO.
export function entitlementFromEvent(event, env) {
  if (!event || event.livemode !== false || !SUBSCRIPTION_EVENTS.has(event.type)) return null;
  const sub = event.data?.object;
  if (!sub || sub.object !== "subscription") return null;
  const accountId = sub.metadata?.account_id;
  if (typeof accountId !== "string" || !accountId) return null;
  const plan = planFromItems(env, sub);
  if (!plan) return null;
  const status = event.type === "customer.subscription.deleted" ? "canceled" : STATUS[sub.status];
  if (!status) return null;
  // Newer API versions report the period on the subscription item.
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  if (!Number.isSafeInteger(end) || end <= 0) return null;
  if (!Number.isSafeInteger(event.created) || event.created <= 0) return null;
  return {
    accountId,
    plan,
    status,
    periodEnd: end * 1000,
    customer: typeof sub.customer === "string" ? sub.customer : null,
    subscription: typeof sub.id === "string" ? sub.id : null,
    eventAt: event.created * 1000,
  };
}

// Applies one verified event. Idempotent: the event id is recorded in the
// same batch as the entitlement write, and an older event never overwrites
// a newer one (Stripe can deliver out of order). Returns a fixed code.
//
// A test event only ever writes a stripe_test row: a founder or stripe_live
// grant is never overwritten. It also only updates the row for the same
// subscription, or a row whose subscription has ended, so a late event for
// an old, canceled subscription can't end a newer one.
//
// Ordering: Stripe's event.created has one-second resolution. Two events for
// the same subscription in the same second are applied in delivery order
// (">="); the later delivery is the one Stripe sent last.
export async function applyEvent(db, event, nowMs, env = {}) {
  if (typeof event?.id !== "string" || !/^evt_[A-Za-z0-9]{8,64}$/.test(event.id))
    return "invalid_event";
  if (event.livemode !== false) return "not_test_mode";
  const seen = await db
    .prepare("SELECT 1 AS seen FROM billing_events WHERE event_id = ?1")
    .bind(event.id)
    .all();
  if (seen?.results?.length) return "duplicate";
  const row = entitlementFromEvent(event, env);
  const record = db
    .prepare(
      "INSERT OR IGNORE INTO billing_events (event_id, type, received_at) VALUES (?1, ?2, ?3)",
    )
    .bind(event.id, String(event.type).slice(0, 64), nowMs);
  if (!row) {
    await db.batch([record]);
    return "ignored";
  }
  const upsert = db
    .prepare(
      `INSERT INTO account_entitlements
        (account_id, plan, status, source, current_period_end, stripe_customer, stripe_subscription, updated_at)
       SELECT ?1, ?2, ?3, 'stripe_test', ?4, ?5, ?6, ?7
       WHERE EXISTS (SELECT 1 FROM auth_accounts WHERE id = ?1)
         AND NOT EXISTS (SELECT 1 FROM billing_events WHERE event_id = ?8)
       ON CONFLICT (account_id) DO UPDATE SET
         plan = excluded.plan, status = excluded.status, source = excluded.source,
         current_period_end = excluded.current_period_end,
         stripe_customer = excluded.stripe_customer,
         stripe_subscription = excluded.stripe_subscription,
         updated_at = excluded.updated_at
       WHERE account_entitlements.source = 'stripe_test'
         AND (account_entitlements.stripe_subscription IS excluded.stripe_subscription
              OR account_entitlements.status = 'canceled'
              OR account_entitlements.current_period_end <= ?9)
         AND excluded.updated_at >= account_entitlements.updated_at`,
    )
    .bind(
      row.accountId,
      row.plan,
      row.status,
      row.periodEnd,
      row.customer,
      row.subscription,
      row.eventAt,
      event.id,
      nowMs,
    );
  // Upsert first (it checks the event isn't recorded yet), then record it.
  await db.batch([upsert, record]);
  return "applied";
}

// Worker routes. Both sit outside the founder pilot token: checkout needs a
// signed-in account and a same-origin request; the webhook needs a valid
// Stripe signature. Fixed error codes only.
const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const isBillingPath = (path) =>
  path === "/api/billing/plans" ||
  path === "/api/billing/checkout" ||
  path === "/api/billing/portal" ||
  path === "/api/stripe/webhook";

export async function handleBilling(req, env, { fetchImpl = fetch, now: fixed, clock } = {}) {
  // Every protected lookup reads the clock again; a fixed `now` is for tests only.
  const tick = clock ?? (typeof fixed === "number" ? () => fixed : Date.now);
  const now = tick();
  const path = new URL(req.url).pathname;
  if (!billingEnabled(env) || !env.DB) return reply(404, { error: "not_found" });
  // The first trusted tick must be sane before any auth or protected work.
  if (!Number.isSafeInteger(now) || now < 0) return reply(503, { error: "clock_unavailable" });
  if (path === "/api/billing/plans") {
    // Plans for the upgrade screen, plus the caller's current plan when
    // signed in. Read-only; an unreadable plan store reports known:false.
    if (req.method !== "GET") return reply(405, { error: "method" });
    const accountId = await accountFromRequest(req, env.DB, now);
    const current = accountId ? await readPlan(env.DB, accountId, now, env) : null;
    // Only a yes/no leaves the server; the customer id never does.
    const token = accountId ? readSessionCookie(req.headers.get("cookie")) : null;
    const digest = token ? await digestToken(token) : null;
    const portal =
      accountId && digest
        ? await portalCustomer(env.DB, accountId, { digest, clock: tick, last: now })
        : { customer: null };
    return reply(200, {
      mode: "test",
      signedIn: Boolean(accountId),
      plan: current ? current.plan : null,
      known: current ? current.known && !portal.error : true,
      canManageBilling: Boolean(portal.customer),
      plans: publicPlans(),
    });
  }
  if (req.method !== "POST") return reply(405, { error: "method" });
  if (path === "/api/billing/portal") {
    if (!allowSessionMutation(req, env.STUDIO_ORIGIN)) return reply(403, { error: "forbidden" });
    const accountId = await accountFromRequest(req, env.DB, now);
    if (!accountId) return reply(401, { error: "sign_in_required" });
    const token = readSessionCookie(req.headers.get("cookie"));
    const digest = token ? await digestToken(token) : null;
    if (!digest) return reply(401, { error: "sign_in_required" });
    const out = await createPortal({
      env,
      db: env.DB,
      accountId,
      origin: env.STUDIO_ORIGIN,
      fetchImpl,
      session: { digest, clock: tick, last: now },
    });
    if (!out.ok)
      return reply(
        out.code === "sign_in_required"
          ? 401
          : out.code === "no_subscription"
            ? 404
            : out.code === "plan_unavailable"
              ? 503
              : 502,
        { error: out.code },
      );
    return reply(200, { url: out.url });
  }
  if (path === "/api/billing/checkout") {
    if (!allowSessionMutation(req, env.STUDIO_ORIGIN)) return reply(403, { error: "forbidden" });
    const accountId = await accountFromRequest(req, env.DB, now);
    if (!accountId) return reply(401, { error: "sign_in_required" });
    let body;
    try {
      const text = await req.text();
      if (text.length > 1024) throw Error("big");
      body = JSON.parse(text);
    } catch {
      return reply(400, { error: "invalid_request" });
    }
    if (!Object.hasOwn(PLAN_PRICE, body?.plan)) return reply(400, { error: "invalid_plan" });
    // One subscription per account: a current plan (from any source) is
    // changed or canceled in the billing portal, never by a second checkout.
    const state = await billingState(env.DB, accountId, now);
    if (state.unknown) return reply(503, { error: "store_error" });
    if (state.current)
      return reply(409, {
        error: state.source === "stripe_test" ? "already_subscribed" : "plan_granted",
      });
    const out = await createCheckout({
      env,
      accountId,
      plan: body.plan,
      origin: env.STUDIO_ORIGIN,
      customer: state.customer,
      fetchImpl,
    });
    if (!out.ok)
      return reply(out.code === "invalid_plan" ? 400 : out.code === "billing_off" ? 404 : 502, {
        error: out.code,
      });
    return reply(200, { url: out.url });
  }
  // Webhook: raw body, bounded, verified before parsing.
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BODY)
    return reply(413, { error: "too_large" });
  let payload;
  try {
    payload = await req.text();
  } catch {
    return reply(400, { error: "invalid_request" });
  }
  if (payload.length > MAX_WEBHOOK_BODY) return reply(413, { error: "too_large" });
  const ok = await verifySignature(
    payload,
    req.headers.get("stripe-signature"),
    env.STRIPE_WEBHOOK_SECRET,
    now,
  );
  if (!ok) return reply(400, { error: "invalid_signature" });
  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return reply(400, { error: "invalid_request" });
  }
  try {
    const result = await applyEvent(env.DB, event, now, env);
    if (result === "invalid_event" || result === "not_test_mode")
      return reply(400, { error: result });
    return reply(200, { received: true, result });
  } catch {
    // Stripe retries a non-2xx delivery, so a store failure isn't lost.
    console.warn("Liveward billing webhook", "store_error");
    return reply(500, { error: "store_error" });
  }
}
