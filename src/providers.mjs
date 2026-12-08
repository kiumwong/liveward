// Free fallback inference providers (RFC-002 #80, founder decision Dec 8, 2026).
//
// Cloudflare Workers AI stays the primary provider. A fallback is used only
// when ALL of these hold (LW90-REVIEW-01):
//   - the request asked for the configured default ("auto") AND explicitly
//     allowed external fallback (allowExternalFallback === true, set only by
//     a UI that names the provider and its data policy);
//   - the Cloudflare ledger is well formed and verifiably exhausted for this
//     request (quotaExhaustion() === "exhausted"); an oversize request or a
//     malformed/legacy ledger never falls back;
//   - its terms, checked on the date below and no older than
//     TERMS_MAX_AGE_DAYS, allow commercial use, do not train on
//     inputs/outputs and do not block EU/UK users;
//   - the founder activated it: FALLBACK_PROVIDERS lists "<key>@<date>"
//     with an activation date on or after the terms check, AND its API key
//     secret is configured;
//   - its shared ledger has room for a worst-case request, both per UTC day
//     and per minute (two adjacent one-minute buckets together, so any
//     rolling 60-second window stays within the provider's RPM/TPM).
// The provider account must be dedicated to Liveward: usage from elsewhere is
// invisible to this ledger.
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
    requestsPerMinute: 5,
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

export const TERMS_MAX_AGE_DAYS = 90;
const DAY_MS = 86400000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateMs = (d) => (DATE.test(d) ? Date.parse(d + "T00:00:00Z") : NaN);

export function enabledFallbacks(env, now = Date.now()) {
  const listed = String(env?.FALLBACK_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const entry of listed) {
    const [key, activated, extra] = entry.split("@");
    if (extra !== undefined || !Object.hasOwn(FALLBACK_PROVIDERS, key)) continue;
    const p = FALLBACK_PROVIDERS[key];
    const checked = dateMs(p.terms.checked);
    const active = dateMs(activated);
    if (!(active >= checked && active <= now)) continue;
    if (!(now - checked <= TERMS_MAX_AGE_DAYS * DAY_MS)) continue;
    if (typeof env[p.secret] !== "string" || env[p.secret].length < 16) continue;
    if (p.terms.trainsOnData !== false || p.terms.commercialUse !== true || p.terms.regionBlock)
      continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// Atomically reserves one request and the worst-case tokens for a provider in
// the existing generation_quota table (no migration), against the daily
// budget and the per-minute limits. Keys start with "!" so they sort before
// calendar dates and stay out of date-range metrics. Reservations are never
// refunded (unknown usage is charged at the worst case).
export async function reserveFallback(db, provider, now, tokens) {
  if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(tokens) || tokens <= 0)
    throw Error("Invalid reservation");
  if (tokens > provider.dailyTokenBudget || tokens > provider.tokensPerMinute) return null;
  const day = new Date(now).toISOString().slice(0, 10);
  const minute = Math.floor(now / 60000);
  const base = "!fallback:" + provider.key + ":";
  const keys = [
    base + "requests:" + day,
    base + "tokens:" + day,
    base + "rpm:" + minute,
    base + "tpm:" + minute,
    base + "rpm:" + (minute - 1),
    base + "tpm:" + (minute - 1),
  ];
  const result = await db
    .prepare(
      "WITH c(k) AS (VALUES (?1),(?2),(?3),(?4),(?5),(?6)), previous AS MATERIALIZED (SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS requests, COALESCE((SELECT count FROM generation_quota WHERE day=?2),0) AS tokens, COALESCE((SELECT count FROM generation_quota WHERE day=?3),0)+COALESCE((SELECT count FROM generation_quota WHERE day=?5),0) AS rpm, COALESCE((SELECT count FROM generation_quota WHERE day=?4),0)+COALESCE((SELECT count FROM generation_quota WHERE day=?6),0) AS tpm, (SELECT COUNT(*) FROM generation_quota, c WHERE day=k AND (typeof(count)<>'integer' OR count<0)) AS bad), deltas(day,delta) AS (VALUES (?1,1),(?2,?7),(?3,1),(?4,?7)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE bad=0 AND requests BETWEEN 0 AND ?8 AND tokens BETWEEN 0 AND ?9-?7 AND rpm BETWEEN 0 AND ?10 AND tpm BETWEEN 0 AND ?11-?7 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(
      ...keys,
      tokens,
      provider.dailyRequestBudget - 1,
      provider.dailyTokenBudget,
      provider.requestsPerMinute - 1,
      provider.tokensPerMinute,
    )
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) return null;
  const row = (k) => result.results.find((r) => r.day === k)?.count;
  const [req, tok, rpm, tpm] = keys.slice(0, 4).map(row);
  const within = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
  if (
    result.results.length !== 4 ||
    !within(req, 1, provider.dailyRequestBudget) ||
    !within(tok, tokens, provider.dailyTokenBudget) ||
    !within(rpm, 1, provider.requestsPerMinute) ||
    !within(tpm, tokens, provider.tokensPerMinute)
  )
    throw Error("Invalid fallback reservation");
  return { provider: provider.key, requests: req, tokens: tok };
}

// Picks the first enabled fallback whose per-minute limit fits one
// worst-case request and whose daily ledger accepts the reservation.
export async function reserveFirstFallback(db, env, now, messages) {
  for (const provider of enabledFallbacks(env, now)) {
    const bound = tokenBound(provider, messages);
    if (bound.total > provider.tokensPerMinute) continue;
    if (bound.input + provider.model.max > provider.model.contextWindow) continue;
    const reservation = await reserveFallback(db, provider, now, bound.total);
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
        res.body?.cancel().catch(() => {});
        const err = Error("provider status " + res.status);
        err.status = res.status;
        throw err;
      }
      return validProviderResponse(await readBounded(res, MAX_RESPONSE_BYTES), provider);
    },
  };
}

export const MAX_RESPONSE_BYTES = 1048576;
const contractError = () =>
  new GenerationError("provider_contract", "The fallback provider returned invalid data.");

async function readBounded(res, limit) {
  const declared = Number(res.headers.get("Content-Length"));
  if (declared > limit) {
    res.body?.cancel().catch(() => {});
    throw contractError();
  }
  if (!res.body) throw contractError();
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw contractError();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw contractError();
  }
}

// Passes on only the fields generateText() reads, after checking their types
// and that reported usage stays within what was reserved.
export function validProviderResponse(data, provider) {
  const choice = Array.isArray(data?.choices) && data.choices.length === 1 ? data.choices[0] : null;
  const message = choice?.message;
  const usage = data?.usage;
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  if (
    !choice ||
    typeof choice.finish_reason !== "string" ||
    choice.finish_reason.length > 32 ||
    (message?.content != null && typeof message.content !== "string") ||
    (message?.reasoning != null && typeof message.reasoning !== "string") ||
    (message?.refusal != null && typeof message.refusal !== "string") ||
    !usage ||
    !count(usage.prompt_tokens) ||
    !count(usage.completion_tokens) ||
    !count(usage.total_tokens) ||
    usage.completion_tokens > provider.model.max ||
    usage.total_tokens < usage.prompt_tokens + usage.completion_tokens ||
    usage.total_tokens > provider.tokensPerMinute
  )
    throw contractError();
  return {
    choices: [
      {
        finish_reason: choice.finish_reason,
        message: {
          content: message?.content ?? null,
          reasoning: message?.reasoning ?? null,
          refusal: message?.refusal ?? null,
        },
      },
    ],
    usage: {
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
    },
  };
}
