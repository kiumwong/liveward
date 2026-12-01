import {
  inspectInspirationLink,
  validateEvidence,
  evidenceContext,
  ReferenceError,
} from "./references.mjs";
import { CONTENT_CSP } from "../public/design.js";
import { chooseModel, generationMessages, generateText, GenerationError } from "./generation.mjs";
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
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/health" && req.method === "GET")
      return json({
        status: "ok",
        version: "0.3.0",
        configured: !!(env.AI && env.DB && env.PILOT_TOKEN?.length >= 32),
      });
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
      if (url.pathname === "/api/references") {
        try {
          if (body.authorized !== true || typeof body.url !== "string")
            return json({ error: "Provide a public website link and confirm permission." }, 400);
          if (Object.keys(body).some((key) => !["url", "authorized"].includes(key)))
            return json({ error: "Only website inspiration links are accepted." }, 400);
          return json({ evidence: await inspectInspirationLink(body.url) });
        } catch (e) {
          if (e instanceof ReferenceError) return json({ error: e.message }, e.status);
          throw e;
        }
      }
      if (url.pathname === "/api/generate") {
        let references;
        try {
          references = validateEvidence(body.references ?? []);
          if (references.some((e) => e.kind !== "website"))
            return json({ error: "Only website inspiration references are accepted." }, 400);
        } catch (e) {
          if (e instanceof ReferenceError) return json({ error: e.message }, 400);
          throw e;
        }
        if (
          typeof body.prompt !== "string" ||
          !body.prompt.trim() ||
          body.prompt.length > MAX_PROMPT
        )
          return json({ error: "Enter a prompt of 1–4000 characters" }, 400);
        if (body.html != null && !validHtml(body.html))
          return json(
            { error: "Existing HTML must be a complete document under 160000 characters" },
            400,
          );
        if (body.html == null && references.length === 0)
          return json(
            {
              error: "Add at least one analyzed website inspiration before creating a website.",
              code: "inspiration_required",
            },
            400,
          );
        const model = chooseModel(body.model, env.AI_MODEL);
        if (!model) return json({ error: "Unsupported model" }, 400);
        if (body.html && body.html.length > 48000)
          return json(
            {
              error:
                "Refinement input exceeds 48000 characters; remove embedded images or use manual editing.",
            },
            400,
          );
        // Atomic daily pilot quota. Failed model calls also consume a slot.
        const day = new Date().toISOString().slice(0, 10);
        const quota = await env.DB.prepare(
          "INSERT INTO generation_quota(day,count) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET count=count+1 WHERE count<10 RETURNING count",
        )
          .bind(day)
          .first();
        if (!quota)
          return json(
            {
              error: "Daily pilot generation limit reached. Resets at midnight UTC.",
              code: "pilot_limit",
              attemptsRemaining: 0,
            },
            429,
          );
        const messages = generationMessages(
          body.prompt,
          body.html,
          model,
          evidenceContext(references),
        );
        try {
          const result = await generateText(env.AI, model, messages);
          if (!validHtml(result.html))
            throw new GenerationError(
              "incomplete_html",
              "The model did not return a complete website.",
              502,
              result.metrics,
            );
          return json({
            html: result.html,
            model: model.id,
            metrics: result.metrics,
            attemptsRemaining: Math.max(0, 10 - quota.count),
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
        if (!validHtml(body.html))
          return json({ error: "Supply a complete HTML document under 160000 characters" }, 400);
        const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "Untitled";
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO sites(id,title,html) VALUES(?,?,?)")
          .bind(id, title || "Untitled", body.html)
          .run();
        return json({ id, url: url.origin + "/s/" + id }, 201);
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
  },
};
