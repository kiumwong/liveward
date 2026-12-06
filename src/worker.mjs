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
import { CONTENT_CSP, repairDocument } from "../public/design.js";
import {
  chooseModel,
  dispatchBound,
  generationMessages,
  generateText,
  GenerationError,
} from "./generation.mjs";
import { checkReferenceMatch, repairPromptSuffix } from "./reference-match.mjs";
const MAX_HTML = 160000;
const MAX_PROMPT = 4000;
const SITE_CSP = "sandbox; " + CONTENT_CSP + "; frame-ancestors 'none'";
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
  if (neurons > 10000) return null;
  // Prefix sorts before calendar dates, preserving existing date-range metrics.
  // An old-format day with attempts but no reservation history fails closed.
  const key = "!neurons:" + day;
  const result = await db
    .prepare(
      "WITH previous AS MATERIALIZED (SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS attempts, (SELECT count FROM generation_quota WHERE day=?2) AS neurons), deltas(day,delta) AS (VALUES (?1,1),(?2,?3)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE attempts BETWEEN 0 AND 9 AND (neurons IS NOT NULL OR attempts=0) AND COALESCE(neurons,0) BETWEEN 0 AND 10000-?3 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(day, key, neurons)
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) return null;
  const attempt = result.results.find((row) => row.day === day);
  const bound = result.results.find((row) => row.day === key);
  if (
    result.results.length !== 2 ||
    !Number.isSafeInteger(attempt?.count) ||
    attempt.count < 1 ||
    attempt.count > 10 ||
    !Number.isSafeInteger(bound?.count) ||
    bound.count < neurons ||
    bound.count > 10000
  )
    throw Error("Invalid quota reservation");
  return attempt;
}
async function handle(req, env, progress = () => {}, observe = () => {}) {
  const url = new URL(req.url);
  if (url.pathname === "/api/health" && req.method === "GET")
    return json({
      status: "ok",
      version: "0.5.0",
      configured: !!(env.AI && env.DB && env.PILOT_TOKEN?.length >= 32),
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
      headers.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' about:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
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
      const day = new Date().toISOString().slice(0, 10);
      const quota = await reserveGeneration(env.DB, day, neurons);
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
        // Reference Match Check (palette): deterministically compare the
        // generated document's CSS colors against the primary reference's
        // distinctive palette colors. The check itself costs no
        // generation. When it fails, one bounded repair re-generation is
        // attempted — only if a second atomic quota reservation succeeds
        // (fail closed on quota or context limits: the original output is
        // returned with the check report, never an error). A repair
        // failure likewise keeps the original output. At most one repair
        // attempt per generation, and the repair reuses the same request
        // shape (refine stays a refine of the failed output; a fresh
        // generate stays fresh).
        let html = result.html;
        let metrics = result.metrics;
        let quality = result.quality;
        let attemptsRemaining = Math.max(0, 10 - quota.count);
        let referenceMatch = checkReferenceMatch(html, references);
        if (referenceMatch.checked && !referenceMatch.passed) {
          const repairMessages = generationMessages(
            body.prompt + "\n\n" + repairPromptSuffix(referenceMatch.missing),
            body.html ? html : null,
            model,
            evidenceContext(references),
          );
          let repairNeurons = null;
          try {
            repairNeurons = dispatchBound(model, repairMessages);
          } catch {
            repairNeurons = null;
          }
          if (repairNeurons === null) {
            referenceMatch = { ...referenceMatch, repairSkipped: "context_limit" };
          } else {
            const repairQuota = await reserveGeneration(env.DB, day, repairNeurons);
            if (!repairQuota) {
              referenceMatch = { ...referenceMatch, repairSkipped: "quota" };
            } else {
              attemptsRemaining = Math.max(0, 10 - repairQuota.count);
              progress(
                "repair",
                "Reference palette check failed; repairing with the exact reference colors.",
              );
              try {
                const repair = await generateText(env.AI, model, repairMessages, () =>
                  progress(
                    "validate-output",
                    "Checking generated HTML and preparing embedded artwork.",
                  ),
                );
                if (validHtml(repair.html)) {
                  const repairCheck = checkReferenceMatch(repair.html, references);
                  referenceMatch = {
                    ...repairCheck,
                    repaired: true,
                    repairPassed: repairCheck.passed,
                    previousMissing: referenceMatch.missing,
                  };
                  html = repair.html;
                  metrics = repair.metrics;
                  quality = repair.quality;
                }
              } catch (e) {
                referenceMatch = {
                  ...referenceMatch,
                  repairAttempted: true,
                  repairFailed: e instanceof GenerationError ? e.code : "generation_error",
                };
              }
            }
          }
        }
        progress("ready", "Complete HTML validated. Preparing preview.");
        if (quality.total)
          progress("repair", "Adjusted unsupported resources for the secure preview.");
        return json({
          html,
          model: model.id,
          metrics,
          quality,
          referenceMatch,
          attemptsRemaining,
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
            attemptsRemaining: Math.max(0, 10 - quota.count),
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
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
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
