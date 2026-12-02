// Metrics are founder-only and contain no prompts, HTML, URLs, IPs or account identities.
import {
  BROWSER_DAILY_CAP_SECONDS,
  BROWSER_ESTIMATED_SECONDS_PER_CHECK,
} from "./browser-reference.mjs";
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
// SHA-256 of a hostname only, never the URL. Hostnames are founder-typed
// public site names; the hash lets repeated failures for one site be grouped
// in private telemetry without storing the hostname itself.
export async function hostHashForUrl(value) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    if (!hostname) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(hostname));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
// Daily Browser Rendering budget, derived from the recorded actual seconds
// in reference_metrics (migration 0006 adds the browser_seconds column).
// Fails closed: when the column is missing (migration unapplied) or the
// database is unavailable, the budget is unknown and no browser fetch may
// run, so the free tier can never be exceeded by code that cannot see its
// own spend. Callers distinguish "budget-exhausted" (spend known, cap
// reached) from "budget-unknown" (spend unknowable) for the Studio note.
export async function readBrowserBudget(db) {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const row = await db
      .prepare("SELECT COALESCE(SUM(browser_seconds),0) AS used FROM reference_metrics WHERE day=?")
      .bind(day)
      .first();
    const used = Math.max(0, Math.trunc(Number(row?.used) || 0));
    const remaining = Math.max(0, BROWSER_DAILY_CAP_SECONDS - used);
    if (remaining < BROWSER_ESTIMATED_SECONDS_PER_CHECK)
      return {
        usedSeconds: used,
        remainingSeconds: remaining,
        available: false,
        reason: "budget-exhausted",
      };
    return { usedSeconds: used, remainingSeconds: remaining, available: true, reason: null };
  } catch {
    return { usedSeconds: null, remainingSeconds: 0, available: false, reason: "budget-unknown" };
  }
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
  // Additive 0005 telemetry (host hash, timestamp, session, stage, DNS kind).
  // The extended columns exist only after migration 0005 is applied, which
  // needs founder approval and is never automatic. Try the extended insert
  // first; if the table has no such columns the statement fails and the
  // legacy insert still records the core outcome, so unapplied migrations
  // never lose telemetry or break analysis.
  const hostHash =
    typeof event.hostHash === "string" && /^[a-f0-9]{64}$/.test(event.hostHash)
      ? event.hostHash
      : null;
  const dnsKind =
    typeof event.dnsKind === "string" &&
    ["dns_transport", "dns_bad_status", "dns_mixed_nxdomain"].includes(event.dnsKind)
      ? event.dnsKind
      : null;
  // Actual browser seconds spent on this reference (migration 0006 column).
  // Only browser-fetched references set it; the Worker path leaves it null
  // so the daily budget sum counts browser time only.
  const browserSeconds =
    typeof event.browserSeconds === "number" &&
    Number.isFinite(event.browserSeconds) &&
    event.browserSeconds >= 0 &&
    event.browserSeconds <= 3600
      ? Math.ceil(event.browserSeconds)
      : null;
  // A successful browser-fetched reference is its own stage, so the ops
  // dashboard can tell browser recoveries apart from Worker-fetch success.
  const stage =
    success && event.browserUsed === true
      ? "browser"
      : typeof event.stage === "string" && event.stage
        ? event.stage.slice(0, 32)
        : referenceStage(reason, success);
  // Three-tier insert, stepping down only on a missing-column error:
  // 0005 columns + browser_seconds (0006), then 0005 columns, then the
  // original six columns. Each migration is independently approvable, so a
  // Worker running with 0005 applied but 0006 unapplied still records the
  // 0005 telemetry instead of dropping to the legacy row, and a Worker with
  // neither applied still records the core outcome.
  const inserts = [
    {
      sql: "INSERT INTO reference_metrics(day,outcome,duration_ms,dns_attempts,fallback_used,fallback_resolved,host_hash,created_at,session_id,stage,dns_kind,browser_seconds) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      args: [
        day,
        reason,
        duration,
        dnsAttempts,
        fallbackUsed,
        fallbackResolved,
        hostHash,
        new Date().toISOString(),
        event.session,
        stage,
        dnsKind,
        browserSeconds,
      ],
    },
    {
      sql: "INSERT INTO reference_metrics(day,outcome,duration_ms,dns_attempts,fallback_used,fallback_resolved,host_hash,created_at,session_id,stage,dns_kind) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      args: [
        day,
        reason,
        duration,
        dnsAttempts,
        fallbackUsed,
        fallbackResolved,
        hostHash,
        new Date().toISOString(),
        event.session,
        stage,
        dnsKind,
      ],
    },
    {
      sql: "INSERT INTO reference_metrics(day,outcome,duration_ms,dns_attempts,fallback_used,fallback_resolved) VALUES(?,?,?,?,?,?)",
      args: [day, reason, duration, dnsAttempts, fallbackUsed, fallbackResolved],
    },
  ];
  for (const [index, insert] of inserts.entries()) {
    try {
      const result = await db
        .prepare(insert.sql)
        .bind(...insert.args)
        .run();
      return result?.success === true;
    } catch (e) {
      // Step down only when columns are missing; any other failure must
      // not risk a second write for the same reference operation. The last
      // tier has no new columns, so any failure there ends the attempt.
      if (index === inserts.length - 1 || !/no (?:such )?column/i.test(String(e?.message ?? e)))
        return false;
    }
  }
  return false;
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
        "SELECT operation,model,COUNT(*) AS requests,SUM(CASE WHEN status BETWEEN 200 AND 299 THEN 1 ELSE 0 END) AS successes,AVG(duration_ms) AS avg_ms,SUM(inference) AS inference_attempts,SUM(CASE WHEN inference=1 AND neurons IS NOT NULL THEN 1 ELSE 0 END) AS neuron_samples,SUM(neurons) AS neurons,SUM(total_tokens) AS tokens,SUM(input_tokens) AS input_tokens,SUM(output_tokens) AS output_tokens,SUM(CASE WHEN inference=1 AND reference_count>0 THEN 1 ELSE 0 END) AS guided_attempts FROM operation_metrics WHERE day>=? GROUP BY operation,model ORDER BY operation,model",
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
    telemetry = { rows: rows.results ?? [], sessions, daily: daily.results ?? [] };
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
      remaining: Math.max(0, 10 - today),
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
