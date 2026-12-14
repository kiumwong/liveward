import {
  readOps,
  recordMetric,
  recordReferenceMetric,
  recordQualityMetric,
  studioSession,
} from "./ops.mjs";
import {
  inspectInspirationLink,
  validateEvidence,
  evidenceContext,
  ReferenceError,
} from "./references.mjs";
import { repairDocument } from "../public/design.js";
import {
  chooseModel,
  dispatchBound,
  generationMessages,
  generateText,
  GenerationError,
  DAILY_ATTEMPT_LIMIT,
  DAILY_NEURON_LIMIT,
} from "./generation.mjs";
import {
  reserveFirstFallback,
  fallbackRunner,
  enabledFallbacks,
  holdProvider,
  claimDispatch,
} from "./providers.mjs";
import { SITE_CSP } from "./site-csp.mjs";
import { createGoogleRuntime, isGoogleAuthPath } from "./auth/google-runtime.mjs";
import { createAuthDispatcher, isPublicGoogleAuthPath } from "./auth/public-google-runtime.mjs";
import { createGoogleCallback } from "./auth/google-callback.mjs";
import { createGoogleIntent } from "./auth/google-identity.mjs";
import { runPublicAuthCleanup } from "./auth/public-oauth-retention.mjs";
import { closureSchedules, dispatchClosureSchedule } from "./auth/closure-schedule.mjs";
import { digestToken, getSession, issueSession, readSessionCookie } from "./auth/session.mjs";
import { allowSessionMutation } from "./auth/request-security.mjs";
import { createD1GoogleAccountStore } from "./auth/google-account-store.mjs";
export { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT };
const MAX_HTML = 160000;
const MAX_PROMPT = 4000;
const base = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
function json(body, status = 200) {
  return Response.json(body, { status, headers: base });
}
export function validHtml(html) {
  return (
    typeof html === "string" &&
    html.length <= MAX_HTML &&
    /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(html) &&
    /<\/html>\s*$/i.test(html)
  );
}
export function extractHtml(raw) {
  if (typeof raw !== "string") throw new Error("Model returned no text");
  const cleaned = raw
    .trim()
    .replace(/^\x60\x60\x60(?:html)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "")
    .trim();
  if (!validHtml(cleaned)) throw new Error("Model did not return a complete HTML document");
  return cleaned;
}
async function readBody(req) {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    throw new Error("Expected JSON");
  if (!req.body) throw new Error("Missing body");
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 240000) {
      await reader.cancel();
      throw new Error("Request too large");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged));
}
function authorized(req, env) {
  return (
    typeof env.PILOT_TOKEN === "string" &&
    env.PILOT_TOKEN.length >= 32 &&
    req.headers.get("Authorization") === "Bearer " + env.PILOT_TOKEN
  );
}
// The two rows are updated in one SQLite statement, never in separate writes.
export async function reserveGeneration(db, day, neurons) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(neurons) || neurons <= 0)
    throw Error("Invalid reservation");
  if (neurons > DAILY_NEURON_LIMIT) return null;
  // Prefix sorts before calendar dates, preserving existing date-range metrics.
  // An old-format day with attempts but no reservation history fails closed.
  const key = "!neurons:" + day;
  const result = await db
    .prepare(
      "WITH previous AS MATERIALIZED (SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS attempts, (SELECT count FROM generation_quota WHERE day=?2) AS neurons), deltas(day,delta) AS (VALUES (?1,1),(?2,?3)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE attempts BETWEEN 0 AND ?4 AND (neurons IS NOT NULL OR attempts=0) AND COALESCE(neurons,0) BETWEEN 0 AND ?5-?3 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(day, key, neurons, DAILY_ATTEMPT_LIMIT - 1, DAILY_NEURON_LIMIT)
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) return null;
  const attempt = result.results.find((row) => row.day === day);
  const bound = result.results.find((row) => row.day === key);
  if (
    result.results.length !== 2 ||
    !Number.isSafeInteger(attempt?.count) ||
    attempt.count < 1 ||
    attempt.count > DAILY_ATTEMPT_LIMIT ||
    !Number.isSafeInteger(bound?.count) ||
    bound.count < neurons ||
    bound.count > DAILY_NEURON_LIMIT
  )
    throw Error("Invalid quota reservation");
  return attempt;
}
// Guest generation (founder decision: 1 generation per guest, from a guest
// pool of 5 a day inside the shared cap). Off unless GUEST_GENERATION is
// "on". A guest is a per-day HMAC of the connecting IP (never stored raw),
// keyed with the pilot token, so it can't be listed or linked across days.
export const GUEST_POOL_LIMIT = 5;
export const guestGenerationEnabled = (env) =>
  env.GUEST_GENERATION === "on" &&
  typeof env.PILOT_TOKEN === "string" &&
  env.PILOT_TOKEN.length >= 32;
export async function guestKey(env, req, day) {
  const ip = req.headers.get("CF-Connecting-IP");
  if (!ip || ip.length > 64) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.PILOT_TOKEN),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("guest|" + day + "|" + ip)),
  );
  return btoa(String.fromCharCode(...mac.subarray(0, 16)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
// The shared attempt and neuron rows, the day's guest pool row and this
// guest's row move together in one SQLite statement, or not at all.
// Returns { attempt } on success, or { refused: "guest_used" | "guest_pool"
// | "pilot_limit" }.
export async function reserveGuestGeneration(db, day, guest, neurons) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !/^[A-Za-z0-9_-]{16,43}$/.test(guest ?? "") ||
    !Number.isSafeInteger(neurons) ||
    neurons <= 0
  )
    throw Error("Invalid reservation");
  if (neurons > DAILY_NEURON_LIMIT) return { refused: "pilot_limit" };
  const bound = "!neurons:" + day;
  const pool = "!guest:" + day;
  const mine = "!guest:" + day + ":" + guest;
  const result = await db
    .prepare(
      "WITH previous AS MATERIALIZED (SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS attempts, (SELECT count FROM generation_quota WHERE day=?2) AS neurons, COALESCE((SELECT count FROM generation_quota WHERE day=?6),0) AS pool, COALESCE((SELECT count FROM generation_quota WHERE day=?7),0) AS mine), deltas(day,delta) AS (VALUES (?1,1),(?2,?3),(?6,1),(?7,1)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE attempts BETWEEN 0 AND ?4 AND (neurons IS NOT NULL OR attempts=0) AND COALESCE(neurons,0) BETWEEN 0 AND ?5-?3 AND pool BETWEEN 0 AND ?8 AND mine=0 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(
      day,
      bound,
      neurons,
      DAILY_ATTEMPT_LIMIT - 1,
      DAILY_NEURON_LIMIT,
      pool,
      mine,
      GUEST_POOL_LIMIT - 1,
    )
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) {
    const row = await db
      .prepare(
        "SELECT (SELECT count FROM generation_quota WHERE day=?1) AS mine, (SELECT count FROM generation_quota WHERE day=?2) AS pool",
      )
      .bind(mine, pool)
      .first();
    if (row?.mine > 0) return { refused: "guest_used" };
    if (row?.pool >= GUEST_POOL_LIMIT) return { refused: "guest_pool" };
    return { refused: "pilot_limit" };
  }
  const by = (key) => result.results.find((row) => row.day === key)?.count;
  const attempt = by(day);
  if (
    result.results.length !== 4 ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    attempt > DAILY_ATTEMPT_LIMIT ||
    !(by(bound) >= neurons && by(bound) <= DAILY_NEURON_LIMIT) ||
    !(by(pool) >= 1 && by(pool) <= GUEST_POOL_LIMIT) ||
    by(mine) !== 1
  )
    throw Error("Invalid quota reservation");
  return { attempt: { day, count: attempt } };
}
// Classifies a refused reservation. Only "exhausted" (a well-formed ledger
// whose attempt or neuron ceiling cannot take this request) may move work to
// a fallback provider; "oversize" and "unknown" fail closed (LW90-REVIEW-01).
export async function quotaExhaustion(db, day, neurons) {
  if (!Number.isSafeInteger(neurons) || neurons <= 0) return "unknown";
  if (neurons > DAILY_NEURON_LIMIT) return "oversize";
  try {
    const row = await db
      .prepare(
        "SELECT (SELECT count FROM generation_quota WHERE day=?1) AS attempts, (SELECT count FROM generation_quota WHERE day=?2) AS neurons",
      )
      .bind(day, "!neurons:" + day)
      .first();
    const ok = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
    if (!ok(row?.attempts, DAILY_ATTEMPT_LIMIT) || !ok(row?.neurons, DAILY_NEURON_LIMIT))
      return "unknown";
    if (row.attempts >= DAILY_ATTEMPT_LIMIT || row.neurons + neurons > DAILY_NEURON_LIMIT)
      return "exhausted";
    return "unknown";
  } catch {
    return "unknown";
  }
}
// Generation through a free fallback provider (see src/providers.mjs). Same
// prompt, extraction, repair and validation as Cloudflare; the reservation is
// already made and is never refunded. No retry on another provider.
async function generateWithFallback(
  provider,
  reservation,
  bound,
  reservedAt,
  env,
  messages,
  references,
  body,
  progress,
  observe,
) {
  const model = provider.model;
  // Recheck eligibility (kill switch, activation, attestation freshness) at
  // dispatch, after the reservation; the reservation is kept either way.
  if (
    !enabledFallbacks(env, Date.now()).includes(provider) ||
    !(await claimDispatch(env.DB, provider, reservation, reservedAt))
  )
    return json({ error: "Fallback provider is unavailable.", code: "fallback_unavailable" }, 503);
  observe({
    operation: body.html ? "refine" : "generate",
    model: provider.key + "/" + model.id,
    referenceCount: references.length,
    inference: true,
    visualReferences: references.filter((e) => e.observations.visual).length,
  });
  try {
    progress("generate", "Daily Cloudflare allowance used; generating with " + model.label + ".");
    const runner = fallbackRunner(provider, env, bound, globalThis.fetch, () =>
      holdProvider(env.DB, provider),
    );
    const result = await generateText(runner, model, messages, () =>
      progress("validate-output", "Checking generated HTML and preparing embedded artwork."),
    );
    if (!validHtml(result.html))
      throw new GenerationError(
        "incomplete_html",
        "The model did not return a complete website.",
        502,
        result.metrics,
      );
    progress("ready", "Complete HTML validated. Preparing preview.");
    if (result.quality.total)
      progress("repair", "Adjusted unsupported resources for the secure preview.");
    return json({
      html: result.html,
      model: model.id,
      provider: provider.key,
      metrics: result.metrics,
      quality: result.quality,
    });
  } catch (error) {
    const e =
      error instanceof GenerationError
        ? error
        : new GenerationError("generation_error", "Website generation failed.");
    console.warn("Liveward generation", provider.key + "/" + model.id, e.code);
    return json(
      {
        error: e.message,
        code: e.code,
        model: model.id,
        provider: provider.key,
        metrics: e.metrics,
      },
      e.status,
    );
  }
}
async function handle(req, env, progress = () => {}, observe = () => {}) {
  const url = new URL(req.url);
  if (url.pathname === "/api/health" && req.method === "GET")
    return json({
      status: "ok",
      version: "0.5.6",
      configured: !!(env.AI && env.DB && env.PILOT_TOKEN?.length >= 32),
      guestGeneration: guestGenerationEnabled(env),
    });
  if (url.pathname === "/api/model-default" && req.method === "GET") {
    const model = chooseModel("auto", env.AI_MODEL);
    return model
      ? json({ id: model.id, label: model.label })
      : json({ error: "Configured default unavailable" }, 503);
  }
  const site = url.pathname.match(/^\/s\/([0-9a-f-]{36})$/);
  try {
    if (site && req.method === "GET") {
      const row = await env.DB.prepare("SELECT html FROM sites WHERE id=?").bind(site[1]).first();
      if (!row) return new Response("Website not found", { status: 404, headers: base });
      return new Response(row.html, {
        headers: {
          ...base,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": SITE_CSP,
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    }
    if (!url.pathname.startsWith("/api/")) {
      const response = await env.ASSETS.fetch(req);
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(base)) headers.set(key, value);
      const publicSignIn =
        url.pathname === "/sign-in.html" &&
        env.GOOGLE_AUTH_MODE === "public" &&
        env.PUBLIC_GOOGLE_AUTH_ENABLED === "true";
      headers.set(
        "Content-Security-Policy",
        publicSignIn
          ? "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' about: https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
          : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' about:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
      if (publicSignIn) headers.set("Cross-Origin-Opener-Policy", "same-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    // A guest (no pilot token) may only create one new site, from the Studio
    // itself, when guest generation is on. Everything else needs the token.
    const guest =
      !authorized(req, env) &&
      url.pathname === "/api/generate" &&
      guestGenerationEnabled(env) &&
      allowSessionMutation(req, env.STUDIO_ORIGIN);
    if (!guest && !authorized(req, env))
      return json({ error: "Pilot authorization required" }, 401);
    // Only a confirmed signed-out caller is a guest (LW143 ChatGPT). A
    // signed-in account never spends the guest allowance: until account
    // generation exists it gets a typed refusal, and an unreadable session
    // fails closed. Both happen before any reservation or inference.
    if (guest) {
      const cookieHeader = req.headers.get("Cookie");
      // A session cookie that is present but malformed, or sent twice, is
      // ambiguous, not signed out: fail closed like an unreadable session.
      const presented = (cookieHeader ?? "")
        .split(";")
        .filter((part) => part.trim().startsWith("__Host-liveward_session=")).length;
      const ambiguous = presented > 1 || (presented === 1 && !readSessionCookie(cookieHeader));
      const session = ambiguous
        ? { status: "unavailable" }
        : await getSession({
            store: createD1GoogleAccountStore(env.DB),
            cookieHeader,
            now: Date.now(),
          });
      if (session.status === "authenticated")
        return json(
          {
            error: "You're signed in. Generation for accounts opens soon; your draft is unchanged.",
            code: "account_generation_unavailable",
          },
          403,
        );
      if (session.status !== "anonymous")
        return json(
          {
            error: "We couldn't check your sign-in. Your draft is unchanged. Try again shortly.",
            code: "session_unavailable",
          },
          503,
        );
    }
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    let body;
    try {
      body = await readBody(req);
    } catch {
      return json({ error: "Invalid or oversized JSON request" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return json({ error: "Invalid request" }, 400);
    if (url.pathname === "/api/metrics") {
      if (body.days !== 7 && body.days !== 30)
        return json({ error: "Select a 7- or 30-day window." }, 400);
      return json(await readOps(env.DB, body.days));
    }
    if (url.pathname === "/api/references") {
      try {
        if (body.authorized !== true || typeof body.url !== "string")
          return json(
            {
              error: "Provide a public website link and confirm permission.",
              code: "invalid_reference",
            },
            400,
          );
        if (Object.keys(body).some((key) => !["url", "authorized"].includes(key)))
          return json({ error: "Only website inspiration links are accepted." }, 400);
        const stats = {
          dnsAttempts: 0,
          fallbackUsed: false,
          fallbackResolved: false,
        };
        observe(stats);
        let projection;
        let projectionStatus = "unavailable";
        const evidence = await inspectInspirationLink(
          body.url,
          fetch,
          (event) => {
            if (event.attempt) {
              stats.dnsAttempts += 1;
              if (event.provider === "google") stats.fallbackUsed = true;
            }
            if (event.resolved === "google") stats.fallbackResolved = true;
            if (event.dnsKind) stats.dnsKind = event.dnsKind;
            observe(stats);
          },
          (snapshot) => {
            projection = snapshot;
            // The server constructed a projection; actual measurement
            // happens in the client and may fail, so this is "available",
            // not "measured".
            projectionStatus = "available";
          },
          () => {
            projectionStatus = "unavailable";
          },
        );
        return json({ evidence, projectionStatus, ...(projection ? { projection } : {}) });
      } catch (e) {
        if (e instanceof ReferenceError) return json({ error: e.message, code: e.code }, e.status);
        throw e;
      }
    }
    if (url.pathname === "/api/generate") {
      progress("validate", "Checking your project requirements and inspiration.");
      let references;
      try {
        references = validateEvidence(body.references ?? []);
        if (references.some((e) => e.kind !== "website"))
          return json({ error: "Only website inspiration references are accepted." }, 400);
      } catch (e) {
        if (e instanceof ReferenceError) return json({ error: e.message }, 400);
        throw e;
      }
      if (typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > MAX_PROMPT)
        return json({ error: "Enter a prompt of 1–4000 characters" }, 400);
      // Guests get one new site with the default model: no refinement, model
      // choice, inspiration links or external fallback.
      if (
        guest &&
        (body.html != null ||
          references.length ||
          !(body.model === undefined || body.model === "auto") ||
          body.allowExternalFallback !== undefined)
      )
        return json(
          { error: "Sign in to refine, choose a model or add inspiration.", code: "guest_scope" },
          403,
        );
      if (body.html != null && !validHtml(body.html))
        return json(
          { error: "Existing HTML must be a complete document under 160000 characters" },
          400,
        );
      const model = chooseModel(body.model, env.AI_MODEL);
      if (!model)
        return body.model === undefined || body.model === "auto"
          ? json({ error: "Configured default unavailable" }, 503)
          : json({ error: "Unsupported model" }, 400);
      if (body.html && body.html.length > 48000)
        return json(
          {
            error:
              "Refinement input exceeds 48000 characters; remove embedded images or use manual editing.",
          },
          400,
        );
      progress(
        "prepare",
        references.length
          ? "Preparing design guidance from " + references.length + " inspiration website(s)."
          : "Preparing design guidance from your project description.",
      );
      const messages = generationMessages(
        body.prompt,
        body.html,
        model,
        evidenceContext(references),
      );
      let neurons;
      try {
        neurons = dispatchBound(model, messages);
      } catch (error) {
        if (error instanceof GenerationError)
          return json({ error: error.message, code: error.code }, error.status);
        throw error;
      }
      progress("quota", "Checking available generation quota.");
      const now = Date.now();
      const day = new Date(now).toISOString().slice(0, 10);
      let quota;
      if (guest) {
        const key = await guestKey(env, req, day);
        if (!key)
          return json(
            { error: "Guest generation is unavailable.", code: "guest_unavailable" },
            403,
          );
        const held = await reserveGuestGeneration(env.DB, day, key, neurons);
        if (held.refused)
          return json(
            {
              error:
                held.refused === "guest_used"
                  ? "You've used your free generation for today. Sign in to keep creating."
                  : held.refused === "guest_pool"
                    ? "Today's free guest generations are used up. Sign in to keep creating, or try again after midnight UTC."
                    : "Daily pilot attempt or neuron allowance reached. Resets at midnight UTC.",
              code: held.refused,
              attemptsRemaining: 0,
            },
            429,
          );
        quota = held.attempt;
      } else quota = await reserveGeneration(env.DB, day, neurons);
      const autoModel = body.model === undefined || body.model === "auto";
      const fallback =
        !quota &&
        !guest &&
        autoModel &&
        body.allowExternalFallback === true &&
        (await quotaExhaustion(env.DB, day, neurons)) === "exhausted"
          ? await reserveFirstFallback(env.DB, env, now, messages)
          : null;
      if (fallback)
        return await generateWithFallback(
          fallback.provider,
          fallback.reservation,
          fallback.bound,
          now,
          env,
          messages,
          references,
          body,
          progress,
          observe,
        );
      if (!quota)
        return json(
          {
            error: "Daily pilot attempt or neuron allowance reached. Resets at midnight UTC.",
            code: "pilot_limit",
            attemptsRemaining: 0,
          },
          429,
        );
      observe({
        operation: body.html ? "refine" : "generate",
        model: model.id,
        referenceCount: references.length,
        inference: true,
        visualReferences: references.filter((e) => e.observations.visual).length,
      });
      try {
        progress("generate", "Generating website with " + model.label + ".");
        const result = await generateText(env.AI, model, messages, () =>
          progress("validate-output", "Checking generated HTML and preparing embedded artwork."),
        );
        if (!validHtml(result.html))
          throw new GenerationError(
            "incomplete_html",
            "The model did not return a complete website.",
            502,
            result.metrics,
          );
        progress("ready", "Complete HTML validated. Preparing preview.");
        if (result.quality.total)
          progress("repair", "Adjusted unsupported resources for the secure preview.");
        return json({
          html: result.html,
          model: model.id,
          metrics: result.metrics,
          quality: result.quality,
          attemptsRemaining: Math.max(0, DAILY_ATTEMPT_LIMIT - quota.count),
        });
      } catch (error) {
        const e =
          error instanceof GenerationError
            ? error
            : new GenerationError("generation_error", "Website generation failed.");
        // Only fixed diagnostic codes; never log user prompts, raw provider data or secrets.
        console.warn("Liveward generation", model.id, e.code);
        return json(
          {
            error: e.message,
            code: e.code,
            model: model.id,
            metrics: e.metrics,
            attemptsRemaining: Math.max(0, DAILY_ATTEMPT_LIMIT - quota.count),
          },
          e.status,
        );
      }
    }
    if (url.pathname === "/api/publish") {
      progress("validate", "Checking the website document before publishing.");
      if (!validHtml(body.html))
        return json({ error: "Supply a complete HTML document under 160000 characters" }, 400);
      const repaired = repairDocument(body.html);
      if (!validHtml(repaired.html) || repaired.report.unsupported)
        return json(
          {
            error: "Review unsupported content and document size before publishing.",
            code: "quality_gate",
            quality: repaired.report,
          },
          422,
        );
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "Untitled";
      const id = crypto.randomUUID();
      progress("save", "Saving the website release to storage.");
      const saved = await env.DB.prepare("INSERT INTO sites(id,title,html) VALUES(?,?,?)")
        .bind(id, title || "Untitled", repaired.html)
        .run();
      if (!saved?.success)
        return json({ error: "Website storage did not confirm the release." }, 503);
      progress("release", "Website saved. Preparing its public link.");
      return json({ id, url: url.origin + "/s/" + id, quality: repaired.report }, 201);
    }
    if (url.pathname === "/api/unpublish") {
      if (typeof body.id !== "string" || !/^([0-9a-f-]{36})$/.test(body.id))
        return json({ error: "Invalid site ID" }, 400);
      await env.DB.prepare("DELETE FROM sites WHERE id=?").bind(body.id).run();
      return json({ removed: true });
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    console.error("Liveward request failed", error?.name);
    return json({ error: "Service unavailable. Check configuration or quota." }, 503);
  }
}

async function trackedHandle(req, env, progress) {
  const operation = new URL(req.url).pathname.slice(5);
  const session = studioSession(req);
  const tracked =
    req.method === "POST" &&
    session &&
    authorized(req, env) &&
    ["generate", "references", "publish", "unpublish"].includes(operation);
  if (!tracked) return handle(req, env, progress);
  const start = Date.now();
  const context = { session, operation, inference: false };
  const response = await handle(req, env, progress, (data) => Object.assign(context, data));
  try {
    const data = await response.clone().json();
    const event = {
      ...context,
      status: response.status,
      duration: Date.now() - start,
      metrics: data.metrics,
      code: data.code,
    };
    await recordMetric(env.DB, event);
    if (operation === "references") await recordReferenceMetric(env.DB, event);
    // A quality row is recorded only when a repair report exists, i.e. a
    // completed repair pass: generate/refine successes carry one, and a
    // publish 422 quality_gate carries one. Validation failures (400),
    // quota failures (429 pilot_limit) and generation failures produce no
    // report, so they leave no row. Attempts are counted separately from
    // operation_metrics (see the Generation attempts card), so a zero
    // repair-pass count must never be read as a clean render.
    if (["generate", "refine", "publish"].includes(event.operation) && data.quality)
      await recordQualityMetric(env.DB, { ...event, quality: data.quality });
  } catch {
    /* Telemetry is best effort. */
  }
  return response;
}

const STREAM_TYPE = "application/x-ndjson";
function streamOperation(req, env) {
  const encoder = new TextEncoder();
  let disconnected = false;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event) => {
        if (disconnected) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          disconnected = true;
        }
      };
      const progress = (stage, message) => send({ type: "progress", stage, message });
      void (async () => {
        try {
          const response = await trackedHandle(req, env, progress);
          const data = await response.json();
          send({ type: "result", status: response.status, data });
        } catch {
          send({
            type: "result",
            status: 503,
            data: { error: "Service unavailable. Check configuration or quota." },
          });
        } finally {
          if (!disconnected) controller.close();
        }
      })();
    },
    cancel() {
      disconnected = true;
    },
  });
  return new Response(stream, {
    headers: {
      ...base,
      "Content-Type": STREAM_TYPE + "; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}
export default {
  async scheduled(event, env) {
    if (Object.values(closureSchedules).includes(event?.cron)) {
      const result = await dispatchClosureSchedule(event, env);
      if (result.status === "disabled" || result.status === "completed") return;
      throw Error("Account lifecycle maintenance: " + result.status);
    }
    if (event?.cron !== "17 * * * *") throw Error("Unknown maintenance schedule");
    const result = await runPublicAuthCleanup(env);
    if (result === "disabled" || result === "completed") return;
    throw Error("Public authentication cleanup: " + result);
  },
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (isGoogleAuthPath(path) || isPublicGoogleAuthPath(path))
      return createAuthDispatcher(env, {
        createGoogleRuntime,
        createGoogleCallback,
        createGoogleIntent,
        digestToken,
        issueSession,
      })(req);
    if (
      req.method === "POST" &&
      ["/api/generate", "/api/publish"].includes(path) &&
      req.headers.get("Accept") === STREAM_TYPE &&
      authorized(req, env)
    )
      return streamOperation(req, env);
    return trackedHandle(req, env);
  },
};
