// Pure helpers for the generation benchmark runner (scripts/benchmark-generation.mjs).
// No network and no credentials here, so they are unit-tested in CI
// (tests/benchmark.test.mjs). The runner itself never runs in CI.

export const DEFAULTS = Object.freeze({
  dailyFreeNeurons: 10000, // Workers AI free allowance per UTC day, account-wide
  reserveNeurons: 5000, // left untouched for the production app on the same account
  runBudgetNeurons: 3000, // hard ceiling for one benchmark run
  maxGenerations: 8, // also the pilot's total attempt allowance (scripts/benchmark/gate.mjs)
});

// Overrides may only make a run more conservative, so a typo cannot spend
// the production reserve or exceed the approved testing budget.
export function validateLimits({ runBudget, reserve, dailyFree, limit }) {
  const errors = [];
  if (!(runBudget > 0 && runBudget <= DEFAULTS.runBudgetNeurons))
    errors.push(`--run-budget must be between 1 and ${DEFAULTS.runBudgetNeurons}`);
  if (!(reserve >= DEFAULTS.reserveNeurons))
    errors.push(`--reserve must be at least ${DEFAULTS.reserveNeurons}`);
  if (!(dailyFree > 0 && dailyFree <= DEFAULTS.dailyFreeNeurons))
    errors.push(`--daily-free must be between 1 and ${DEFAULTS.dailyFreeNeurons}`);
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= DEFAULTS.maxGenerations))
    errors.push(`--limit must be a whole number from 1 to ${DEFAULTS.maxGenerations}`);
  return errors;
}

// Environment for a variant child process: no credentials of any kind.
export function childEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env))
    if (!/^CLOUDFLARE_|TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL|AUTH/i.test(k)) out[k] = v;
  return out;
}

// Deterministic shuffle (mulberry32) so blind labels are reproducible from
// the recorded seed.
export function shuffled(list, seed) {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Neurons a finished call consumed, from its reported usage at the model's
// published rates. Returns null when usage is missing.
export function neuronsFromUsage(model, usage) {
  const input = usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.inputTokens;
  const output = usage?.completion_tokens ?? usage?.output_tokens ?? usage?.outputTokens;
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
  return (
    Math.round(
      ((input * model.neuronsPerMTokens.input + output * model.neuronsPerMTokens.output) / 1e6) *
        100,
    ) / 100
  );
}

// Decide whether the next generation may run. usedToday is the account's
// neurons since 00:00 UTC from analytics, which lags, so the run's own
// spend since its first analytics read is added on top when larger.
// Fails closed on any unknown input.
export function capacityDecision({
  usedTodayAnalytics,
  usedAtRunStart,
  runSpent,
  bound,
  dailyFreeNeurons = DEFAULTS.dailyFreeNeurons,
  reserveNeurons = DEFAULTS.reserveNeurons,
  runBudgetNeurons = DEFAULTS.runBudgetNeurons,
}) {
  for (const [k, v] of Object.entries({ usedTodayAnalytics, usedAtRunStart, runSpent, bound }))
    if (!Number.isFinite(v) || v < 0) return { ok: false, reason: `unknown ${k}` };
  const usedToday = Math.max(usedTodayAnalytics, usedAtRunStart + runSpent);
  const remainingFree = dailyFreeNeurons - usedToday;
  const available = remainingFree - reserveNeurons;
  if (runSpent + bound > runBudgetNeurons)
    return { ok: false, usedToday, remainingFree, reason: "run budget would be exceeded" };
  if (bound > available)
    return {
      ok: false,
      usedToday,
      remainingFree,
      reason: "daily free capacity (minus production reserve) would be exceeded",
    };
  return { ok: true, usedToday, remainingFree, available };
}

// One line of the GraphQL query the runner sends; kept here so the shape is tested.
export function usageQuery(accountId, sinceIso) {
  return {
    query:
      "query($a:String!,$s:Time!){viewer{accounts(filter:{accountTag:$a}){aiInferenceAdaptiveGroups(limit:1000,filter:{datetime_geq:$s}){sum{totalNeurons}}}}}",
    variables: { a: accountId, s: sinceIso },
  };
}

// Null (unknown) unless exactly one account answered: a wrong account id or
// missing permission returns no account, which must not read as zero usage.
export function sumUsage(body) {
  if (body?.errors?.length) return null;
  const accounts = body?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) return null;
  const groups = accounts[0]?.aiInferenceAdaptiveGroups;
  if (!Array.isArray(groups)) return null;
  return groups.reduce((n, g) => n + (Number(g?.sum?.totalNeurons) || 0), 0);
}

export function utcMidnight(now = new Date()) {
  return now.toISOString().slice(0, 10) + "T00:00:00Z";
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export const RESULT_COLUMNS = [
  "id",
  "blindId",
  "variant",
  "ref",
  "promptVersion",
  "promptId",
  "systemHash",
  "promptHash",
  "model",
  "status",
  "errorCode",
  "latencyMs",
  "inputTokens",
  "outputTokens",
  "neurons",
  "htmlChars",
  "fonts",
  "photos",
  "repairs",
  "overflow1440",
  "overflow390",
  "h1Count",
  "sections",
  "brokenAnchors",
  "imagesMissingAlt",
  "humanScore",
];

export function toCsv(rows) {
  return [RESULT_COLUMNS.join(",")]
    .concat(rows.map((r) => RESULT_COLUMNS.map((c) => csvCell(r[c])).join(",")))
    .join("\n");
}

export function summaryMarkdown(meta, rows) {
  const by = new Map();
  for (const r of rows) {
    const k = r.variant;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : "n/a");
  const lines = [
    `# Generation benchmark ${meta.runId}`,
    "",
    `- Started (UTC): ${meta.startedAt}`,
    `- Model: ${meta.model}`,
    `- Variants: ${meta.variants.map((v) => `${v.name} = ${v.ref} (${v.sha.slice(0, 8)}, prompt ${v.promptVersion})`).join("; ")}`,
    `- Budget: run ≤ ${meta.runBudgetNeurons} neurons; production reserve ${meta.reserveNeurons}; daily free ${meta.dailyFreeNeurons}`,
    `- Account neurons used today at start (analytics): ${meta.usedAtRunStart}`,
    `- Neurons spent by this run (from reported usage): ${meta.runSpent}`,
    meta.stoppedReason
      ? `- Stopped early: ${meta.stoppedReason}`
      : "- Completed all planned generations",
    "",
    "| Variant | Generations | Succeeded | Avg latency ms | Avg output tokens | Neurons | Avg overflow @390 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [variant, rs] of by) {
    const ok = rs.filter((r) => r.status === "ok");
    lines.push(
      `| ${variant} | ${rs.length} | ${ok.length} | ${avg(ok.map((r) => r.latencyMs))} | ${avg(ok.map((r) => r.outputTokens ?? 0))} | ${Math.round(rs.reduce((n, r) => n + (r.neurons || 0), 0) * 100) / 100} | ${avg(ok.map((r) => r.overflow390 ?? 0))} |`,
    );
  }
  lines.push(
    "",
    "| Id | Blind id | Variant | Prompt | Status | Latency ms | In/Out tokens | Neurons | Fonts | Photos | Overflow 1440/390 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const r of rows)
    lines.push(
      `| ${r.id} | ${r.blindId ?? ""} | ${r.variant} | ${r.promptId} | ${r.status}${r.errorCode ? " (" + r.errorCode + ")" : ""} | ${r.latencyMs ?? ""} | ${r.inputTokens ?? ""}/${r.outputTokens ?? ""} | ${r.neurons ?? ""} | ${r.fonts ?? ""} | ${r.photos ?? ""} | ${r.overflow1440 ?? ""}/${r.overflow390 ?? ""} |`,
    );
  lines.push(
    "",
    "Score the blind gallery (index.html, shuffled blind ids) before reading this file, which reveals the variants. Human quality scores (1–10, rubric in docs/V0.5.1-benchmark.md) go in the humanScore column of results.csv. Automated checks are not a quality score.",
  );
  return lines.join("\n") + "\n";
}
