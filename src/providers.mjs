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
//     TERMS_MAX_AGE_DAYS, allow commercial use and do not block EU/UK users
//     outright; a provider that trains on inputs is allowed only with an
//     explicit founder exception (trainingDisclosed, founder decision Dec 10,
//     2026, #112) that the Studio consent text discloses, and a provider whose
//     free tier is paid-only in some regions is skipped for requests from
//     those regions or of unknown origin;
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
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT, GenerationError } from "./generation.mjs";

export const FALLBACK_PROVIDERS = Object.freeze({
  // Founder decision Dec 10, 2026 (#112): Google AI Studio free tier is the
  // first fallback; the founder accepts that Google may use and have humans
  // review what is sent, which the Studio consent text discloses.
  // OpenAI-compatible endpoint (ai.google.dev/gemini-api/docs/openai, checked
  // Dec 10, 2026). LW115-REVIEW-01: the model is pinned to an exact current
  // ID. gemini-2.5-flash has been routed by Google to Gemini 3.5 Flash-Lite
  // since Dec 1, 2026 (ai.google.dev/gemini-api/docs/deprecations), so we
  // name that model directly. Reasoning can't be turned off on Gemini 3, so
  // no reasoning_effort is sent: the model's default ("minimal" for 3.5
  // Flash-Lite, docs/thinking) applies, and thinking tokens are reserved and
  // checked separately (thinkingAllowance, validProviderResponse).
  // Free-tier limits are shown per project and model in AI Studio and are not
  // published, so the founder attests them for this exact model ID; the
  // budgets below are conservative.
  gemini: Object.freeze({
    key: "gemini",
    label: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    secret: "GEMINI_API_KEY",
    tokenParam: "max_tokens",
    requestExtras: Object.freeze({}),
    model: Object.freeze({
      id: "gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite (Google)",
      max: 8192,
      contextWindow: 1048576,
      style: "concise",
    }),
    // Thinking tokens on top of max_tokens. Whether Google's max_tokens caps
    // thinking isn't documented for the compatibility endpoint, so the ledger
    // reserves both and a response above max + allowance holds the provider.
    thinkingAllowance: 8192,
    // Refinement would send the customer's existing HTML to a free tier that
    // may train on it and be read by human reviewers; prompt-only for now.
    refine: false,
    tokensPerMinute: 60000,
    requestsPerMinute: 5,
    dailyTokenBudget: 1500000,
    // RPD resets at midnight Pacific, not UTC, so the UTC-day budget is at
    // most half the attested RPD (two adjacent UTC days fit one Pacific day).
    dailyRequestBudget: 100,
    attest: Object.freeze({ requestsPerMinute: 5, tokensPerMinute: 60000, requestsPerDay: 200 }),
    terms: Object.freeze({
      checked: "2026-12-10",
      trainsOnData: true,
      humanReview: true,
      trainingDisclosed: true,
      commercialUse: true,
      regionBlock: null,
      // "You may use only Paid Services when making API Clients available to
      // users in the European Economic Area, Switzerland, or the UK."
      paidOnlyRegions: Object.freeze([
        "AT",
        "BE",
        "BG",
        "HR",
        "CY",
        "CZ",
        "DK",
        "EE",
        "FI",
        "FR",
        "DE",
        "GR",
        "HU",
        "IE",
        "IT",
        "LV",
        "LT",
        "LU",
        "MT",
        "NL",
        "PL",
        "PT",
        "RO",
        "SK",
        "SI",
        "ES",
        "SE",
        "IS",
        "LI",
        "NO",
        "CH",
        "GB",
      ]),
      sources: [
        "https://ai.google.dev/gemini-api/terms",
        "https://ai.google.dev/gemini-api/docs/openai",
        "https://ai.google.dev/gemini-api/docs/rate-limits",
        "https://ai.google.dev/gemini-api/docs/deprecations",
        "https://ai.google.dev/gemini-api/docs/thinking",
      ],
    }),
  }),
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
    // Founder attestation minimums (FALLBACK_ELIGIBILITY), from the console.
    attest: Object.freeze({ requestsPerMinute: 5, tokensPerMinute: 30000, tokensPerDay: 1000000 }),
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
  return { input, total: input + outputCap(provider) };
}
// Completion plus any separately counted thinking tokens.
export const outputCap = (provider) => provider.model.max + (provider.thinkingAllowance ?? 0);

export const TERMS_MAX_AGE_DAYS = 90;
// The provider the Studio consent text describes (public/index.html). The
// Worker offers and dispatches a fallback only when the enabled provider is
// this one, so the consent always names who receives the request.
export const CONSENT_PROVIDER = "gemini";
export function consentedFallback(env, now, country) {
  const [only] = enabledFallbacks(env, now, country);
  return only?.key === CONSENT_PROVIDER ? only : null;
}
const DAY_MS = 86400000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateMs = (d) => (DATE.test(d) ? Date.parse(d + "T00:00:00Z") : NaN);

// Founder-recorded eligibility evidence, required per provider in addition to
// the dated activation (LW90-REVIEW-02). Code cannot verify an account
// without a network call, which is not authorized; this record is the
// founder's attestation from the provider console, and it expires.
export const ELIGIBILITY_MAX_AGE_DAYS = 7;
export function eligibility(env, provider, now = Date.now()) {
  let record;
  try {
    record = JSON.parse(String(env?.FALLBACK_ELIGIBILITY ?? "null"))?.[provider.key];
  } catch {
    return null;
  }
  const verified = dateMs(record?.verifiedOn);
  if (
    !record ||
    !(verified <= now && now - verified <= ELIGIBILITY_MAX_AGE_DAYS * DAY_MS) ||
    verified < dateMs(provider.terms.checked) ||
    record.plan !== "free" ||
    record.billing !== "none" ||
    record.dedicatedAccount !== true ||
    record.trainsOnData !== provider.terms.trainsOnData ||
    // The attestation is for this exact model ID: limits and terms read for
    // another model (or before a model change) don't carry over.
    record.model !== provider.model.id ||
    (provider.terms.humanReview !== undefined &&
      record.humanReview !== provider.terms.humanReview) ||
    record.regionBlock !== null ||
    !Object.entries(provider.attest).every(
      ([field, minimum]) => Number.isSafeInteger(record[field]) && record[field] >= minimum,
    )
  )
    return null;
  return record;
}

// Officially assigned ISO 3166-1 alpha-2 codes. Cloudflare's special values
// (XX unknown, T1 Tor) and anything else that merely looks like two letters
// are not in it, so they fail closed (LW115-REVIEW-01).
export const ISO_COUNTRIES = new Set(
  (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ " +
    "BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM " +
    "DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS " +
    "GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN " +
    "KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ " +
    "MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM " +
    "PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV " +
    "SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI " +
    "VN VU WF WS YE YT ZA ZM ZW"
  ).split(" "),
);
const paidOnlyFor = (p, country) =>
  Array.isArray(p.terms.paidOnlyRegions) &&
  (typeof country !== "string" ||
    !ISO_COUNTRIES.has(country) ||
    p.terms.paidOnlyRegions.includes(country));
// country: the request's two-letter country (request.cf.country). Unknown,
// special or unassigned origin is treated as a paid-only region for
// providers that have any. refine: the request carries existing HTML; only
// providers that permit that payload are returned.
export function enabledFallbacks(env, now = Date.now(), country, { refine = false } = {}) {
  // Kill switch: any value other than an explicit "off" disables every fallback.
  if (env?.FALLBACK_KILL_SWITCH !== "off") return [];
  const listed = String(env?.FALLBACK_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // One provider at a time (LW115 Muse P1-1): the Studio consent text names a
  // single provider, so listing more than one enables none.
  if (listed.length > 1) return [];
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
    if (p.terms.trainsOnData !== false && p.terms.trainingDisclosed !== true) continue;
    if (p.terms.commercialUse !== true || p.terms.regionBlock) continue;
    if (paidOnlyFor(p, country)) continue;
    if (refine && p.refine === false) continue;
    if (!eligibility(env, p, now)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// Atomically reserves one request and the worst-case tokens for a provider in
// the existing generation_quota table (no migration), against the daily
// budget and the per-minute limits. Keys start with "!" so they sort before
// calendar dates and stay out of date-range metrics. Reservations are never
// refunded (unknown usage is charged at the worst case).
// attemptLimit is the shared app-wide daily attempt cap (DAILY_ATTEMPT_LIMIT);
// it is a parameter only so ledger tests can isolate the provider budgets.
export async function reserveFallback(
  db,
  provider,
  now,
  tokens,
  attemptLimit = DAILY_ATTEMPT_LIMIT,
) {
  if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(tokens) || tokens <= 0)
    throw Error("Invalid reservation");
  if (!Number.isSafeInteger(attemptLimit) || attemptLimit < 1) throw Error("Invalid reservation");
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
      "WITH c(k) AS (VALUES (?1),(?2),(?3),(?4),(?5),(?6)), r AS MATERIALIZED (SELECT (SELECT count FROM generation_quota WHERE day=?1) AS dreq, (SELECT count FROM generation_quota WHERE day=?2) AS dtok, (SELECT count FROM generation_quota WHERE day=?3) AS creq, (SELECT count FROM generation_quota WHERE day=?4) AS ctok, (SELECT count FROM generation_quota WHERE day=?5) AS preq, (SELECT count FROM generation_quota WHERE day=?6) AS ptok, (SELECT count FROM generation_quota WHERE day=?13) AS app, (SELECT count FROM generation_quota WHERE day=?15) AS neu), previous AS MATERIALIZED (SELECT COALESCE(dreq,0) AS requests, COALESCE(dtok,0) AS tokens, COALESCE(creq,0)+COALESCE(preq,0) AS rpm, COALESCE(ctok,0)+COALESCE(ptok,0) AS tpm, COALESCE(app,0) AS attempts, (SELECT COUNT(*) FROM generation_quota, c WHERE day=k AND (typeof(count)<>'integer' OR count<0)) + ((dreq IS NULL)<>(dtok IS NULL)) + ((creq IS NULL)<>(ctok IS NULL)) + ((preq IS NULL)<>(ptok IS NULL)) + COALESCE(dtok<dreq,0) + COALESCE(ctok<creq,0) + COALESCE(ptok<preq,0) + (SELECT COUNT(*) FROM generation_quota WHERE day=?12) + (app IS NOT NULL AND typeof(app)<>'integer') + (neu IS NOT NULL AND (typeof(neu)<>'integer' OR neu<0 OR neu>?16)) + (COALESCE(app,0)<>0 AND neu IS NULL) AS bad FROM r), deltas(day,delta) AS (VALUES (?1,1),(?2,?7),(?3,1),(?4,?7),(?13,1),(?15,0)) INSERT INTO generation_quota(day,count) SELECT day,delta FROM deltas,previous WHERE bad=0 AND requests BETWEEN 0 AND ?8 AND tokens BETWEEN 0 AND ?9-?7 AND rpm BETWEEN 0 AND ?10 AND tpm BETWEEN 0 AND ?11-?7 AND attempts BETWEEN 0 AND ?14 ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count RETURNING day,count",
    )
    .bind(
      ...keys,
      tokens,
      provider.dailyRequestBudget - 1,
      provider.dailyTokenBudget,
      provider.requestsPerMinute - 1,
      provider.tokensPerMinute,
      holdKey(provider),
      day,
      attemptLimit - 1,
      "!neurons:" + day,
      DAILY_NEURON_LIMIT,
    )
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) return null;
  const row = (k) => result.results.find((r) => r.day === k)?.count;
  const [req, tok, rpm, tpm] = keys.slice(0, 4).map(row);
  const attempts = row(day);
  const within = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
  if (
    result.results.length !== 6 ||
    !within(attempts, 1, attemptLimit) ||
    !within(row("!neurons:" + day), 0, Number.MAX_SAFE_INTEGER) ||
    !within(req, 1, provider.dailyRequestBudget) ||
    !within(tok, tokens, provider.dailyTokenBudget) ||
    !within(rpm, 1, provider.requestsPerMinute) ||
    !within(tpm, tokens, provider.tokensPerMinute)
  )
    throw Error("Invalid fallback reservation");
  return { provider: provider.key, requests: req, tokens: tok, attempts, day };
}

// A provider response outside its reservation puts the provider on hold:
// no further reservation until the founder reconciles and clears the row.
// The charge already made stays.
export const holdKey = (provider) => "!fallback:" + provider.key + ":hold";
export async function holdProvider(db, provider) {
  const result = await db
    .prepare(
      "INSERT INTO generation_quota(day,count) VALUES (?1,1) ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+1 RETURNING count",
    )
    .bind(holdKey(provider))
    .all();
  const row = result?.results?.[0];
  if (!result?.success || !Number.isSafeInteger(row?.count) || row.count < 1)
    throw Error("Fallback hold was not recorded");
}

// Dispatch intent (LW90-REVIEW-05). One durable, single-use claim per
// reservation, keyed by the reservation's daily request ordinal, written
// only if the provider is not held, in the same statement. So no intent is
// created after a hold, and a replayed or duplicated dispatch of the same
// reservation is refused. The reservation must also be dispatched in the
// same UTC minute it was charged to, so actual sends stay inside the
// per-minute buckets. Unknown outcomes fail closed; the charge always stays.
export const intentKey = (provider, reservation) =>
  "!fallback:" + provider.key + ":intent:" + reservation.day + ":" + reservation.requests;
export async function claimDispatch(db, provider, reservation, reservedAt, now = Date.now()) {
  if (
    !Number.isSafeInteger(reservedAt) ||
    !Number.isSafeInteger(now) ||
    now < reservedAt ||
    Math.floor(now / 60000) !== Math.floor(reservedAt / 60000) ||
    reservation?.day !== new Date(reservedAt).toISOString().slice(0, 10) ||
    !Number.isSafeInteger(reservation?.requests) ||
    reservation.requests < 1
  )
    return false;
  try {
    const result = await db
      .prepare(
        "INSERT INTO generation_quota(day,count) SELECT ?1,1 WHERE NOT EXISTS (SELECT 1 FROM generation_quota WHERE day=?2) ON CONFLICT(day) DO NOTHING RETURNING count",
      )
      .bind(intentKey(provider, reservation), holdKey(provider))
      .all();
    return result?.success === true && result.results?.length === 1;
  } catch {
    return false;
  }
}

// Picks the first enabled fallback whose per-minute limit fits one
// worst-case request and whose daily ledger accepts the reservation.
export async function reserveFirstFallback(db, env, now, messages, country, options = {}) {
  for (const provider of enabledFallbacks(env, now, country, options)) {
    const bound = tokenBound(provider, messages);
    if (bound.total > provider.tokensPerMinute) continue;
    if (bound.total > provider.model.contextWindow) continue;
    const reservation = await reserveFallback(db, provider, now, bound.total);
    if (reservation) return { provider, reservation, bound };
  }
  return null;
}

// OpenAI-compatible chat completions adapter. The shape matches the
// Workers AI binding (`run(modelId, options)`), so generateText() applies
// the same finish-reason, refusal, extraction and repair checks.
export function fallbackRunner(
  provider,
  env,
  bound,
  fetchImpl = globalThis.fetch,
  onOverReservation = async () => {},
) {
  if (!bound || !Number.isSafeInteger(bound.input) || !Number.isSafeInteger(bound.total))
    throw Error("Fallback dispatch requires its reservation bounds");
  return {
    async run(modelId, options) {
      if (modelId !== provider.model.id) throw Error("Model not allowlisted for provider");
      const body = {
        model: provider.model.id,
        messages: options.messages,
        [provider.tokenParam ?? "max_completion_tokens"]: provider.model.max,
        stream: false,
        ...provider.requestExtras,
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
          // Workers' fetch rejects redirect: "error"; "manual" returns a
          // 3xx unfollowed, and any non-2xx is refused below.
          redirect: "manual",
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
      try {
        // A 200 body that is oversized or unparseable has unknown usage, so
        // it is treated like an over-reservation: hold the provider for
        // founder reconciliation. The worst-case charge stays either way.
        let data;
        try {
          data = await readBounded(res, MAX_RESPONSE_BYTES);
        } catch (e) {
          e.overReservation = true;
          throw e;
        }
        return validProviderResponse(data, provider, bound);
      } catch (e) {
        if (e.overReservation) await onOverReservation();
        throw e;
      }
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
// Recognized finish reasons: only "stop" with non-empty content is a
// success; "length" and "content_filter" are passed on so generation reports
// truncation or refusal. Anything else is a contract failure.
const FINISH = new Set(["stop", "length", "content_filter"]);
export function validProviderResponse(data, provider, bound) {
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  const usage = data?.usage;
  const hold = () => {
    const e = contractError();
    e.overReservation = true;
    return e;
  };
  // Usage first: unknown, ambiguous or over-bound usage means the reservation
  // may not cover what was consumed, so the charge stays and the provider is
  // held, whatever the rest of the response looks like (LW90-REVIEW-04).
  // Thinking tokens (LW115-REVIEW-01) may be reported inside completion_tokens
  // or only in total_tokens; either way the output side is total - prompt,
  // which must fit max + thinkingAllowance. A reasoning_tokens detail, when
  // present, must reconcile with one of those two shapes exactly.
  if (
    !bound ||
    !usage ||
    !count(usage.prompt_tokens) ||
    !count(usage.completion_tokens) ||
    !count(usage.total_tokens)
  )
    throw hold();
  const reasoning = usage.completion_tokens_details?.reasoning_tokens;
  const thinking = usage.total_tokens - usage.prompt_tokens - usage.completion_tokens;
  if (
    thinking < 0 ||
    (!provider.thinkingAllowance && thinking !== 0) ||
    (reasoning !== undefined &&
      (!count(reasoning) ||
        !(thinking === reasoning || (thinking === 0 && reasoning <= usage.completion_tokens)))) ||
    usage.prompt_tokens > bound.input ||
    usage.completion_tokens > outputCap(provider) ||
    usage.total_tokens - usage.prompt_tokens > outputCap(provider) ||
    usage.total_tokens > bound.total
  )
    throw hold();
  const choice = Array.isArray(data?.choices) && data.choices.length === 1 ? data.choices[0] : null;
  const message = choice?.message;
  if (
    !choice ||
    !FINISH.has(choice.finish_reason) ||
    (choice.finish_reason === "stop" &&
      (typeof message?.content !== "string" || !message.content.trim())) ||
    (message?.content != null && typeof message.content !== "string") ||
    (message?.reasoning != null && typeof message.reasoning !== "string") ||
    (message?.refusal != null && typeof message.refusal !== "string")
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
