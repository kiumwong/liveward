import assert from "node:assert/strict";
import test from "node:test";
import { publicPlans } from "../src/entitlements.mjs";
import {
  mountUpgrade,
  planLines,
  returnMessage,
  statusMessage,
  safeCheckoutUrl,
  upgradeView,
  CHECKOUT_ERRORS,
} from "../public/upgrade.js";

const data = (over = {}) => ({
  signedIn: true,
  plan: "free",
  known: true,
  mode: "test",
  plans: publicPlans(),
  ...over,
});

test("plan cards describe the approved plan table and label unbuilt features", () => {
  const [free, creator, pro] = publicPlans().map(planLines);
  assert.deepEqual(free, [
    "Up to 5 site generations a day",
    "1 published site (when publishing opens)",
    "HTML export",
    'Shows a small "Made with Liveward" line at the end of your site (when publishing opens)',
  ]);
  assert.deepEqual(creator, [
    "Up to 60 site generations a month, up to 10 a day",
    "300 AI section rewrites a month (coming soon)",
    "AI images (coming soon)",
    "1 published site (when publishing opens)",
    "HTML export",
    "Remove the Liveward badge (coming soon)",
    "Custom domain (coming soon)",
  ]);
  assert.ok(pro.includes("Up to 300 site generations a month, up to 30 a day"));
  assert.ok(pro.includes("1,000 AI section rewrites a month (coming soon)"));
  assert.ok(pro.includes("5 published sites (when publishing opens)"));
  assert.ok(pro.includes("Choose any AI model for full generations (coming soon)"));
  for (const line of [...free, ...creator, ...pro]) assert.doesNotMatch(line, /undefined|NaN/);
});

test("an unknown mode or a malformed plan list shows nothing", () => {
  for (const mode of [undefined, "live", "", "Test"])
    assert.equal(upgradeView(data({ mode })), null, String(mode));
  const plans = publicPlans();
  for (const broken of [
    [{ ...plans[1], priceCents: "999" }],
    [{ ...plans[1], priceCents: 99 }],
    [{ ...plans[2], priceCents: 999 }],
    [{ ...plans[1], name: undefined }],
    [{ ...plans[1], limits: { ...plans[1].limits, generationsPerDay: NaN } }],
    [{ ...plans[1], id: "gold" }],
    [{ ...plans[1], features: null }],
    [],
  ])
    assert.equal(upgradeView(data({ plans: broken })), null);
  assert.match(upgradeView(data()).banner, /Test mode.*No real charge/);
});

test("buttons follow sign-in and the current plan; unknown plan offers nothing", () => {
  const signedOut = upgradeView(data({ signedIn: false, plan: null }));
  assert.deepEqual(
    signedOut.cards.map((c) => c.action?.kind ?? null),
    [null, null, null],
    "no dead-end sign-in button",
  );
  assert.match(signedOut.cards[1].hint, /sign-in opens soon/);
  assert.equal(
    signedOut.cards.some((c) => c.current),
    false,
  );
  const free = upgradeView(data());
  assert.deepEqual(
    free.cards.map((c) => c.action?.kind ?? null),
    [null, "checkout", "checkout"],
  );
  // A subscriber is sent to billing, never offered a second checkout.
  const creator = upgradeView(data({ plan: "creator", canManageBilling: true }));
  assert.deepEqual(
    creator.cards.map((c) => [c.id, c.current, c.action?.kind ?? null]),
    [
      ["free", false, null],
      ["creator", true, "portal"],
      ["pro", false, null],
    ],
  );
  assert.match(creator.cards[2].hint, /Manage billing/);
  assert.match(creator.cards[1].hint, /Change your card, cancel, or see invoices/);
  // After a cancel or failed payment the account is Free but still has a
  // Stripe customer: Manage billing stays on the Free card.
  const lapsed = upgradeView(data({ plan: "free", canManageBilling: true }));
  assert.deepEqual(
    lapsed.cards.map((c) => c.action?.kind ?? null),
    ["portal", "checkout", "checkout"],
  );
  assert.equal(upgradeView(data({ known: false, canManageBilling: true })).cards[0].action, null);
  const granted = upgradeView(data({ plan: "creator" }));
  assert.deepEqual(
    granted.cards.map((c) => c.action?.kind ?? null),
    [null, null, null],
    "no Manage billing unless the server says so, and no second checkout",
  );
  const unknown = upgradeView(data({ known: false }));
  assert.ok(unknown.note);
  assert.equal(
    unknown.cards.some((c) => c.action || c.current),
    false,
    "fail closed: no checkout offered and no plan badged as yours",
  );
  // A missing known flag or a plan this screen doesn't recognise is unknown,
  // never shown as Free (LW127 Muse P2).
  for (const over of [{ known: undefined }, { plan: "enterprise" }, { plan: null }]) {
    const v = upgradeView(data(over));
    assert.ok(v.note, JSON.stringify(over));
    assert.equal(
      v.cards.some((c) => c.action || c.current),
      false,
      "fail closed for " + JSON.stringify(over),
    );
  }
  assert.equal(upgradeView(data({ signedIn: false, plan: null })).note, "");
  assert.equal(upgradeView({}), null);
  assert.deepEqual(
    upgradeView(data()).cards.map((c) => c.price),
    ["$0", "$9.99/mo", "$19.99/mo"],
  );
});

test("a success return never claims a plan the server hasn't confirmed", () => {
  const unreadable = statusMessage(data({ known: false, plan: "free" }), "?billing=success");
  assert.match(unreadable, /couldn't load your current plan/);
  assert.doesNotMatch(unreadable, /Checkout finished|You're on/);
  const stillFree = statusMessage(data({ plan: "free" }), "?billing=success");
  assert.match(stillFree, /once Stripe confirms it/);
  assert.doesNotMatch(stillFree, /minute|You're on/);
  assert.match(statusMessage(data({ plan: "pro" }), "?billing=success"), /^You're on Pro\./);
  assert.match(statusMessage(data({ known: false }), "?billing=cancel"), /couldn't load/);
  assert.match(statusMessage(data(), "?billing=cancel"), /Nothing was charged/);
  assert.equal(statusMessage(data(), ""), "");
});

test("return messages and checkout URLs are allow-listed", () => {
  assert.match(returnMessage("?billing=success", "test"), /test mode/);
  assert.doesNotMatch(returnMessage("?billing=success", "test"), /minute/);
  assert.equal(returnMessage("?billing=success", undefined), "", "no mode, no success claim");
  assert.match(returnMessage("?billing=cancel"), /Nothing was charged/);
  assert.equal(returnMessage("?billing=<b>x</b>", "test"), "");
  assert.equal(safeCheckoutUrl("https://checkout.stripe.com/c/pay/cs_test_1"), true);
  assert.equal(safeCheckoutUrl("https://checkout.stripe.com.evil.example/"), false);
  assert.equal(safeCheckoutUrl("javascript:alert(1)"), false);
});

function fakeDoc() {
  const make = (tag) => ({
    tagName: tag,
    children: [],
    listeners: {},
    textContent: "",
    hidden: true,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    append(...c) {
      this.children.push(...c);
    },
    replaceChildren(...c) {
      this.children = c;
    },
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    },
  });
  const root = make("section");
  const all = (n) => [n, ...n.children.flatMap(all)];
  return {
    root,
    buttons: () => all(root).filter((n) => n.tagName === "button"),
    status: () => root.children.find((n) => n.attrs?.role === "status"),
    getElementById: (id) => (id === "upgrade" ? root : null),
    createElement: make,
  };
}
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });

test("mount stays hidden when billing is off or the request fails", async () => {
  for (const fetchImpl of [async () => json(404, {}), async () => Promise.reject(Error("down"))]) {
    const doc = fakeDoc();
    assert.equal(await mountUpgrade(doc, { fetchImpl, location: { search: "" } }), false);
    assert.equal(doc.root.hidden, true);
  }
});

test("choosing a plan posts once and opens only a Stripe checkout URL", async () => {
  const calls = [];
  const headers = [];
  let checkoutReply = json(200, { url: "https://evil.example/" });
  const fetchImpl = async (url, init) => {
    calls.push([url, init?.method ?? "GET", init?.body]);
    if (init?.method === "POST") headers.push(init.headers);
    return url === "/api/billing/plans" ? json(200, data()) : checkoutReply;
  };
  const assigned = [];
  const location = { search: "?billing=cancel", assign: (u) => assigned.push(u) };
  const doc = fakeDoc();
  assert.equal(await mountUpgrade(doc, { fetchImpl, location }), true);
  assert.equal(doc.root.hidden, false);
  assert.match(doc.status().textContent, /cancelled/);
  const [creatorButton, proButton] = doc.buttons();
  assert.equal(creatorButton.textContent, "Choose Creator");
  assert.match(doc.root.children[1].textContent, /Test mode/);
  // A second click on another card while one is in flight does nothing.
  const first = proButton.listeners.click();
  assert.equal(creatorButton.disabled, true);
  await creatorButton.listeners.click();
  await first;
  assert.deepEqual(calls.at(-1), ["/api/billing/checkout", "POST", '{"plan":"pro"}']);
  assert.deepEqual(
    headers.at(-1),
    {
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
    },
    "passes the same-origin mutation guard",
  );
  assert.deepEqual(assigned, [], "a non-Stripe URL is never opened");
  assert.match(doc.status().textContent, /Nothing was charged/);
  assert.equal(proButton.disabled, false);
  checkoutReply = json(409, { error: "already_subscribed" });
  await creatorButton.listeners.click();
  assert.equal(doc.status().textContent, CHECKOUT_ERRORS.already_subscribed);
  assert.equal(creatorButton.disabled, false);
  checkoutReply = json(200, { url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  await proButton.listeners.click();
  assert.deepEqual(assigned, ["https://checkout.stripe.com/c/pay/cs_test_1"]);
  assert.equal(calls.filter(([, method]) => method === "POST").length, 3);
  assert.equal(creatorButton.disabled, true, "stays locked while the page leaves");
});

test("a return from Stripe is still answered when the plans request fails", async () => {
  const doc = fakeDoc();
  const fetchImpl = async () => Promise.reject(Error("down"));
  assert.equal(
    await mountUpgrade(doc, { fetchImpl, location: { search: "?billing=cancel" } }),
    true,
  );
  assert.match(doc.status().textContent, /Nothing was charged/);
  assert.equal(doc.buttons().length, 0);
  const success = fakeDoc();
  assert.equal(
    await mountUpgrade(success, { fetchImpl, location: { search: "?billing=success" } }),
    false,
    "no mode known: no success claim",
  );
});

test("a paid account gets Manage billing, which opens only Stripe's billing portal", async () => {
  const calls = [];
  let portalReply = json(200, { url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  const fetchImpl = async (url, init) => {
    calls.push([url, init?.method ?? "GET", init?.body]);
    return url === "/api/billing/plans"
      ? json(200, data({ plan: "pro", canManageBilling: true }))
      : portalReply;
  };
  const assigned = [];
  const doc = fakeDoc();
  await mountUpgrade(doc, {
    fetchImpl,
    location: { search: "?billing=portal", assign: (u) => assigned.push(u) },
  });
  assert.match(doc.status().textContent, /Back from billing/);
  const buttons = doc.buttons();
  assert.deepEqual(
    buttons.map((b) => b.textContent),
    ["Manage billing"],
    "a subscriber switches plans in billing, never by a second checkout",
  );
  const manage = buttons[0];
  await manage.listeners.click();
  assert.deepEqual(calls.at(-1), ["/api/billing/portal", "POST", "{}"]);
  assert.deepEqual(assigned, [], "a checkout URL is not accepted for the portal");
  assert.match(doc.status().textContent, /Billing isn't available/);
  portalReply = json(401, { error: "sign_in_required" });
  await manage.listeners.click();
  assert.equal(doc.status().textContent, "Your session ended. Sign in again to manage billing.");
  portalReply = json(404, { error: "no_subscription" });
  await manage.listeners.click();
  assert.match(doc.status().textContent, /no billing account to manage/);
  portalReply = json(200, { url: "https://billing.stripe.com/p/session/test_1" });
  await manage.listeners.click();
  assert.deepEqual(assigned, ["https://billing.stripe.com/p/session/test_1"]);
});

test("mounted status follows the server after a success return", async () => {
  const cases = [
    [{ known: false, plan: "free" }, /couldn't load your current plan/],
    [{ plan: "free" }, /once Stripe confirms it/],
    [{ plan: "creator" }, /^You're on Creator\./],
  ];
  for (const [over, expected] of cases) {
    const doc = fakeDoc();
    const fetchImpl = async () => json(200, data(over));
    assert.equal(
      await mountUpgrade(doc, { fetchImpl, location: { search: "?billing=success" } }),
      true,
    );
    assert.match(doc.status().textContent, expected);
    assert.doesNotMatch(doc.status().textContent, /minute/);
  }
});

// Runs public/upgrade-boot.js with a stubbed mountUpgrade and DOM.
async function boot(search, results) {
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const { RETURN_VALUES } = await import("../public/upgrade.js");
  const source = readFileSync(new URL("../public/upgrade-boot.js", import.meta.url), "utf8")
    .replace(/^import[^\n]+\n/m, "")
    .replace(/^export /gm, "");
  const calls = [];
  const listeners = [];
  const panel = { hidden: true };
  const button = {
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    addEventListener: (_, fn) => listeners.push(fn),
  };
  const context = {
    URLSearchParams,
    RETURN_VALUES,
    location: { search },
    document: { getElementById: (id) => (id === "profilePanel" ? panel : button) },
    mountUpgrade: async () => {
      calls.push(1);
      return results.shift() ?? false;
    },
  };
  vm.runInNewContext(source, context);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  await flush();
  return { calls, panel, click: async () => (listeners.forEach((fn) => fn()), flush()) };
}

test("the upgrade screen retries on open until shown, and only known returns open it (LW127 Muse)", async () => {
  let b = await boot("", [false, true, true]);
  assert.equal(b.calls.length, 0, "nothing loads on a normal Studio load");
  await b.click();
  assert.equal(b.calls.length, 1);
  await b.click();
  assert.equal(b.calls.length, 2, "a failed load is retried on the next open");
  await b.click();
  assert.equal(b.calls.length, 2, "once shown it isn't reloaded");
  b = await boot("?billing=portal", [true]);
  assert.equal(b.panel.hidden, false, "a portal return opens the panel");
  b = await boot("?billing=success", [true]);
  assert.equal(b.calls.length, 1);
  assert.equal(b.panel.hidden, false, "a known return opens the panel");
  for (const search of ["?billing=evil", "?billing=", "?billing"]) {
    b = await boot(search, [true]);
    assert.equal(b.calls.length, 0, search);
    assert.equal(b.panel.hidden, true, search);
  }
});
