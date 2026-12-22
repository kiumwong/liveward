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
  validateLibraryFeatures,
  ReferenceError,
} from "./references.mjs";
import { repairDocument, stripInjectedFonts } from "../public/design.js";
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
import { previewSectionEdit } from "./section-editor.mjs";
import {
  ACTION_ID,
  claimAction,
  effectiveChanges,
  releaseAction,
  refineMessages,
  refineSection,
  sectionRefineEnabled,
  validRefineRequest,
} from "./section-refine.mjs";
import {
  generateSections,
  sectionMessages,
  structuredGenerationEnabled,
  exactRepair,
  emptyFactsReport,
  factsFound,
  scrubFieldFacts,
} from "./section-generation.mjs";
import { newSelectNonce, renderSelectPreview, sectionSelectEnabled } from "./section-select.mjs";
import { createGoogleRuntime, isGoogleAuthPath } from "./auth/google-runtime.mjs";
import { createAuthDispatcher, isPublicGoogleAuthPath } from "./auth/public-google-runtime.mjs";
import { createGoogleCallback } from "./auth/google-callback.mjs";
import { createGoogleIntent } from "./auth/google-identity.mjs";
import { runPublicAuthCleanup } from "./auth/public-oauth-retention.mjs";
import { closureSchedules, dispatchClosureSchedule } from "./auth/closure-schedule.mjs";
import { digestToken, issueSession } from "./auth/session.mjs";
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
// Browser fallback for inspiration sites (Cloudflare Browser Run). Off
// unless BROWSER_REFERENCES is "on" and the BROWSER binding exists. Each
// render reserves one of DAILY_BROWSER_RENDERS per UTC day in the existing
// quota table first, so usage stays well inside the Workers Free allowance
// (10 browser-minutes a day) and at $0 even on a paid plan's included hours.
export const DAILY_BROWSER_RENDERS = 30;
export async function reserveBrowserRender(db, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Invalid reservation");
  const result = await db
    .prepare(
      "INSERT INTO generation_quota(day,count) VALUES (?1,1) ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+1 WHERE generation_quota.count < ?2 RETURNING count",
    )
    .bind("!browser:" + day, DAILY_BROWSER_RENDERS)
    .all();
  return (
    result?.success === true &&
    Array.isArray(result.results) &&
    result.results.length === 1 &&
    Number.isSafeInteger(result.results[0].count) &&
    result.results[0].count <= DAILY_BROWSER_RENDERS
  );
}
const MAX_RENDERED = 524288;
export function browserFallback(env, now = Date.now) {
  if (env.BROWSER_REFERENCES !== "on" || typeof env.BROWSER?.quickAction !== "function" || !env.DB)
    return undefined;
  return async (url) => {
    const day = new Date(now()).toISOString().slice(0, 10);
    try {
      if (!(await reserveBrowserRender(env.DB, day))) return null;
    } catch {
      return null;
    }
    const out = await env.BROWSER.quickAction("content", {
      url,
      gotoOptions: { waitUntil: "networkidle2", timeout: 15000 },
      rejectResourceTypes: ["image", "media", "font"],
    });
    let text = null;
    if (typeof out === "string") text = out;
    else if (out instanceof Response) {
      if (!out.ok) {
        await out.body?.cancel();
        // The browser ran but got no page: reported as "failed", not unavailable.
        throw Error("Browser render failed");
      }
      const type = out.headers.get("content-type") ?? "";
      text = /json/i.test(type) ? (await out.json())?.result : await out.text();
    } else if (typeof out?.result === "string") text = out.result;
    // null means only "browser not used" (limit reached or counter unavailable).
    return typeof text === "string" ? text.slice(0, MAX_RENDERED) : undefined;
  };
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
  photoOptions = null,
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
    const result = await generateText(
      runner,
      model,
      messages,
      () => progress("validate-output", "Checking generated HTML and preparing embedded artwork."),
      photoOptions,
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
// Matches /photos and anything under it, also when percent-encoded, with
// repeated leading slashes or in another case, so no spelling of the path
// reaches the static assets.
// Slice-2 (#165) ASSETS photo switch: default off. Only the exact
// string "true" enables Worker pre-resolution through env.ASSETS;
// absent any other value, generation and publish keep today's
// bundled-catalog behavior and no photo file is ever fetched. The
// /photos guard below is unchanged either way.
export const assetsPhotosOptions = (env, url) =>
  env.ASSETS_PHOTOS_ENABLED === "true" && typeof env.ASSETS?.fetch === "function"
    ? { assets: env.ASSETS, baseUrl: url ? url.href : undefined }
    : null;
export function isStockPhotoPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // Malformed encoding: check the raw path.
  }
  return /^\/+photos(?:[/\\]|$)/i.test(decoded);
}
async function handle(req, env, progress = () => {}, observe = () => {}) {
  const url = new URL(req.url);
  if (url.pathname === "/api/health" && req.method === "GET")
    return json({
      status: "ok",
      version: "0.5.9",
      configured: !!(env.AI && env.DB && env.PILOT_TOKEN?.length >= 32),
      // A boolean only, never configuration: lets the Studio offer the
      // editable-sections option (#117 item 11).
      sectionEditing: structuredGenerationEnabled(env),
      sectionRefine: sectionRefineEnabled(env),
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
    // Licensed stock photo files (#165) are read only through env.ASSETS and
    // embedded inline with credits; they are never served as standalone
    // public files (Pixabay Content License bars standalone redistribution).
    if (isStockPhotoPath(url.pathname))
      return new Response("Not found", { status: 404, headers: base });
    if (!url.pathname.startsWith("/api/")) {
      const response = await env.ASSETS.fetch(req);
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(base)) headers.set(key, value);
      const publicSignIn =
        // Workers static assets serve /sign-in.html at /sign-in after a redirect.
        (url.pathname === "/sign-in.html" || url.pathname === "/sign-in") &&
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
    if (!authorized(req, env)) return json({ error: "Pilot authorization required" }, 401);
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
        const render = browserFallback(env);
        let readBy = "fetch";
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
          render
            ? {
                render,
                onRendered: () => {
                  readBy = "browser";
                  stats.browserRendered = true;
                  observe(stats);
                },
              }
            : undefined,
        );
        return json({
          evidence,
          projectionStatus,
          ...(readBy === "browser" ? { readBy } : {}),
          ...(projection ? { projection } : {}),
        });
      } catch (e) {
        if (e instanceof ReferenceError) return json({ error: e.message, code: e.code }, e.status);
        throw e;
      }
    }
    if (url.pathname === "/api/sections/preview") {
      // Stateless section edit preview: no inference, no storage, no quota.
      if (!structuredGenerationEnabled(env))
        return json({ error: "Section editing is not available.", code: "sections_off" }, 404);
      const result = previewSectionEdit(body, "rev-" + crypto.randomUUID());
      if (!result.ok) return json({ error: result.message, code: result.code }, 422);
      return json({
        html: result.html,
        quality: result.quality,
        revision: result.revision,
        sections: result.sections,
      });
    }
    if (url.pathname === "/api/sections/select-preview") {
      // Click/tap selection preview (#180): renderer output plus one
      // nonce-authorized select-only script. No inference, storage or quota.
      // The returned HTML is for an opaque-sandbox preview frame only and is
      // never a draft (exactRepair rejects it).
      if (!sectionSelectEnabled(env))
        return json({ error: "Section selection is not available.", code: "select_off" }, 404);
      let preview;
      try {
        preview = renderSelectPreview(body?.revision, newSelectNonce());
      } catch {
        return json(
          { error: "That page can't be selected by section.", code: "invalid_request" },
          422,
        );
      }
      return json(preview);
    }
    if (url.pathname === "/api/sections/refine") {
      // AI refinement of one section (#117 item 13, default off, paid).
      if (!sectionRefineEnabled(env))
        return json({ error: "AI section refinement is not available.", code: "refine_off" }, 404);
      if (typeof body?.actionId !== "string" || !ACTION_ID.test(body.actionId))
        return json(
          {
            error: "actionId must be a lowercase UUID v4, new for each rewrite.",
            code: "invalid_action",
          },
          400,
        );
      if (!validRefineRequest(body))
        return json(
          {
            error: "Select a section and describe the change in 1 to 500 characters.",
            code: "invalid_request",
          },
          400,
        );
      const model = chooseModel(body.model, env.AI_MODEL);
      if (!model) return json({ error: "Configured default unavailable" }, 503);
      const section = body.revision.sections.find((s) => s.id === body.sectionId);
      const messages = refineMessages(body.revision, body.sectionId, body.instruction.trim());
      let neurons;
      try {
        neurons = dispatchBound(model, messages);
      } catch (error) {
        if (error instanceof GenerationError)
          return json({ error: error.message, code: error.code }, error.status);
        throw error;
      }
      // One charge per user action: a repeated actionId is refused before
      // any reservation or inference (double submit, uncertain-response retry).
      let claimed;
      try {
        claimed = await claimAction(env.DB, body.actionId);
      } catch {
        return json(
          {
            error: "Rewrites are unavailable right now, and you were not charged. Try again later.",
            code: "action_unavailable",
          },
          503,
        );
      }
      if (!claimed)
        return json(
          {
            error:
              "This rewrite request was already received, so it was not charged again. Ask again to make a new rewrite.",
            code: "duplicate_action",
          },
          409,
        );
      // Charged to the same daily caps as a generation, before dispatch.
      const day = new Date().toISOString().slice(0, 10);
      const quota = await reserveGeneration(env.DB, day, neurons);
      if (!quota) await releaseAction(env.DB, body.actionId);
      if (!quota)
        return json(
          {
            error: "Daily pilot attempt or neuron allowance reached. Resets at midnight UTC.",
            code: "pilot_limit",
            attemptsRemaining: 0,
          },
          429,
        );
      const attemptsRemaining = Math.max(0, DAILY_ATTEMPT_LIMIT - quota.count);
      try {
        const result = await refineSection(env.AI, model, messages, section.kind);
        // A reply that repeats the current text is not a new revision. The
        // completed inference stays charged.
        // Invented-fact guard (0.5.8): the user's facts are their
        // instruction plus the current page copy, which they can edit.
        const factsReport = emptyFactsReport();
        const source = [
          body.instruction,
          ...body.revision.sections.flatMap((s) => Object.values(s.fields ?? {})),
        ]
          .filter((t) => typeof t === "string")
          .join("\n");
        const changes = effectiveChanges(
          section,
          scrubFieldFacts(result.changes, source, factsReport),
        );
        if (!Object.keys(changes).length)
          throw new GenerationError(
            "no_change",
            "The AI kept this section as it is. Try a more specific instruction.",
            422,
            result.metrics,
          );
        const edit = previewSectionEdit(
          { revision: body.revision, sectionId: body.sectionId, changes },
          "rev-" + crypto.randomUUID(),
        );
        if (!edit.ok)
          throw new GenerationError(
            "section_output",
            "The model's edit did not pass the section checks. Try again.",
            502,
            result.metrics,
          );
        return json({
          html: edit.html,
          quality: factsFound(factsReport) ? { ...edit.quality, facts: factsReport } : edit.quality,
          revision: edit.revision,
          sections: edit.sections,
          changes: Object.keys(changes),
          model: model.id,
          metrics: result.metrics,
          attemptsRemaining,
        });
      } catch (error) {
        const e =
          error instanceof GenerationError
            ? error
            : new GenerationError("generation_error", "Section refinement failed.");
        console.warn("Liveward section refine", model.id, e.code);
        return json(
          {
            error: e.message,
            code: e.code,
            model: model.id,
            metrics: e.metrics,
            attemptsRemaining,
          },
          e.status,
        );
      }
    }
    if (url.pathname === "/api/generate") {
      progress("validate", "Checking your project requirements and inspiration.");
      let references;
      let library;
      try {
        references = validateEvidence(body.references ?? []);
        library = validateLibraryFeatures(body.libraryFeatures);
        if (references.some((e) => e.kind !== "website"))
          return json({ error: "Only website inspiration references are accepted." }, 400);
      } catch (e) {
        if (e instanceof ReferenceError) return json({ error: e.message }, 400);
        throw e;
      }
      if (typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > MAX_PROMPT)
        return json({ error: "Enter a prompt of 1–4000 characters" }, 400);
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
      // Embedded heading fonts are re-injected after generation; never send them to the model.
      if (typeof body.html === "string") body.html = stripInjectedFonts(body.html);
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
      // One validated ASSETS option for the whole request (#165 P0):
      // guidance, direct generation, fallback and refinement must all
      // make the same expanded-vs-legacy decision from the same object,
      // so guidance can never promise photos the resolver will not
      // serve (or vice versa). Flag off this is null and every call
      // below keeps exact legacy behavior.
      const photoOptions = assetsPhotosOptions(env, url);
      // Section generation (V0.6, default off): new sites only, Workers AI
      // only. Without the switch the request is byte-identical to before.
      // Catalog feature picks (libraryFeatures) aren't in the section
      // contract yet, so a request with picks takes the HTML path rather
      // than silently dropping them.
      const structured =
        structuredGenerationEnabled(env) &&
        body.structured === true &&
        !body.html &&
        !library.length;
      const messages = structured
        ? sectionMessages(body.prompt, evidenceContext(references))
        : generationMessages(
            body.prompt,
            body.html,
            model,
            evidenceContext(references),
            library,
            photoOptions,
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
      const quota = await reserveGeneration(env.DB, day, neurons);
      const autoModel = body.model === undefined || body.model === "auto";
      const fallback =
        !quota &&
        !structured &&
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
          photoOptions,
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
        if (structured) {
          progress("generate", "Planning editable sections with " + model.label + ".");
          const result = await generateSections(
            env.AI,
            model,
            messages,
            "rev-" + crypto.randomUUID(),
          );
          // Same repair pipeline as the HTML path. The renderer's own CSP
          // meta is removed by repair (served pages get SITE_CSP as a header,
          // and publish repairs again), so that one change is expected; any
          // other adjustment means the renderer drifted and fails closed.
          const repaired = exactRepair(result.html);
          if (!repaired || !validHtml(repaired.html))
            throw new GenerationError(
              "structured_output",
              "The model did not return an editable website. Try again.",
              502,
              result.metrics,
            );
          progress("ready", "Editable sections validated. Preparing preview.");
          return json({
            html: repaired.html,
            model: model.id,
            metrics: result.metrics,
            quality: result.facts ? { ...repaired.quality, facts: result.facts } : repaired.quality,
            revision: result.revision,
            sections: result.manifest,
            attemptsRemaining: Math.max(0, DAILY_ATTEMPT_LIMIT - quota.count),
          });
        }
        progress("generate", "Generating website with " + model.label + ".");
        const result = await generateText(
          env.AI,
          model,
          messages,
          () =>
            progress("validate-output", "Checking generated HTML and preparing embedded artwork."),
          photoOptions,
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
      const repaired = repairDocument(body.html, assetsPhotosOptions(env, url) ? "preserve" : null);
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
