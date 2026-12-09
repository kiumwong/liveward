import { DAILY_ATTEMPT_LIMIT, DAILY_TOTAL_ATTEMPT_LIMIT } from "./generation.mjs";
// Metrics are founder-only and contain no prompts, HTML, URLs, IPs or account identities.
const deliverySnapshot = {
  asOf: "2026-12-01T20:57:09Z",
  scope: "Six Cloudflare production builds returned since Nov 30 UTC; GitHub merge timestamps.",
  releases: [
    {
      version: "Foundation",
      merged: "2026-11-30T02:41:05Z",
      deployed: "2026-11-30T02:41:37.593Z",
      pr: 2,
    },
    {
      version: "0.2.0",
      merged: "2026-11-30T19:32:12Z",
      deployed: "2026-11-30T19:32:48.163Z",
      pr: 3,
    },
    {
      version: "0.2.1",
      merged: "2026-12-01T14:15:40Z",
      deployed: "2026-12-01T14:16:15.351Z",
      pr: 4,
    },
    {
      version: "Code quality",
      merged: "2026-12-01T20:11:55Z",
      deployed: "2026-12-01T20:12:59.091Z",
      pr: 5,
    },
    {
      version: "0.3.0",
      merged: "2026-12-01T20:15:05Z",
      deployed: "2026-12-01T20:16:09.098Z",
      pr: 7,
    },
    {
      version: "0.3.1",
      merged: "2026-12-01T20:25:27Z",
      deployed: "2026-12-01T20:26:36.342Z",
      pr: 12,
    },
  ],
  knownIncident: {
    reported: "2026-12-01T20:21:47Z",
    remediationDeployed: "2026-12-01T20:26:36.342Z",
    affectedPR: 7,
    fixPR: 12,
    serviceRestorationVerified: false,
  },
  completeIncidentInventory: false,
};
const median = (values) => {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y);
  const i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
};
export function deliveryMetrics() {
  const releases = deliverySnapshot.releases;
  return {
    ...deliverySnapshot,
    deployments: releases.length,
    mergeToDeployMedianSeconds: median(
      releases.map((r) => (Date.parse(r.deployed) - Date.parse(r.merged)) / 1000),
    ),
    // One confirmed incident-related release, not a complete incident register.
    knownChangeFailures: 1,
    knownReworkDeployments: 1,
    reportToFixSeconds:
      (Date.parse(deliverySnapshot.knownIncident.remediationDeployed) -
        Date.parse(deliverySnapshot.knownIncident.reported)) /
      1000,
    changeLeadTime: null,
    changeFailureRate: null,
    failedDeploymentRecoveryTime: null,
    deploymentReworkRate: null,
  };
}
const validSession = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function studioSession(req) {
  const session = req.headers.get("X-Liveward-Session");
  return session && validSession.test(session) ? session.toLowerCase() : null;
}
const number = (v, max = 1e9) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null;
const allowedOperations = ["generate", "refine", "references", "publish", "unpublish"];
const models = [
  "@cf/qwen/qwen2.5-coder-32b-instruct",
  "@cf/zai-org/glm-4.7-flash",
  "@cf/openai/gpt-oss-120b",
];
export async function recordMetric(db, event) {
  if (!allowedOperations.includes(event.operation) || !validSession.test(event.session ?? ""))
    return false;
  try {
    const m = event.metrics ?? {};
    const result = await db
      .prepare(
        "INSERT INTO operation_metrics(day,session_id,operation,status,duration_ms,model,reference_count,inference,input_tokens,output_tokens,total_tokens,neurons) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        new Date().toISOString().slice(0, 10),
        event.session,
        event.operation,
        event.status,
        Math.round(Math.min(3600000, Math.max(0, event.duration))),
        models.includes(event.model) ? event.model : null,
        number(event.referenceCount, 3),
        event.inference ? 1 : 0,
        number(m.inputTokens),
        number(m.outputTokens),
        number(m.totalTokens),
        number(m.neurons),
      )
      .run();
    return result?.success === true;
  } catch {
    return false;
  } // Missing migration or unavailable telemetry must not break operations.
}
const referenceCodes = [
  "invalid_reference",
  "dns_unavailable",
  "dns_not_found",
  "dns_no_address",
  "unsafe_dns",
  "unsafe_redirect",
  "reference_timeout",
  "fetch_failed",
  "access_blocked",
  "rate_limited",
  "page_not_found",
  "non_html",
  "page_too_large",
  "redirect_limit",
];
// Documented stage enum for the additive 0005 telemetry columns (see
// migrations/0005_reference_telemetry.sql). Only these values may be
// stored; anything else falls back to the stage derived from the outcome.
const REFERENCE_STAGES = ["success", "dns", "validation", "analysis", "fetch"];
// Which stage of reference analysis an outcome belongs to. Used for the
// additive 0005 telemetry columns; derived from the outcome code so older
// callers that do not set a stage still record one.
export function referenceStage(code, success) {
  if (success) return "success";
  if (["dns_unavailable", "dns_not_found", "dns_no_address", "unsafe_dns"].includes(code))
    return "dns";
  if (code === "invalid_reference") return "validation";
  if (code === "page_too_large") return "analysis";
  return "fetch";
}
export async function recordReferenceMetric(db, event) {
  if (event.operation !== "references" || !validSession.test(event.session ?? "")) return false;
  const success = event.status >= 200 && event.status < 300;
  const reason = success
    ? "success"
    : referenceCodes.includes(event.code)
      ? event.code
      : "other_failure";
  const day = new Date().toISOString().slice(0, 10);
  const duration = Math.round(Math.min(3600000, Math.max(0, event.duration)));
  const dnsAttempts = Math.min(12, Math.max(0, Math.trunc(event.dnsAttempts ?? 0)));
  const fallbackUsed = event.fallbackUsed ? 1 : 0;
  const fallbackResolved = event.fallbackResolved ? 1 : 0;
  // Additive 0005 telemetry (analysis stage and DNS failure kind only).
  // Both columns are allowlisted enums derived from the outcome code and
  // the DNS failure kind — no host, session or timestamp identifiers are
  // stored. The extended columns exist only after migration 0005 is
  // applied, which needs founder approval and is never automatic. Try the
  // extended insert first; if the table has no such columns the statement
  // fails and the legacy insert still records the core outcome, so
  // unapplied migrations never lose telemetry or break analysis.
  const dnsKind =
    typeof event.dnsKind === "string" &&
    ["dns_transport", "dns_bad_status", "dns_mixed_nxdomain"].includes(event.dnsKind)
      ? event.dnsKind
      : null;
  try {
    const result = await db
      .prepare(
        "INSERT INTO reference_metrics(day,outcome,duration_ms,dns_attempts,fallback_used,fallback_resolved,stage,dns_kind) VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        day,
        reason,
        duration,
        dnsAttempts,
        fallbackUsed,
        fallbackResolved,
        REFERENCE_STAGES.includes(event.stage) ? event.stage : referenceStage(reason, success),
        dnsKind,
      )
      .run();
    return result?.success === true;
  } catch (e) {
    // Fall back only when the 0005 columns are missing; any other failure
    // must not risk a second write for the same reference operation.
    // Verified against a local miniflare D1 instance (table from migration
    // 0003 only): the error is
    // "D1_ERROR: table reference_metrics has no column named stage: SQLITE_ERROR",
    // which this pattern matches.
    if (!/no (?:such )?column/i.test(String(e?.message ?? e))) return false;
  }
  try {
    const result = await db
      .prepare(
        "INSERT INTO reference_metrics(day,outcome,duration_ms,dns_attempts,fallback_used,fallback_resolved) VALUES(?,?,?,?,?,?)",
      )
      .bind(day, reason, duration, dnsAttempts, fallbackUsed, fallbackResolved)
      .run();
    return result?.success === true;
  } catch {
    return false;
  }
}
async function readReferenceMetrics(db, day) {
  try {
    const result = await db
      .prepare(
        "SELECT outcome,COUNT(*) AS requests,AVG(duration_ms) AS avg_ms,SUM(duration_ms) AS duration_sum,SUM(dns_attempts) AS dns_attempts,SUM(fallback_used) AS fallback_used,SUM(fallback_resolved) AS fallback_resolved FROM reference_metrics WHERE day>=? GROUP BY outcome ORDER BY outcome",
      )
      .bind(day)
      .all();
    return result.results ?? [];
  } catch {
    return null;
  }
}
export async function recordQualityMetric(db, event) {
  if (
    !["generate", "refine", "publish"].includes(event.operation) ||
    !validSession.test(event.session ?? "")
  )
    return false;
  const q = event.quality ?? {};
  const bounded = (v, max = 10000) => Math.round(number(v, max) ?? 0);
  try {
    const r = await db
      .prepare(
        "INSERT INTO quality_metrics(day,operation,success,images,navigation,embeds,styles,unsupported,visual_references) VALUES(?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        new Date().toISOString().slice(0, 10),
        event.operation,
        event.status >= 200 && event.status < 300 ? 1 : 0,
        bounded(q.images),
        bounded(q.navigation),
        bounded(q.embeds),
        bounded(q.styles),
        bounded(q.unsupported),
        bounded(event.visualReferences, 3),
      )
      .run();
    return r?.success === true;
  } catch {
    return false;
  }
}
async function readQuality(db, day) {
  try {
    const r = await db
      .prepare(
        "SELECT operation,COUNT(*) AS requests,SUM(success) AS successes,SUM(images) AS images,SUM(navigation) AS navigation,SUM(embeds) AS embeds,SUM(styles) AS styles,SUM(unsupported) AS unsupported,SUM(visual_references) AS visual_references,SUM(CASE WHEN images+navigation+embeds+styles+unsupported>0 THEN 1 ELSE 0 END) AS adjusted FROM quality_metrics WHERE day>=? GROUP BY operation",
      )
      .bind(day)
      .all();
    return r.results ?? [];
  } catch {
    return null;
  }
}
export async function readOps(db, days = 7) {
  if (![7, 30].includes(days)) throw Error("Invalid period");
  const now = new Date(),
    start = new Date(now);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const day = start.toISOString().slice(0, 10);
  const quota = await db
    .prepare("SELECT day,count FROM generation_quota WHERE day>=? ORDER BY day")
    .bind(day)
    .all();
  const sites = await db.prepare("SELECT COUNT(*) AS count FROM sites").first();
  const usage = quota.results ?? [];
  let telemetry = null;
  try {
    const rows = await db
      .prepare(
        "SELECT operation,model,COUNT(*) AS requests,SUM(CASE WHEN status BETWEEN 200 AND 299 THEN 1 ELSE 0 END) AS successes,AVG(duration_ms) AS avg_ms,SUM(inference) AS inference_attempts,SUM(CASE WHEN inference=1 AND neurons IS NOT NULL THEN 1 ELSE 0 END) AS neuron_samples,SUM(neurons) AS neurons,SUM(total_tokens) AS tokens,SUM(input_tokens) AS input_tokens,SUM(output_tokens) AS output_tokens,SUM(CASE WHEN inference=1 AND reference_count>0 THEN 1 ELSE 0 END) AS guided_attempts,SUM(CASE WHEN inference=1 THEN reference_count ELSE 0 END) AS references_requested FROM operation_metrics WHERE day>=? GROUP BY operation,model ORDER BY operation,model",
      )
      .bind(day)
      .all();
    const sessions = await db
      .prepare(
        "SELECT COUNT(DISTINCT session_id) AS active_sessions,COUNT(*) AS events,MIN(day) AS first_day FROM operation_metrics WHERE day>=?",
      )
      .bind(day)
      .first();
    const daily = await db
      .prepare(
        "SELECT day,SUM(neurons) AS neurons,COUNT(CASE WHEN inference=1 AND neurons IS NOT NULL THEN 1 END) AS neuron_samples FROM operation_metrics WHERE day>=? AND inference=1 GROUP BY day ORDER BY day",
      )
      .bind(day)
      .all();
    telemetry = {
      rows: rows.results ?? [],
      sessions,
      daily: daily.results ?? [],
      // References requested on instrumented inference attempts
      // (post-validation reference_count). Distinct from the visual
      // references counted in completed outputs by quality telemetry.
      references_requested: (rows.results ?? []).reduce(
        (n, r) => n + Number(r.references_requested ?? 0),
        0,
      ),
    };
  } catch {
    /* Missing telemetry migration is reported, not zero. */
  }
  const attempts = usage.reduce((n, r) => n + Number(r.count), 0);
  const today = usage.find((r) => r.day === now.toISOString().slice(0, 10))?.count ?? 0;
  const observed = telemetry?.rows.filter((r) => r.inference_attempts > 0) ?? [];
  const samples = observed.reduce((n, r) => n + Number(r.neuron_samples ?? 0), 0);
  const neurons = samples ? observed.reduce((n, r) => n + Number(r.neurons ?? 0), 0) : null;
  return {
    asOf: now.toISOString(),
    days,
    product: {
      attempts,
      today,
      limit: DAILY_ATTEMPT_LIMIT,
      remaining: Math.max(0, DAILY_ATTEMPT_LIMIT - today),
      // Shared row: attempts above the 25 Cloudflare cap can only come from
      // an opted-in fallback. Attempts, not successful sites.
      aboveCloudflareLimit: Math.max(0, today - DAILY_ATTEMPT_LIMIT),
      sharedTotalLimit: DAILY_TOTAL_ATTEMPT_LIMIT,
      activeSites: sites?.count ?? null,
      daily: usage,
      uniqueUsers: null,
      telemetry,
      referenceReliability: await readReferenceMetrics(db, day),
      quality: await readQuality(db, day),
    },
    delivery: deliveryMetrics(),
    cost: {
      actualBilledUsd: null,
      additionalCommittedUsd: 0,
      neuronSamples: samples,
      reportedNeurons: neurons,
      grossEquivalentUsd: neurons === null ? null : (neurons * 0.011) / 1000,
      freeDailyNeurons: 10000,
      rateUsdPer1000: 0.011,
      coverageNote:
        "Gross value of reported Studio inference only, before free allowance; not an invoice, account-wide consumption, or cost for unreported calls.",
    },
  };
}
