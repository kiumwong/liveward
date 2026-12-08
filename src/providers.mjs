// Free fallback inference providers (RFC-002 #80, founder decision Dec 8, 2026).
//
// Cloudflare Workers AI stays the primary provider. A fallback is used only
// when the request asked for the configured default ("auto") and the
// Cloudflare daily attempt or neuron ceiling is already reached. A fallback
// is eligible only when all of these hold:
//   - its terms, checked on the date below, allow commercial use, do not
//     train on inputs/outputs and do not block EU/UK users;
//   - FALLBACK_PROVIDERS lists it AND its API key secret is configured;
//   - its own conservative daily ledger has room for a worst-case request;
//   - one worst-case request fits its per-minute token limit.
// One account per provider. No key rotation, no paid tier, no automatic
// retry after dispatch. Every provider output goes through the same
// extraction, repair and validation as Cloudflare output.
import { GenerationError } from "./generation.mjs";

export const FALLBACK_PROVIDERS = Object.freeze({
  cerebras: Object.freeze({
    key: "cerebras",
    label: "Cerebras",
    endpoint: "https://api.cerebras.ai/v1/chat/completions",
    secret: "CEREBRAS_API_KEY",
    model: Object.freeze({
      id: "gpt-oss-120b",
      label: "GPT-OSS 120B (Cerebras)",
      max: 8192,
      contextWindow: 131072,
      style: "concise",
    }),
    // Free tier (inference-docs.cerebras.ai/support/rate-limits, checked
    // Dec 8, 2026): 5 RPM, 30K uncached TPM, 1M tokens/hour, 1M tokens/day,
    // token-bucket refill. The provider window is rolling, so the UTC-day
    // ledger keeps half of the daily tokens: two adjacent UTC days can then
    // never exceed one rolling 24-hour allowance.
    tokensPerMinute: 30000,
    dailyTokenBudget: 500000,
    dailyRequestBudget: 60,
    terms: Object.freeze({
      checked: "2026-12-08",
      trainsOnData: false,
      commercialUse: true,
      regionBlock: null,
      sources: [
        "https://www.cerebras.ai/terms-of-service",
        "https://inference-docs.cerebras.ai/support/rate-limits",
      ],
    }),
  }),
});

// Conservative token bound: UTF-8 bytes of the serialized messages (never
// fewer than tokens) plus a chat-template allowance, plus the full completion
// cap, which also covers reasoning tokens.
export function tokenBound(provider, messages) {
  const input = new TextEncoder().encode(JSON.stringify(messages)).byteLength + 1024;
  return { input, total: input + provider.model.max };
}

export function enabledFallbacks(env) {
  const listed = String(env?.FALLBACK_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return listed
    .filter((key) => Object.hasOwn(FALLBACK_PROVIDERS, key))
    .map((key) => FALLBACK_PROVIDERS[key])
    .filter((p) => typeof env[p.secret] === "string" && env[p.secret].length >= 16)
    .filter((p) => !p.terms.trainsOnData && p.terms.commercialUse && !p.terms.regionBlock);
}

// Atomically reserves one request and the worst-case tokens for a provider in
// the existing generation_quota table (no migration). Keys start with "!" so
// they sort before calendar dates and stay out of date-range metrics.
export async function reserveFallback(db, provider, day, tokens) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(tokens) || tokens <= 0)
    throw Error("Invalid reservation");
  if (tokens > provider.dailyTokenBudget) return null;
  const requests = "!fallback:" + provider.key + ":requests:" + day;
  const used = "!fallback:" + provider.key + ":tokens:" + day;
  const result = await db
    .prepare(
      "WITH previous AS MATERIALIZED (SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS requests, COALESCE((SELECT count FROM generation_quota WHERE day=?2),0) AS tokens), deltas(day,delta) AS (VALUES (?1,1),(?2,?3)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE requests BETWEEN 0 AND ?4 AND tokens BETWEEN 0 AND ?5-?3 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(requests, used, tokens, provider.dailyRequestBudget - 1, provider.dailyTokenBudget)
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) return null;
  const req = result.results.find((row) => row.day === requests);
  const tok = result.results.find((row) => row.day === used);
  if (
    result.results.length !== 2 ||
    !Number.isSafeInteger(req?.count) ||
    req.count < 1 ||
    req.count > provider.dailyRequestBudget ||
    !Number.isSafeInteger(tok?.count) ||
    tok.count < tokens ||
    tok.count > provider.dailyTokenBudget
  )
    throw Error("Invalid fallback reservation");
  return { provider: provider.key, requests: req.count, tokens: tok.count };
}

// Picks the first enabled fallback whose per-minute limit fits one
// worst-case request and whose daily ledger accepts the reservation.
export async function reserveFirstFallback(db, env, day, messages) {
  for (const provider of enabledFallbacks(env)) {
    const bound = tokenBound(provider, messages);
    if (bound.total > provider.tokensPerMinute) continue;
    if (bound.input + provider.model.max > provider.model.contextWindow) continue;
    const reservation = await reserveFallback(db, provider, day, bound.total);
    if (reservation) return { provider, reservation };
  }
  return null;
}

// OpenAI-compatible chat completions adapter. The shape matches the
// Workers AI binding (`run(modelId, options)`), so generateText() applies
// the same finish-reason, refusal, extraction and repair checks.
export function fallbackRunner(provider, env, fetchImpl = globalThis.fetch) {
  return {
    async run(modelId, options) {
      if (modelId !== provider.model.id) throw Error("Model not allowlisted for provider");
      const body = {
        model: provider.model.id,
        messages: options.messages,
        max_completion_tokens: provider.model.max,
        stream: false,
      };
      let res;
      try {
        res = await fetchImpl(provider.endpoint, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + env[provider.secret],
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(120000),
        });
      } catch (e) {
        const err = Error(e?.name === "TimeoutError" ? "timeout" : "fetch failed");
        err.status = e?.name === "TimeoutError" ? 504 : 502;
        throw err;
      }
      if (!res.ok) {
        // Never surface provider bodies: they can echo prompts or account data.
        const err = Error("provider status " + res.status);
        err.status = res.status;
        throw err;
      }
      let data;
      try {
        data = await res.json();
      } catch {
        throw new GenerationError(
          "provider_contract",
          "The fallback provider returned invalid data.",
        );
      }
      return data;
    },
  };
}
