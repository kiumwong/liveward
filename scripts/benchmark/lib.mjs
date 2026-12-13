// Pure helpers for the generation benchmark runner (scripts/benchmark-generation.mjs).
// No network and no credentials here, so they are unit-tested in CI
// (tests/benchmark.test.mjs). The runner itself never runs in CI.

export const DEFAULTS = Object.freeze({
  dailyFreeNeurons: 10000, // Workers AI free allowance per UTC day, account-wide
  reserveNeurons: 5000, // left untouched for the production app on the same account
  runBudgetNeurons: 3000, // hard ceiling for one benchmark run
  maxGenerations: 8,
});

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

export function sumUsage(body) {
  if (body?.errors?.length) return null;
  const groups = body?.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups;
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
  "variant",
  "ref",
  "promptVersion",
  "promptId",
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
    "| Id | Variant | Prompt | Status | Latency ms | In/Out tokens | Neurons | Fonts | Photos | Overflow 1440/390 | Screens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const r of rows)
    lines.push(
      `| ${r.id} | ${r.variant} | ${r.promptId} | ${r.status}${r.errorCode ? " (" + r.errorCode + ")" : ""} | ${r.latencyMs ?? ""} | ${r.inputTokens ?? ""}/${r.outputTokens ?? ""} | ${r.neurons ?? ""} | ${r.fonts ?? ""} | ${r.photos ?? ""} | ${r.overflow1440 ?? ""}/${r.overflow390 ?? ""} | ${r.status === "ok" ? `${r.id}-1440.png, ${r.id}-390.png` : ""} |`,
    );
  lines.push(
    "",
    "Human quality scores (1–10, rubric in docs/V0.5.1-benchmark.md) go in the humanScore column of results.csv. Automated checks are not a quality score.",
  );
  return lines.join("\n") + "\n";
}
