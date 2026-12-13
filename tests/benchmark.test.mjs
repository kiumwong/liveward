// Credential-free tests for the benchmark runner's pure helpers. The runner
// itself (scripts/benchmark-generation.mjs) calls Workers AI and never runs
// in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  capacityDecision,
  neuronsFromUsage,
  sumUsage,
  toCsv,
  usageQuery,
  utcMidnight,
  summaryMarkdown,
  RESULT_COLUMNS,
  validateLimits,
  childEnv,
  shuffled,
} from "../scripts/benchmark/lib.mjs";
import {
  FIXED_PROMPTS,
  selectPrompts,
  startersFromAppSource,
} from "../scripts/benchmark/prompts.mjs";
import { MODELS } from "../src/generation.mjs";

const base = { usedTodayAnalytics: 1000, usedAtRunStart: 1000, runSpent: 0, bound: 300 };

test("capacity: allows a call inside run budget and free allowance minus reserve", () => {
  const d = capacityDecision(base);
  assert.equal(d.ok, true);
  assert.equal(d.remainingFree, 9000);
  assert.equal(d.available, 4000);
});

test("capacity: fails closed on unknown or invalid inputs", () => {
  for (const k of Object.keys(base))
    for (const bad of [null, undefined, NaN, -1, "5"]) {
      const d = capacityDecision({ ...base, [k]: bad });
      assert.equal(d.ok, false, `${k}=${bad}`);
      assert.match(d.reason, /unknown/);
    }
});

test("capacity: stops at the run budget", () => {
  const d = capacityDecision({ ...base, runSpent: 2800, bound: 300 });
  assert.equal(d.ok, false);
  assert.match(d.reason, /run budget/);
});

test("capacity: protects the production reserve, using lagging analytics conservatively", () => {
  // Analytics says 4600 used; reserve 5000 leaves 400 available.
  assert.equal(capacityDecision({ ...base, usedTodayAnalytics: 4600 }).ok, true);
  assert.equal(capacityDecision({ ...base, usedTodayAnalytics: 4800 }).ok, false);
  // Analytics has not caught up with this run's own spend yet: the larger
  // of the two is used.
  const d = capacityDecision({
    ...base,
    usedTodayAnalytics: 1000,
    usedAtRunStart: 1000,
    runSpent: 2500,
    bound: 300,
    runBudgetNeurons: 10000,
    reserveNeurons: 6400,
  });
  assert.equal(d.usedToday, 3500);
  assert.equal(d.ok, false);
});

test("neurons are computed from reported usage at the model's published rates", () => {
  const g = MODELS.gemma;
  assert.equal(neuronsFromUsage(g, { prompt_tokens: 1e6, completion_tokens: 0 }), 9091);
  assert.equal(neuronsFromUsage(g, { inputTokens: 2400, outputTokens: 3000 }), 103.64);
  assert.equal(neuronsFromUsage(g, { prompt_tokens: 10 }), null);
  assert.equal(neuronsFromUsage(g, null), null);
});

test("usage query and sum", () => {
  const q = usageQuery("acct", "2026-12-13T00:00:00Z");
  assert.match(q.query, /aiInferenceAdaptiveGroups/);
  assert.deepEqual(q.variables, { a: "acct", s: "2026-12-13T00:00:00Z" });
  const body = (groups) => ({
    data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: groups }] } },
  });
  assert.equal(sumUsage(body([{ sum: { totalNeurons: 1.5 } }, { sum: { totalNeurons: 2 } }])), 3.5);
  assert.equal(sumUsage(body([])), 0);
  assert.equal(sumUsage({ errors: [{ message: "no" }] }), null);
  assert.equal(sumUsage({}), null);
  // A wrong account id or missing permission returns no account: unknown, not zero.
  assert.equal(sumUsage({ data: { viewer: { accounts: [] } } }), null);
  assert.equal(utcMidnight(new Date("2026-12-13T23:59:00Z")), "2026-12-13T00:00:00Z");
});

test("csv escapes cells and keeps the column order, including humanScore", () => {
  const csv = toCsv([{ id: "g01", fonts: 'A, "B"', status: "ok" }]);
  const [head, row] = csv.split("\n");
  assert.equal(head, RESULT_COLUMNS.join(","));
  assert.ok(head.endsWith("humanScore"));
  assert.match(row, /^g01,/);
  assert.match(row, /"A, ""B"""/);
});

test("summary reports budget, stop reason and per-variant totals", () => {
  const md = summaryMarkdown(
    {
      runId: "r",
      startedAt: "t",
      model: "gemma",
      variants: [{ name: "A", ref: "main", sha: "abcdef123456", promptVersion: "p1" }],
      runBudgetNeurons: 3000,
      reserveNeurons: 5000,
      dailyFreeNeurons: 10000,
      usedAtRunStart: 12,
      runSpent: 200,
      stoppedReason: "g02: run budget would be exceeded",
    },
    [
      {
        id: "g01",
        variant: "A",
        promptId: "x",
        status: "ok",
        latencyMs: 100,
        outputTokens: 10,
        neurons: 100,
      },
      {
        id: "g02",
        variant: "A",
        promptId: "y",
        status: "error",
        errorCode: "truncated",
        neurons: 100,
      },
    ],
  );
  assert.match(md, /Stopped early: g02/);
  assert.match(md, /\| A \| 2 \| 1 \| 100 \| 10 \| 200 \|/);
  assert.match(md, /error \(truncated\)/);
});

test("prompts: starters are extracted from app.js without running it", () => {
  const starters = startersFromAppSource(readFileSync("public/app.js", "utf8"));
  assert.equal(starters.length, 12);
  assert.ok(starters.every((s) => s.id.startsWith("starter-") && !s.prompt.includes("{name}")));
  assert.ok(starters.some((s) => s.id === "starter-restaurants-cafes"));
  assert.throws(() => startersFromAppSource("const X = 1;"), /STARTERS/);
  assert.deepEqual(
    selectPrompts("fixed", ".", ["fixed-plumber", "fixed-cafe"]).map((p) => p.id),
    ["fixed-plumber", "fixed-cafe"],
  );
  assert.throws(() => selectPrompts("fixed", ".", ["nope"]), /Unknown prompt id/);
  assert.equal(new Set(FIXED_PROMPTS.map((p) => p.id)).size, FIXED_PROMPTS.length);
});

test("limit overrides can only be stricter than the approved defaults", () => {
  const ok = { runBudget: 3000, reserve: 5000, dailyFree: 10000, limit: 8 };
  assert.deepEqual(validateLimits(ok), []);
  assert.deepEqual(validateLimits({ ...ok, runBudget: 500, reserve: 7000, dailyFree: 9000 }), []);
  for (const bad of [
    { runBudget: 3001 },
    { runBudget: 0 },
    { runBudget: NaN },
    { reserve: 4999 },
    { reserve: 0 },
    { dailyFree: 20000 },
    { limit: 0 },
    { limit: 9 },
    { limit: 25 },
    { limit: 2.5 },
  ])
    assert.equal(validateLimits({ ...ok, ...bad }).length, 1, JSON.stringify(bad));
});

test("variant processes get no credentials", () => {
  const env = childEnv({
    PATH: "/bin",
    HOME: "/home/x",
    CLOUDFLARE_AI_TOKEN: "t",
    CLOUDFLARE_ACCOUNT_ID: "a",
    GITHUB_TOKEN: "g",
    SOME_SECRET: "s",
    NPM_API_KEY: "k",
    AUTH_HEADER: "h",
  });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH"]);
});

test("blind ids are a reproducible shuffle", () => {
  const ids = ["s01", "s02", "s03", "s04", "s05", "s06"];
  assert.deepEqual(shuffled(ids, 42), shuffled(ids, 42));
  assert.deepEqual([...shuffled(ids, 42)].sort(), ids);
  assert.notDeepEqual(shuffled(ids, 42), shuffled(ids, 7));
});
