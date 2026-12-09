const $ = (id) => document.getElementById(id);
const fmt = (n) =>
  n === null || n === undefined
    ? "Not measured"
    : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 });
const usd = (n) => (n === null || n === undefined ? "Not verified" : "$" + Number(n).toFixed(4));
const pct = (a, b) => (b ? fmt((100 * a) / b) + "%" : "Not measured");
function card(name, value, note) {
  const article = document.createElement("article"),
    label = document.createElement("div"),
    amount = document.createElement("strong"),
    detail = document.createElement("p");
  article.className = "ops-card";
  label.className = "hint";
  label.textContent = name;
  amount.textContent = value;
  detail.className = "hint";
  detail.textContent = note;
  article.append(label, amount, detail);
  return article;
}
function grid(id, items) {
  $(id).replaceChildren(...items.map((row) => card(...row)));
}
function table(id, headers, rows) {
  const t = document.createElement("table"),
    head = document.createElement("thead"),
    body = document.createElement("tbody"),
    tr = document.createElement("tr");
  for (const label of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    tr.append(th);
  }
  head.append(tr);
  for (const row of rows) {
    const r = document.createElement("tr");
    for (const cell of row) {
      const td = document.createElement("td");
      td.textContent = String(cell);
      r.append(td);
    }
    body.append(r);
  }
  t.append(head, body);
  $(id).replaceChildren(t);
}
function render(data) {
  const p = data.product,
    d = data.delivery,
    c = data.cost,
    t = p.telemetry;
  const rows = t?.rows ?? [];
  const inference = rows.filter((r) => r.inference_attempts > 0);
  const sum = (a, key) => a.reduce((n, r) => n + Number(r[key] ?? 0), 0);
  const attempts = sum(inference, "inference_attempts"),
    successes = sum(inference, "successes"),
    guided = sum(inference, "guided_attempts");
  const publishes = rows.filter((r) => r.operation === "publish");
  $("opsFreshness").textContent =
    "Product data refreshed " +
    new Date(data.asOf).toLocaleString() +
    " · UTC reporting dates. Delivery snapshot is separate.";
  grid("opsProduct", [
    [
      "Generation attempts",
      fmt(p.attempts),
      "D1 quota reservations in selected window; includes failures.",
    ],
    [
      "Today’s quota",
      fmt(Math.min(p.today, p.limit)) +
        " / " +
        fmt(p.limit) +
        (p.aboveCloudflareLimit > 0 ? " + " + fmt(p.aboveCloudflareLimit) + " fallback" : ""),
      fmt(p.remaining) +
        " Cloudflare attempts remaining, reset midnight UTC. An opted-in fallback, when enabled, may add attempts up to " +
        fmt(p.sharedTotalLimit) +
        " in total; attempts are not successful sites.",
    ],
    [
      "Active published websites",
      fmt(p.activeSites),
      "Current inventory, not historical publish count.",
    ],
    [
      "Active Studio sessions",
      fmt(t?.sessions?.active_sessions),
      "Distinct random page sessions performing operations; not people.",
    ],
    ["Unique users", "Not measured", "No customer accounts in founder pilot."],
    ["Generation success", pct(successes, attempts), "Instrumented inference attempts only."],
    [
      "Inspiration adoption",
      pct(guided, attempts),
      "Instrumented inference attempts with one or more references.",
    ],
    [
      "Successful publishes",
      t ? fmt(sum(publishes, "successes")) : "Not measured",
      "Instrumented operations, not distinct websites.",
    ],
  ]);
  $("opsDaily").replaceChildren();
  for (const row of p.daily) {
    const label = document.createElement("span"),
      bar = document.createElement("progress"),
      value = document.createElement("span");
    label.textContent = row.day;
    bar.max = 10;
    bar.value = row.count;
    bar.setAttribute("aria-label", row.day + " generation attempts");
    value.textContent = fmt(row.count);
    $("opsDaily").append(label, bar, value);
  }
  const rr = p.referenceReliability;
  const outcomes = rr ?? [],
    refTotal = sum(outcomes, "requests"),
    refSuccess = sum(
      outcomes.filter((r) => r.outcome === "success"),
      "requests",
    );
  grid("opsReference", [
    [
      "Reference attempts",
      rr ? fmt(refTotal) : "Not measured",
      "Completed instrumented reference requests.",
    ],
    [
      "Reference success",
      pct(refSuccess, refTotal),
      rr ? fmt(refSuccess) + " successes" : "Awaiting telemetry migration.",
    ],
    [
      "Reference failures",
      rr ? fmt(refTotal - refSuccess) : "Not measured",
      "All unsuccessful reference requests.",
    ],
    [
      "Average analysis time",
      refTotal ? fmt(sum(outcomes, "duration_sum") / refTotal / 1000) + " s" : "Not measured",
      "Includes failures and retries.",
    ],
    [
      "Fallback used",
      rr ? fmt(sum(outcomes, "fallback_used")) : "Not measured",
      "Requests that tried Google DNS.",
    ],
    [
      "Fallback resolved",
      rr ? fmt(sum(outcomes, "fallback_resolved")) : "Not measured",
      "Requests with a successful Google DNS lookup, not necessarily successful page retrieval.",
    ],
  ]);
  table(
    "opsReferenceReasons",
    ["Outcome", "Requests", "Avg duration", "DNS pair attempts"],
    outcomes.map((r) => [
      r.outcome,
      fmt(r.requests),
      fmt(r.avg_ms / 1000) + " s",
      fmt(r.dns_attempts),
    ]),
  );
  $("opsReferenceNote").textContent = rr
    ? "Reference metrics begin with V0.4.1 instrumentation. No historical backfill."
    : "Reference telemetry migration required before metrics are available.";
  const q = p.quality,
    qr = q ?? [];
  grid("opsQuality", [
    [
      "Completed repair passes",
      q ? fmt(sum(qr, "requests")) : "Not measured",
      "Only attempts that produced a repair report; validation, quota and generation failures are not counted here — see Generation attempts.",
    ],
    [
      "Outputs requiring adjustment",
      q ? fmt(sum(qr, "adjusted")) : "Not measured",
      "Common static resource or navigation repairs.",
    ],
    [
      "Image adjustments",
      q ? fmt(sum(qr, "images")) : "Not measured",
      "Includes removed srcsets and substituted illustrations; not measured broken image rate.",
    ],
    [
      "References requested",
      t ? fmt(t.references_requested) : "Not measured",
      "References requested on instrumented inference attempts.",
    ],
    [
      "Browser-measured references",
      q ? fmt(sum(qr, "visual_references")) : "Not measured",
      "Counts visual references in completed outputs only; validation, quota and generation failures are not counted.",
    ],
    [
      "Visual quality score",
      "Not measured",
      "Human screenshot scoring target ≥8/10; no fabricated scores.",
    ],
    [
      "Live CSP violation rate",
      "Not measured",
      "Local browser fixture tests are not production monitoring.",
    ],
  ]);
  table(
    "opsQualityRows",
    [
      "Operation",
      "Repair passes",
      "Adjusted",
      "Images",
      "Navigation",
      "Embeds",
      "Styles",
      "Visual references",
    ],
    qr.map((r) => [
      r.operation,
      fmt(r.requests),
      fmt(r.adjusted),
      fmt(r.images),
      fmt(r.navigation),
      fmt(r.embeds),
      fmt(r.styles),
      fmt(r.visual_references),
    ]),
  );
  $("opsQualityNote").textContent = q
    ? "Quality telemetry counts completed repair passes only — attempts that produced a repair report. A zero repair count is not a clean-render signal. Server repair outcomes, not live rendered screenshots."
    : "Awaiting additive quality telemetry migration.";
  $("opsDeliveryScope").textContent =
    "Snapshot as of " +
    new Date(d.asOf).toLocaleString() +
    ". " +
    d.scope +
    " Not refreshed by product refresh.";
  grid("opsDelivery", [
    [
      "Deployment frequency",
      fmt(d.deployments) + " deployments",
      "Across Nov 30–Dec 1 UTC (partial days).",
    ],
    ["Change lead time", "Not measured", "Full commit-to-production history required."],
    [
      "Merge-to-deploy median",
      fmt(d.mergeToDeployMedianSeconds) + " s",
      "Proxy from GitHub merge to successful Cloudflare build.",
    ],
    [
      "Change failure rate",
      "Not measured",
      "At least " +
        d.knownChangeFailures +
        " known affected deployment; incident inventory incomplete.",
    ],
    [
      "Failed deployment recovery time",
      "Not verified",
      "Known report-to-fix deployment: " +
        fmt(d.reportToFixSeconds / 60) +
        " min; restoration not independently verified.",
    ],
    [
      "Deployment rework rate",
      "Not measured",
      "At least " + d.knownReworkDeployments + " known hotfix; complete classification needed.",
    ],
  ]);
  table(
    "opsReleases",
    ["Release", "PR", "Deployed (UTC)", "Merge → deploy"],
    d.releases.map((r) => [
      r.version,
      "#" + r.pr,
      r.deployed,
      fmt((Date.parse(r.deployed) - Date.parse(r.merged)) / 1000) + " s",
    ]),
  );
  grid("opsCost", [
    ["Actual billed cost", usd(c.actualBilledUsd), "Billing Read permission unavailable."],
    ["Additional committed spend", "$0", "No paid services approved or activated by this change."],
    [
      "Reported neurons",
      fmt(c.reportedNeurons),
      fmt(c.neuronSamples) + " calls with provider-reported usage.",
    ],
    [
      "Gross inference equivalent",
      usd(c.grossEquivalentUsd),
      "At $0.011 / 1,000 neurons before allowance.",
    ],
    [
      "Free allowance",
      fmt(c.freeDailyNeurons) + " / day",
      "Account-wide free neurons; remaining balance unknown.",
    ],
    [
      "Reported token total",
      t && inference.some((r) => r.tokens !== null)
        ? fmt(sum(inference, "tokens"))
        : "Not measured",
      "Only instrumented calls reporting totals.",
    ],
  ]);
  $("opsCostNote").textContent = c.coverageNote;
  table(
    "opsModels",
    ["Operation", "Model", "Requests", "Success", "Avg duration", "Reported tokens", "Neurons"],
    rows.map((r) => [
      r.operation,
      r.model ?? "—",
      fmt(r.requests),
      pct(r.successes, r.requests),
      fmt(r.avg_ms / 1000) + " s",
      fmt(r.tokens),
      fmt(r.neurons),
    ]),
  );
  $("opsTelemetryNote").textContent = t
    ? "Telemetry covers only instrumented Studio operations since collection began; historic quota counts are separate. User-level retention, conversion and public traffic remain unmeasured."
    : "Telemetry not available. Apply the separately approved additive migration, then collect activity.";
  $("opsContent").hidden = false;
}
$("opsRefresh").onclick = async () => {
  const token = $("opsToken").value.trim();
  if (!token) {
    $("opsStatus").textContent = "Enter your founder token.";
    return;
  }
  $("opsRefresh").disabled = true;
  $("opsContent").hidden = true;
  $("opsStatus").textContent = "Loading current metrics…";
  try {
    const r = await fetch("/api/metrics", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ days: Number($("opsDays").value) }),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error ?? "Metrics unavailable.");
    render(data);
    $("opsStatus").textContent = "Metrics loaded.";
  } catch (e) {
    $("opsStatus").textContent = e.message;
  } finally {
    $("opsRefresh").disabled = false;
  }
};
