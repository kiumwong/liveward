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
} from "../public/upgrade.js";

const data = (over = {}) => ({
  signedIn: true,
  plan: "free",
  known: true,
  plans: publicPlans(),
  ...over,
});

test("plan cards describe the approved plan table", () => {
  const [free, creator, pro] = publicPlans().map(planLines);
  assert.deepEqual(free, [
    "Up to 5 site generations a day (shared)",
    "1 published site",
    "HTML export",
  ]);
  assert.deepEqual(creator, [
    "60 site generations a month, up to 10 a day",
    "300 AI section rewrites a month",
    "AI images",
    "1 published site",
    "HTML export",
    "Remove the Liveward badge",
    "Custom domain (coming soon)",
  ]);
  assert.ok(pro.includes("300 site generations a month, up to 30 a day"));
  assert.ok(pro.includes("1,000 AI section rewrites a month"));
  assert.ok(pro.includes("5 published sites"));
  assert.ok(pro.includes("Choose any AI model for full generations"));
});

test("buttons follow sign-in and the current plan; unknown plan offers nothing", () => {
  const signedOut = upgradeView(data({ signedIn: false, plan: null }));
  assert.deepEqual(
    signedOut.cards.map((c) => c.action?.kind ?? null),
    [null, "sign_in", "sign_in"],
  );
  assert.equal(
    signedOut.cards.some((c) => c.current),
    false,
  );
  const creator = upgradeView(data({ plan: "creator", canManageBilling: true }));
  assert.deepEqual(
    creator.cards.map((c) => [c.id, c.current, c.action?.kind ?? null]),
    [
      ["free", false, null],
      ["creator", true, "portal"],
      ["pro", false, "checkout"],
    ],
  );
  const granted = upgradeView(data({ plan: "creator" }));
  assert.equal(
    granted.cards.find((c) => c.id === "creator").action,
    null,
    "no Manage billing unless the server says so",
  );
  const unknown = upgradeView(data({ known: false }));
  assert.ok(unknown.note);
  assert.equal(
    unknown.cards.some((c) => c.action),
    false,
    "fail closed: no checkout offered",
  );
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
  assert.match(returnMessage("?billing=success"), /test mode/);
  assert.doesNotMatch(returnMessage("?billing=success"), /minute/);
  assert.match(returnMessage("?billing=cancel"), /Nothing was charged/);
  assert.equal(returnMessage("?billing=<b>x</b>"), "");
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
    status: () => root.children[1],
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
  await proButton.listeners.click();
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
  checkoutReply = json(200, { url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  await proButton.listeners.click();
  assert.deepEqual(assigned, ["https://checkout.stripe.com/c/pay/cs_test_1"]);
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
    ["Choose Creator", "Manage billing"],
  );
  const manage = buttons[1];
  await manage.listeners.click();
  assert.deepEqual(calls.at(-1), ["/api/billing/portal", "POST", "{}"]);
  assert.deepEqual(assigned, [], "a checkout URL is not accepted for the portal");
  assert.match(doc.status().textContent, /Billing isn't available/);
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
