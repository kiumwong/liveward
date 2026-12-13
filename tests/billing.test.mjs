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
  for (const m of ["0007_google_auth_test.sql", "0008_entitlements.sql", "0009_billing_events.sql"])
    sqlite.exec(migration(m));
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-1', 'google', 'sub-1', 1)").run();
  sqlite
    .prepare("INSERT INTO auth_account_sessions VALUES (?, 'acct-1', ?, 0)")
    .run(await digestToken(TOKEN), NOW + 3600000);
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
      metadata: { account_id: "acct-1", plan: "pro" },
      items: { data: [{ current_period_end: S + 30 * 86400 }] },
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
  const row = entitlementFromEvent(subEvent());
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
    entitlementFromEvent(subEvent({ type: "customer.subscription.deleted" })).status,
    "canceled",
  );
  assert.equal(entitlementFromEvent(subEvent({}, { status: "unpaid" })).status, "past_due");
  assert.equal(
    entitlementFromEvent(subEvent({}, { current_period_end: S + 5 })).periodEnd,
    (S + 5) * 1000,
  );
  for (const bad of [
    subEvent({ livemode: true }),
    subEvent({ type: "invoice.paid" }),
    subEvent({}, { metadata: { account_id: "acct-1", plan: "gold" } }),
    subEvent({}, { metadata: {} }),
    subEvent({}, { status: "paused" }),
    subEvent({}, { items: { data: [] } }),
  ])
    assert.equal(entitlementFromEvent(bad), null, JSON.stringify(bad).slice(0, 80));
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
  assert.equal(form.get("subscription_data[metadata][plan]"), "creator");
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
