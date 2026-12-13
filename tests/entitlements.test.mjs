import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  FEATURES,
  PAST_DUE_GRACE_MS,
  PLANS,
  featureAccess,
  hasFeature,
  planFromRow,
  publicPlans,
  readPlan,
} from "../src/entitlements.mjs";

const NOW = Date.UTC(2026, 11, 12);
const DAY = 86400000;
const migration = (n) => readFileSync(new URL("../migrations/" + n, import.meta.url), "utf8");

function d1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(migration("0007_google_auth_test.sql"));
  sqlite.exec(migration("0008_entitlements.sql"));
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-1', 'google', 'sub-1', 1)").run();
  sqlite.prepare("INSERT INTO auth_accounts VALUES ('acct-2', 'google', 'sub-2', 1)").run();
  const db = {
    prepare: (sql) => ({
      bind: (...params) => ({
        all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
      }),
    }),
  };
  return { sqlite, db };
}
const grant = (sqlite, account, plan, status, end) =>
  sqlite
    .prepare(
      "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, updated_at) VALUES (?, ?, ?, 'stripe_test', ?, ?)",
    )
    .run(account, plan, status, end, NOW);

test("plans and prices match the founder decision; paid plans unlock the paid features", () => {
  assert.deepEqual(
    publicPlans().map((p) => [p.id, p.priceCents]),
    [
      ["free", 0],
      ["creator", 999],
      ["pro", 1999],
    ],
  );
  assert.deepEqual(FEATURES, ["ai_refine", "ai_images", "custom_domain", "remove_badge"]);
  for (const feature of FEATURES) {
    assert.equal(hasFeature("free", feature), false);
    assert.equal(hasFeature("creator", feature), true);
    assert.equal(hasFeature("pro", feature), true);
  }
  assert.equal(hasFeature("pro", "publish_unlimited"), false, "unknown feature");
  assert.equal(hasFeature("enterprise", "ai_refine"), false, "unknown plan");
  assert.ok(Object.isFrozen(PLANS.pro.features));
});

test("plans are built around one site; Pro gets more sites and more AI (Dec 13 plan table)", () => {
  const pick = (id) => publicPlans().find((p) => p.id === id).limits;
  const [free, creator, pro] = ["free", "creator", "pro"].map(pick);
  assert.deepEqual([free.publishedSites, creator.publishedSites, pro.publishedSites], [1, 1, 5]);
  assert.deepEqual([creator.generationsPerMonth, pro.generationsPerMonth], [60, 300]);
  assert.deepEqual(
    [free.generationsPerDay, creator.generationsPerDay, pro.generationsPerDay],
    [5, 10, 30],
  );
  assert.deepEqual(
    [free.rewritesPerMonth, creator.rewritesPerMonth, pro.rewritesPerMonth],
    [0, 300, 1000],
  );
  assert.deepEqual([free.removeBadge, creator.removeBadge, pro.removeBadge], [false, true, true]);
  assert.equal(creator.modelChoice, false);
  assert.equal(pro.modelChoice, true);
  assert.deepEqual(
    [free.customDomain, creator.customDomain, pro.customDomain],
    [false, true, true],
  );
  assert.ok(Object.isFrozen(PLANS.pro.limits));
  pick("pro").publishedSites = 99;
  assert.equal(PLANS.pro.limits.publishedSites, 5, "publicPlans returns copies");
});

test("a stored row grants its plan only while it is current", () => {
  const row = (status, end, plan = "creator") => ({ plan, status, current_period_end: end });
  assert.equal(planFromRow(row("active", NOW + DAY), NOW), "creator");
  assert.equal(planFromRow(row("trialing", NOW + DAY, "pro"), NOW), "pro");
  assert.equal(planFromRow(row("active", NOW), NOW), "free", "period over");
  assert.equal(planFromRow(row("canceled", NOW + DAY), NOW), "free");
  assert.equal(planFromRow(row("past_due", NOW - DAY), NOW), "creator", "inside grace");
  assert.equal(planFromRow(row("past_due", NOW - PAST_DUE_GRACE_MS), NOW), "free");
  for (const bad of [
    null,
    {},
    row("active", "soon"),
    row("paused", NOW + DAY),
    row("active", NOW + DAY, "gold"),
  ])
    assert.equal(planFromRow(bad, NOW), "free", JSON.stringify(bad));
});

test("the migration enforces plans, statuses, sources and real accounts", () => {
  const { sqlite } = d1();
  grant(sqlite, "acct-1", "pro", "active", NOW + DAY);
  assert.throws(() => grant(sqlite, "acct-2", "gold", "active", NOW + DAY), /CHECK/);
  assert.throws(() => grant(sqlite, "acct-2", "pro", "paused", NOW + DAY), /CHECK/);
  assert.throws(() => grant(sqlite, "acct-9", "pro", "active", NOW + DAY), /FOREIGN KEY/);
  assert.throws(() => grant(sqlite, "acct-1", "creator", "active", NOW + DAY), /UNIQUE|PRIMARY/);
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO account_entitlements (account_id, plan, status, source, current_period_end, updated_at) VALUES ('acct-2','pro','active','gift',1,1)",
        )
        .run(),
    /CHECK/,
  );
});

test("readPlan reads one account and fails closed to Free", async () => {
  const { sqlite, db } = d1();
  grant(sqlite, "acct-1", "creator", "active", NOW + DAY);
  assert.deepEqual(await readPlan(db, "acct-1", NOW), { plan: "creator", known: true });
  assert.deepEqual(await readPlan(db, "acct-2", NOW), { plan: "free", known: true });
  assert.deepEqual(await readPlan(db, "", NOW), { plan: "free", known: true });
  const broken = { prepare: () => ({ bind: () => ({ all: async () => ({ success: false }) }) }) };
  assert.deepEqual(await readPlan(broken, "acct-1", NOW), { plan: "free", known: false });
  const throwing = {
    prepare: () => {
      throw Error("no such table");
    },
  };
  assert.deepEqual(await readPlan(throwing, "acct-1", NOW), { plan: "free", known: false });
});

test("feature access: founder pilot only while off; plans decide once on", async () => {
  const { sqlite, db } = d1();
  grant(sqlite, "acct-1", "pro", "active", NOW + DAY);
  const ask = (over) => featureAccess({ env: {}, db, now: NOW, feature: "ai_refine", ...over });
  assert.deepEqual(await ask({ pilot: true }), {
    allowed: true,
    reason: "founder_pilot",
    plan: "pro",
  });
  assert.equal((await ask({ pilot: false, accountId: "acct-1" })).reason, "entitlements_off");
  const on = { env: { ENTITLEMENTS: "on" } };
  assert.equal((await ask({ ...on, accountId: "acct-1" })).allowed, true);
  assert.equal((await ask({ ...on, accountId: "acct-2" })).reason, "upgrade_required");
  assert.equal((await ask({ ...on, pilot: true })).reason, "sign_in_required");
  assert.equal(
    (await ask({ ...on, feature: "teleport", accountId: "acct-1" })).reason,
    "unknown_feature",
  );
  for (const value of ["ON", "true", "1"])
    assert.equal(
      (await ask({ env: { ENTITLEMENTS: value }, accountId: "acct-1" })).reason,
      "entitlements_off",
    );
  const broken = { prepare: () => ({ bind: () => ({ all: async () => ({ success: false }) }) }) };
  assert.equal((await ask({ ...on, db: broken, accountId: "acct-1" })).reason, "plan_unavailable");
});
