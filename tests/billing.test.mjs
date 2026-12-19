import assert from "node:assert/strict";
import test from "node:test";
import { upgradeView } from "../public/upgrade.js";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import {
  applyEvent,
  billingEnabled,
  createCheckout,
  createPortal,
  entitlementFromEvent,
  handleBilling,
  verifySignature,
} from "../src/billing.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { readPlan } from "../src/entitlements.mjs";

const NOW = Date.UTC(2026, 11, 12, 12);
const S = Math.floor(NOW / 1000);
const ORIGIN = "https://studio.example";
const ENV = {
  STRIPE_MODE: "test",
  STRIPE_SECRET_KEY: "sk_test_" + "k".repeat(24),
  STRIPE_WEBHOOK_SECRET: "whsec_" + "w".repeat(32),
  STRIPE_PRICE_CREATOR: "price_creator123",
  STRIPE_PRICE_PRO: "price_pro123456",
  STUDIO_ORIGIN: ORIGIN,
};
const TOKEN = "a".repeat(42) + "A";
const migration = (n) => readFileSync(new URL("../migrations/" + n, import.meta.url), "utf8");

async function d1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const m of [
    "0007_google_auth_test.sql",
    "0008_entitlements.sql",
    "0009_billing_events.sql",
    "0012_public_google_oauth.sql",
  ])
    sqlite.exec(migration(m));
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-1', 'google', 'sub-1', 1)").run();
  sqlite
    .prepare("INSERT INTO auth_account_sessions VALUES (?, 'acct-1', ?, 0)")
    .run(await digestToken(TOKEN), NOW + 3600000);
  // The seeded session came from the public sign-in: it has a provenance link.
  sqlite
    .prepare("INSERT INTO public_oauth_challenges VALUES ('intent-1', 'b1', ?, ?, 0)")
    .run(NOW - 60000, NOW + 60000);
  sqlite
    .prepare(
      "INSERT INTO public_oauth_flows VALUES ('state-1', 'intent-1', 'tok-1', 'b1', 'v', 'n', ?, ?, 2)",
    )
    .run(NOW - 60000, NOW + 60000);
  sqlite
    .prepare("INSERT INTO public_oauth_session_links VALUES ('state-1', ?)")
    .run(await digestToken(TOKEN));
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind: (...p) => statement(sql, p),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => ({
      success: true,
      meta: { changes: sqlite.prepare(sql).run(...params).changes },
    }),
  });
  const db = {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      sqlite.exec("BEGIN");
      try {
        for (const s of list) sqlite.prepare(s.sql).run(...s.params);
        sqlite.exec("COMMIT");
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { sqlite, db };
}
const sign = (payload, t = S, secret = ENV.STRIPE_WEBHOOK_SECRET) =>
  "t=" +
  t +
  ",v1=" +
  createHmac("sha256", secret)
    .update(t + "." + payload)
    .digest("hex");
const subEvent = (over = {}, sub = {}) => ({
  id: "evt_" + (over.n ?? "test0001"),
  type: "customer.subscription.updated",
  livemode: false,
  created: S,
  data: {
    object: {
      object: "subscription",
      id: "sub_123",
      customer: "cus_123",
      status: "active",
      metadata: { account_id: "acct-1" },
      items: {
        data: [{ current_period_end: S + 30 * 86400, price: { id: ENV.STRIPE_PRICE_PRO } }],
      },
      ...sub,
    },
  },
  ...over,
});
const webhook = (payload, signature, env) =>
  handleBilling(
    new Request(ORIGIN + "/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": signature, "content-type": "application/json" },
      body: payload,
    }),
    env,
    { now: NOW },
  );

test("billing is test mode only and off without every setting", () => {
  assert.equal(billingEnabled(ENV), true);
  for (const change of [
    { STRIPE_MODE: undefined },
    { STRIPE_MODE: "live" },
    { STRIPE_SECRET_KEY: "sk_live_" + "k".repeat(24) },
    { STRIPE_SECRET_KEY: undefined },
    { STRIPE_WEBHOOK_SECRET: "nope" },
  ])
    assert.equal(billingEnabled({ ...ENV, ...change }), false, JSON.stringify(change));
});

test("webhook signatures: valid, tampered, stale, wrong secret, malformed", async () => {
  const body = JSON.stringify(subEvent());
  const secret = ENV.STRIPE_WEBHOOK_SECRET;
  assert.equal(await verifySignature(body, sign(body), secret, NOW), true);
  assert.equal(await verifySignature(body + " ", sign(body), secret, NOW), false);
  assert.equal(await verifySignature(body, sign(body, S - 301), secret, NOW), false);
  assert.equal(await verifySignature(body, sign(body, S, "whsec_other"), secret, NOW), false);
  assert.equal(await verifySignature(body, "t=" + S, secret, NOW), false);
  assert.equal(await verifySignature(body, null, secret, NOW), false);
  // Any one matching v1 is enough (Stripe sends several during rotation).
  const two = sign(body).replace("v1=", "v1=" + "0".repeat(64) + ",v1=");
  assert.equal(await verifySignature(body, two, secret, NOW), true);
});

test("subscription events map to entitlements; anything else is ignored", () => {
  const row = entitlementFromEvent(subEvent(), ENV);
  assert.deepEqual(row, {
    accountId: "acct-1",
    plan: "pro",
    status: "active",
    periodEnd: (S + 30 * 86400) * 1000,
    customer: "cus_123",
    subscription: "sub_123",
    eventAt: NOW,
  });
  assert.equal(
    entitlementFromEvent(subEvent({ type: "customer.subscription.deleted" }), ENV).status,
    "canceled",
  );
  assert.equal(entitlementFromEvent(subEvent({}, { status: "past_due" }), ENV).status, "past_due");
  for (const ended of ["unpaid", "paused", "incomplete_expired"])
    assert.equal(entitlementFromEvent(subEvent({}, { status: ended }), ENV).status, "canceled");
  assert.equal(
    entitlementFromEvent(subEvent({}, { current_period_end: S + 5 }), ENV).periodEnd,
    (S + 5) * 1000,
  );
  const item = (id) => ({ current_period_end: S + 99, price: { id } });
  for (const bad of [
    subEvent({ livemode: true }),
    subEvent({ type: "invoice.paid" }),
    subEvent({}, { metadata: {} }),
    subEvent({}, { status: "incomplete" }),
    subEvent({}, { items: { data: [] } }),
    // Unknown, missing or mixed prices fail closed.
    subEvent({}, { items: { data: [item("price_unknown999")] } }),
    subEvent({}, { items: { data: [{ current_period_end: S + 99 }] } }),
    subEvent({}, { items: { data: [item(ENV.STRIPE_PRICE_PRO), item(ENV.STRIPE_PRICE_CREATOR)] } }),
    subEvent({}, { items: { data: [item(ENV.STRIPE_PRICE_PRO), item("price_unknown999")] } }),
  ])
    assert.equal(entitlementFromEvent(bad, ENV), null, JSON.stringify(bad).slice(0, 80));
  // Without configured prices nothing maps.
  assert.equal(entitlementFromEvent(subEvent(), {}), null);
});

test("the plan comes from the price, never from metadata (portal plan switch)", () => {
  const creator = {
    data: [{ current_period_end: S + 99, price: { id: ENV.STRIPE_PRICE_CREATOR } }],
  };
  // Metadata says pro (left over from an old checkout, or edited): the price wins.
  const switched = subEvent(
    {},
    { metadata: { account_id: "acct-1", plan: "pro" }, items: creator },
  );
  assert.equal(entitlementFromEvent(switched, ENV).plan, "creator");
  const up = subEvent({}, { metadata: { account_id: "acct-1", plan: "creator" } });
  assert.equal(entitlementFromEvent(up, ENV).plan, "pro");
});

test("the webhook grants the plan once, ignores replays and older events", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  const body = JSON.stringify(subEvent());
  let r = await webhook(body, sign(body), env);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).result, "applied");
  assert.deepEqual(await readPlan(db, "acct-1", NOW, env), { plan: "pro", known: true });
  assert.equal((await readPlan(db, "acct-1", NOW, {})).plan, "free", "test grant needs test mode");
  r = await webhook(body, sign(body), env);
  assert.equal((await r.json()).result, "duplicate");
  // An older event arriving late never overwrites the newer state.
  const older = JSON.stringify(
    subEvent({ n: "older001", created: S - 60, type: "customer.subscription.deleted" }),
  );
  r = await webhook(older, sign(older), env);
  assert.equal(r.status, 200);
  assert.deepEqual(await readPlan(db, "acct-1", NOW, env), { plan: "pro", known: true });
  // A newer cancellation ends it.
  const cancel = JSON.stringify(
    subEvent({ n: "cancel01", created: S + 60, type: "customer.subscription.deleted" }),
  );
  await webhook(cancel, sign(cancel), env);
  assert.deepEqual(await readPlan(db, "acct-1", NOW, env), { plan: "free", known: true });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM billing_events").get().n, 3);
  assert.equal(
    sqlite.prepare("SELECT source FROM account_entitlements").get().source,
    "stripe_test",
  );
});

test("the webhook refuses bad signatures, live events, unknown accounts and oversize bodies", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  const body = JSON.stringify(subEvent());
  assert.equal((await webhook(body, sign(body, S, "whsec_x"), env)).status, 400);
  const live = JSON.stringify(subEvent({ livemode: true }));
  assert.equal((await webhook(live, sign(live), env)).status, 400);
  const stranger = JSON.stringify(
    subEvent({ n: "stranger1" }, { metadata: { account_id: "acct-9", plan: "pro" } }),
  );
  assert.equal((await webhook(stranger, sign(stranger), env)).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM account_entitlements").get().n, 0);
  const big = JSON.stringify({ ...subEvent(), pad: "x".repeat(70000) });
  assert.equal((await webhook(big, sign(big), env)).status, 413);
  assert.equal((await webhook(body, sign(body), { ...env, STRIPE_MODE: undefined })).status, 404);
});

test("a store failure returns 500 so Stripe retries, and nothing is half-written", async () => {
  const { sqlite, db } = await d1();
  const failing = {
    ...db,
    batch: async (list) => {
      sqlite.exec("BEGIN");
      sqlite.prepare(list[0].sql).run(...list[0].params);
      sqlite.exec("ROLLBACK");
      throw Error("d1 down");
    },
  };
  const body = JSON.stringify(subEvent());
  const r = await webhook(body, sign(body), { ...ENV, DB: failing });
  assert.equal(r.status, 500);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM billing_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM account_entitlements").get().n, 0);
  // The retry then succeeds.
  assert.equal(
    (await (await webhook(body, sign(body), { ...ENV, DB: db })).json()).result,
    "applied",
  );
});

test("checkout: signed-in, same-origin, test mode, known plan; Stripe call is bounded", async () => {
  const { db } = await d1();
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: String(init.body), auth: init.headers.Authorization });
    return new Response(
      JSON.stringify({ livemode: false, url: "https://checkout.stripe.com/c/pay/cs_test_1" }),
    );
  };
  const checkout = (body, headers = {}, env = { ...ENV, DB: db }) =>
    handleBilling(
      new Request(ORIGIN + "/api/billing/checkout", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          Cookie: "__Host-liveward_session=" + TOKEN,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      env,
      { fetchImpl, now: NOW },
    );
  let r = await checkout({ plan: "creator" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).url, "https://checkout.stripe.com/c/pay/cs_test_1");
  const form = new URLSearchParams(sent[0].body);
  assert.equal(sent[0].url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(form.get("mode"), "subscription");
  assert.equal(form.get("line_items[0][price]"), "price_creator123");
  assert.equal(form.get("client_reference_id"), "acct-1");
  assert.equal(form.get("subscription_data[metadata][account_id]"), "acct-1");
  assert.equal(form.get("subscription_data[metadata][plan]"), null, "plan comes from the price");
  assert.equal(form.get("customer"), null, "no customer yet");
  assert.equal(form.get("success_url"), ORIGIN + "/?billing=success");
  assert.equal((await checkout({ plan: "gold" })).status, 400);
  assert.equal((await checkout({ plan: "pro" }, { Cookie: "" })).status, 401);
  assert.equal((await checkout({ plan: "pro" }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await checkout({ plan: "pro" }, { "X-Liveward-Mutation": "" })).status, 403);
  assert.equal(sent.length, 1, "refusals never call Stripe");
  // A live-mode session or a non-Stripe URL is refused.
  const liveFetch = async () =>
    new Response(JSON.stringify({ livemode: true, url: "https://checkout.stripe.com/x" }));
  assert.deepEqual(
    await createCheckout({
      env: ENV,
      accountId: "acct-1",
      plan: "pro",
      origin: ORIGIN,
      fetchImpl: liveFetch,
    }),
    { ok: false, code: "not_test_mode" },
  );
  const oddFetch = async () =>
    new Response(JSON.stringify({ livemode: false, url: "https://evil.example/pay" }));
  assert.equal(
    (
      await createCheckout({
        env: ENV,
        accountId: "acct-1",
        plan: "pro",
        origin: ORIGIN,
        fetchImpl: oddFetch,
      })
    ).code,
    "provider_error",
  );
  const bigFetch = async () => new Response("x".repeat(70000));
  assert.equal(
    (
      await createCheckout({
        env: ENV,
        accountId: "acct-1",
        plan: "pro",
        origin: ORIGIN,
        fetchImpl: bigFetch,
      })
    ).code,
    "provider_error",
  );
});

test("the worker routes billing paths only when billing is on", async () => {
  const r = await worker.fetch(
    new Request("https://studio.example/api/stripe/webhook", { method: "POST", body: "{}" }),
    {},
  );
  assert.equal(r.status, 404);
  const pilot = await worker.fetch(
    new Request("https://studio.example/api/billing/checkout", { method: "POST", body: "{}" }),
    { PILOT_TOKEN: "p".repeat(40) },
  );
  assert.equal(pilot.status, 404);
});

test("applyEvent: invalid ids, live events and duplicates never touch the plan", async () => {
  const { sqlite, db } = await d1();
  assert.equal(await applyEvent(db, { ...subEvent(), id: "nope" }, NOW), "invalid_event");
  assert.equal(await applyEvent(db, subEvent({ livemode: true }), NOW), "not_test_mode");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM billing_events").get().n, 0);
  const ignored = subEvent({ n: "other001", type: "invoice.paid" });
  assert.equal(await applyEvent(db, ignored, NOW), "ignored");
  assert.equal(await applyEvent(db, ignored, NOW), "duplicate");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM account_entitlements").get().n, 0);
});

test("plans endpoint: off is 404; signed out lists plans; signed in shows the plan", async () => {
  const { sqlite, db } = await d1();
  const get = (env, cookie) =>
    handleBilling(
      new Request(ORIGIN + "/api/billing/plans", { headers: cookie ? { cookie } : {} }),
      env,
      { now: NOW },
    );
  assert.equal((await get({ DB: db })).status, 404);
  const out = await (await get({ ...ENV, DB: db })).json();
  assert.equal(out.signedIn, false);
  assert.equal(out.plan, null);
  assert.deepEqual(
    out.plans.map((p) => p.id),
    ["free", "creator", "pro"],
  );
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, updated_at) VALUES ('acct-1', 'creator', 'active', 'stripe_test', ?, ?)",
    )
    .run(NOW + 86400000, NOW);
  const cookie = "__Host-liveward_session=" + TOKEN;
  const mine = await (await get({ ...ENV, DB: db }, cookie)).json();
  assert.deepEqual([mine.signedIn, mine.plan, mine.known], [true, "creator", true]);
  assert.equal(mine.canManageBilling, false, "no recorded Stripe customer");
  assert.equal(out.canManageBilling, false, "signed out");
  const post = await handleBilling(
    new Request(ORIGIN + "/api/billing/plans", { method: "POST" }),
    { ...ENV, DB: db },
    { now: NOW },
  );
  assert.equal(post.status, 405);
});

test("portal: own test-mode customer only, signed-in and same-origin; Stripe URL checked", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  const calls = [];
  let stripeReply = { livemode: false, url: "https://billing.stripe.com/p/session/test_1" };
  const fetchImpl = async (url, init) => {
    calls.push([url, String(init.body)]);
    return new Response(JSON.stringify(stripeReply), { status: 200 });
  };
  const portal = (headers = {}) =>
    handleBilling(
      new Request(ORIGIN + "/api/billing/portal", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          cookie: "__Host-liveward_session=" + TOKEN,
          ...headers,
        },
        body: "{}",
      }),
      env,
      { now: NOW, fetchImpl },
    );
  assert.equal((await portal()).status, 404, "no subscription yet");
  assert.equal(calls.length, 0);
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?, 'cus_abc123', ?)",
    )
    .run(NOW + 86400000, NOW);
  const ok = await portal();
  assert.deepEqual([ok.status, await ok.json()], [200, { url: stripeReply.url }]);
  assert.equal(calls[0][0], "https://api.stripe.com/v1/billing_portal/sessions");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0][1])), {
    customer: "cus_abc123",
    return_url: ORIGIN + "/?billing=portal",
  });
  assert.equal((await portal({ cookie: "" })).status, 401);
  assert.equal((await portal({ Origin: "https://evil.example" })).status, 403);
  stripeReply = { livemode: true, url: "https://billing.stripe.com/p/session/live_1" };
  assert.equal((await portal()).status, 502, "live-mode reply refused");
  stripeReply = { livemode: false, url: "https://evil.example/" };
  assert.equal((await portal()).status, 502, "foreign URL refused");
  sqlite.exec("UPDATE account_entitlements SET source = 'founder'");
  assert.equal((await portal()).status, 404, "founder grants have no Stripe portal");
});

test("portal is 404 while billing is off, signed in or not, and never calls Stripe", async () => {
  const { db } = await d1();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response("{}");
  };
  for (const off of [
    { STRIPE_MODE: undefined },
    { STRIPE_MODE: "live" },
    { STRIPE_SECRET_KEY: undefined },
  ])
    for (const cookie of ["__Host-liveward_session=" + TOKEN, ""]) {
      const r = await handleBilling(
        new Request(ORIGIN + "/api/billing/portal", {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
            cookie,
          },
          body: "{}",
        }),
        { ...ENV, ...off, DB: db },
        { now: NOW, fetchImpl },
      );
      assert.equal(r.status, 404, JSON.stringify(off) + (cookie ? " signed in" : " signed out"));
    }
  assert.equal(calls.length, 0);
});

test("Manage billing shows exactly when the portal route accepts the account", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db, STUDIO_ORIGIN: ORIGIN };
  const cookie = "__Host-liveward_session=" + TOKEN;
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({ livemode: false, url: "https://billing.stripe.com/p/session/test_1" }),
      { status: 200 },
    );
  const plans = async () =>
    (
      await handleBilling(
        new Request(ORIGIN + "/api/billing/plans", { headers: { cookie } }),
        env,
        {
          now: NOW,
        },
      )
    ).json();
  const portal = async () =>
    (
      await handleBilling(
        new Request(ORIGIN + "/api/billing/portal", {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
            cookie,
          },
          body: "{}",
        }),
        env,
        { now: NOW, fetchImpl },
      )
    ).status;
  const put = (source, customer) => {
    sqlite.prepare("DELETE FROM account_entitlements").run();
    sqlite
      .prepare(
        "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', ?, ?, ?, ?)",
      )
      .run(source, NOW + 86400000, customer, NOW);
  };
  // Founder-granted Pro: the plan shows, but there is nothing to manage.
  put("founder", null);
  const granted = await plans();
  assert.deepEqual([granted.plan, granted.canManageBilling], ["pro", false]);
  assert.equal(await portal(), 404);
  const grantedView = upgradeView(granted);
  assert.equal(grantedView.cards.find((c) => c.id === "pro").current, true);
  assert.equal(grantedView.cards.find((c) => c.id === "pro").action, null);
  // A founder row carrying a customer id still has no test subscription.
  put("founder", "cus_abc123");
  assert.equal((await plans()).canManageBilling, false);
  assert.equal(await portal(), 404);
  // A Stripe test subscriber: the button shows and the route accepts.
  put("stripe_test", "cus_abc123");
  const subscriber = await plans();
  assert.deepEqual([subscriber.plan, subscriber.canManageBilling], ["pro", true]);
  assert.equal(await portal(), 200);
  assert.equal(upgradeView(subscriber).cards.find((c) => c.id === "pro").action.kind, "portal");
  assert.doesNotMatch(JSON.stringify(subscriber), /cus_/, "the customer id never leaves");
});

const checkoutWith = (db, fetchImpl) =>
  handleBilling(
    new Request(ORIGIN + "/api/billing/checkout", {
      method: "POST",
      headers: {
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        Cookie: "__Host-liveward_session=" + TOKEN,
      },
      body: JSON.stringify({ plan: "pro" }),
    }),
    { ...ENV, DB: db },
    { fetchImpl, now: NOW },
  );
const grant = (sqlite, source, status = "active", end = NOW + 86400000, customer = null) =>
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO account_entitlements VALUES ('acct-1', 'creator', ?, ?, ?, ?, ?, ?)",
    )
    .run(status, source, end, customer, customer ? "sub_old" : null, NOW - 1000);

test("checkout refuses a second subscription and reuses the customer after it ends", async () => {
  const { sqlite, db } = await d1();
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(new URLSearchParams(String(init.body)));
    return new Response(
      JSON.stringify({ livemode: false, url: "https://checkout.stripe.com/c/pay/cs_test_2" }),
    );
  };
  // A current test subscription: typed refusal, no Stripe call.
  grant(sqlite, "stripe_test", "active", NOW + 86400000, "cus_abc123");
  let r = await checkoutWith(db, fetchImpl);
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: "already_subscribed" });
  // past_due and trialing are still current.
  for (const status of ["past_due", "trialing"]) {
    grant(sqlite, "stripe_test", status, NOW + 86400000, "cus_abc123");
    assert.equal((await checkoutWith(db, fetchImpl)).status, 409, status);
  }
  // past_due after its period end but inside the grace still holds the
  // plan, so it is still current; after the grace it has ended.
  grant(sqlite, "stripe_test", "past_due", NOW - 86400000, "cus_abc123");
  assert.equal((await checkoutWith(db, fetchImpl)).status, 409, "past_due in grace");
  // A founder or live grant is never stacked with a test subscription.
  for (const source of ["founder", "stripe_live"]) {
    grant(sqlite, source);
    r = await checkoutWith(db, fetchImpl);
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: "plan_granted" });
  }
  assert.equal(sent.length, 0, "refusals never call Stripe");
  // Ended (canceled, or past its period): checkout again, same customer.
  grant(sqlite, "stripe_test", "canceled", NOW + 86400000, "cus_abc123");
  assert.equal((await checkoutWith(db, fetchImpl)).status, 200);
  grant(sqlite, "stripe_test", "active", NOW - 1, "cus_abc123");
  assert.equal((await checkoutWith(db, fetchImpl)).status, 200);
  assert.deepEqual(
    sent.map((f) => f.get("customer")),
    ["cus_abc123", "cus_abc123"],
  );
  // A founder row's (absent) customer is never reused; a read failure fails closed.
  const broken = {
    ...db,
    prepare: (sql) =>
      sql.includes("account_entitlements")
        ? { bind: () => ({ first: () => Promise.reject(Error("d1 down")) }) }
        : db.prepare(sql),
  };
  assert.equal((await checkoutWith(broken, fetchImpl)).status, 503);
  assert.equal(sent.length, 2);
});

test("a test webhook never overwrites a founder or live grant", async () => {
  for (const [source, status] of [
    ["founder", "active"],
    ["stripe_live", "active"],
    // Even an ended founder or live row is left alone: only a person or the
    // live webhook changes it.
    ["founder", "canceled"],
    ["stripe_live", "canceled"],
  ]) {
    const { sqlite, db } = await d1();
    const env = { ...ENV, DB: db };
    grant(sqlite, source, status);
    for (const [n, type] of [
      ["late0001", "customer.subscription.updated"],
      ["late0002", "customer.subscription.deleted"],
    ]) {
      const body = JSON.stringify(subEvent({ n, type, created: S + 60 }));
      assert.equal((await webhook(body, sign(body), env)).status, 200);
    }
    const row = sqlite.prepare("SELECT plan, status, source FROM account_entitlements").get();
    assert.deepEqual({ ...row }, { plan: "creator", status, source }, source + " " + status);
  }
});

test("a late event for an old subscription never ends the current one", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  // The account's first subscription ended; a new one (sub_123) is active.
  grant(sqlite, "stripe_test", "canceled", NOW + 86400000, "cus_abc123");
  const fresh = JSON.stringify(subEvent({ n: "fresh001" }));
  await webhook(fresh, sign(fresh), env);
  assert.deepEqual(await readPlan(db, "acct-1", NOW, env), { plan: "pro", known: true });
  // A newer-stamped event for the old subscription arrives: ignored.
  const stale = JSON.stringify(
    subEvent(
      { n: "stale001", created: S + 60, type: "customer.subscription.deleted" },
      { id: "sub_old" },
    ),
  );
  assert.equal((await webhook(stale, sign(stale), env)).status, 200);
  assert.deepEqual(await readPlan(db, "acct-1", NOW, env), { plan: "pro", known: true });
  assert.equal(
    sqlite.prepare("SELECT stripe_subscription AS s FROM account_entitlements").get().s,
    "sub_123",
  );
});

test("portal: a session must be live public sign-in, fresh before and after the Stripe call; redirects refused", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?, 'cus_abc123', ?)",
    )
    .run(NOW + 86400000, NOW);
  const calls = [];
  let during = () => {};
  let seen = null;
  const fetchImpl = async (url, init) => {
    calls.push(url);
    seen = init;
    during();
    return new Response(
      JSON.stringify({ livemode: false, url: "https://billing.stripe.com/p/session/test_1" }),
      { status: 200 },
    );
  };
  const portal = (now = NOW) =>
    handleBilling(
      new Request(ORIGIN + "/api/billing/portal", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          cookie: "__Host-liveward_session=" + TOKEN,
        },
        body: "{}",
      }),
      env,
      { now, fetchImpl },
    );
  const reset = () => {
    calls.length = 0;
    during = () => {};
  };
  assert.equal((await portal()).status, 200);
  assert.equal(seen.redirect, "error", "an upstream redirect is never followed");
  // A redirect makes the real fetch throw; the route reports a provider error.
  const redirecting = await handleBilling(
    new Request(ORIGIN + "/api/billing/portal", {
      method: "POST",
      headers: {
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        cookie: "__Host-liveward_session=" + TOKEN,
      },
      body: "{}",
    }),
    env,
    {
      now: NOW,
      fetchImpl: async () => {
        throw new TypeError("redirect mode is set to error");
      },
    },
  );
  assert.equal(redirecting.status, 502);
  // Expired session.
  reset();
  assert.equal((await portal(NOW + 3600001)).status, 401);
  assert.equal(calls.length, 0);
  // Revoked before the call.
  sqlite.exec("UPDATE auth_account_sessions SET revoked = 1");
  assert.equal((await portal()).status, 401);
  assert.equal(calls.length, 0);
  sqlite.exec("UPDATE auth_account_sessions SET revoked = 0");
  // Revoked while Stripe works: the URL is withheld.
  reset();
  during = () => sqlite.exec("UPDATE auth_account_sessions SET revoked = 1");
  const late = await portal();
  assert.equal(late.status, 401);
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(await late.json()).includes("billing.stripe.com"), false);
  sqlite.exec("UPDATE auth_account_sessions SET revoked = 0");
  // Customer changed while Stripe works.
  reset();
  during = () => sqlite.exec("UPDATE account_entitlements SET stripe_customer = 'cus_other9'");
  assert.equal((await portal()).status, 401);
  sqlite.exec("UPDATE account_entitlements SET stripe_customer = 'cus_abc123'");
  // Closure deactivates the account and revokes its sessions.
  reset();
  sqlite.exec("INSERT INTO public_account_closure_write VALUES ('acct-1')");
  assert.equal((await portal()).status, 401);
  assert.equal(calls.length, 0);
});

test("portal: a legacy session with no public sign-in link never reaches Stripe", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?, 'cus_abc123', ?)",
    )
    .run(NOW + 86400000, NOW);
  sqlite.exec("DELETE FROM public_oauth_session_links");
  let called = 0;
  const request = (path, method) =>
    new Request(ORIGIN + path, {
      method,
      headers: {
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        cookie: "__Host-liveward_session=" + TOKEN,
      },
      body: method === "POST" ? "{}" : undefined,
    });
  const fetchImpl = async () => {
    called++;
    return new Response("{}");
  };
  const out = await handleBilling(request("/api/billing/portal", "POST"), env, {
    now: NOW,
    fetchImpl,
  });
  assert.equal(out.status, 401);
  assert.equal(called, 0);
  const plans = await handleBilling(request("/api/billing/plans", "GET"), env, {
    now: NOW,
    fetchImpl,
  });
  assert.equal((await plans.json()).canManageBilling, false, "no Manage billing button either");
});

test("portal: time is read fresh on every lookup; expiry during the Stripe call, rolled-back or invalid clocks fail closed", async () => {
  const { sqlite, db } = await d1();
  const env = { ...ENV, DB: db };
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?, 'cus_abc123', ?)",
    )
    .run(NOW + 86400000, NOW);
  const expiry = NOW + 3600000;
  let called = 0;
  const run = (times, hook = () => {}) => {
    const queue = [...times];
    called = 0;
    return handleBilling(
      new Request(ORIGIN + "/api/billing/portal", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          cookie: "__Host-liveward_session=" + TOKEN,
        },
        body: "{}",
      }),
      env,
      {
        clock: () => (queue.length > 1 ? queue.shift() : queue[0]),
        fetchImpl: async () => {
          called++;
          hook();
          return new Response(
            JSON.stringify({ livemode: false, url: "https://billing.stripe.com/p/session/t_1" }),
            { status: 200 },
          );
        },
      },
    );
  };
  // Calls to the clock: the route entry, the lookup before dispatch, the lookup after.
  assert.equal((await run([NOW, NOW, NOW + 1])).status, 200);
  // Expired between the first read and the pre-dispatch lookup: no Stripe call.
  assert.equal((await run([NOW, expiry + 1, expiry + 1])).status, 401);
  assert.equal(called, 0);
  // Expired while the provider call was in flight: the URL is withheld.
  const late = await run([NOW, NOW, expiry + 1]);
  assert.equal(late.status, 401);
  assert.equal(called, 1);
  assert.equal(JSON.stringify(await late.json()).includes("billing.stripe.com"), false);
  // A clock that rolls back between lookups fails closed.
  assert.equal((await run([NOW, NOW, NOW - 1])).status, 401);
  assert.equal(called, 1);
  // The route-entry tick is part of the chain: a rollback from entry to the
  // pre-dispatch lookup, or an invalid entry tick, fails closed.
  assert.equal((await run([NOW + 500, NOW, NOW + 10])).status, 401);
  assert.equal(called, 0);
  assert.equal((await run([NaN, NOW, NOW + 10])).status, 503);
  assert.equal(called, 0);
  // Invalid time fails closed before any dispatch.
  for (const bad of [NaN, -1, 1.5, "x"]) {
    assert.equal((await run([NOW, bad, NOW])).status, 401);
    assert.equal(called, 0);
  }
});

test("createPortal refuses a raw account id with no live session", async () => {
  const { sqlite, db } = await d1();
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, stripe_customer, updated_at) VALUES ('acct-1', 'pro', 'active', 'stripe_test', ?, 'cus_abc123', ?)",
    )
    .run(NOW + 86400000, NOW);
  let called = 0;
  const out = await createPortal({
    env: { ...ENV, DB: db },
    db,
    accountId: "acct-1",
    origin: ORIGIN,
    fetchImpl: async () => {
      called++;
      return new Response("{}");
    },
  });
  assert.deepEqual([out.ok, out.code, called], [false, "sign_in_required", 0]);
});
