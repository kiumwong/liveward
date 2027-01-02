// Google AI Studio's free Gemini models, for the founder's own testing only
// (founder request, Jan 1, 2027). Google may use what is sent to a free model
// to improve its products and people may read it, and the free tier may not
// serve users in the EEA, Switzerland or the UK. So no customer reaches these:
// the server lists and runs them only for FOUNDER_ALLOWANCE_ACCOUNT_ID, and
// only while GEMINI_API_KEY is set and GEMINI_IN_CREATE is "founder". Opening them to anyone else needs the
// consent box, privacy policy and region check in docs/DECISIONS.md (Dec 10).
import { founderAllowanceAccount } from "./founder-personal-allowance.mjs";
import { readChatStream } from "./live-progress.mjs";

export const MODELS_PATH = "/api/workspace/models";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const TIMEOUT_MS = 170_000;
const MAX_RESPONSE_CHARS = 1_048_576;

// Every model with a free tier that writes text, from Google's pricing page on
// Jan 1, 2027. gemini-2.5-flash-lite is left out: Google refuses it to new keys.
// max covers thinking as well as the page. A call spends none of the shared
// Cloudflare allowance, but the ledger needs at least 1 unit per attempt.
const model = (id, label) =>
  Object.freeze({
    id,
    label,
    max: 32768,
    style: "concise",
    contextWindow: 1_000_000,
    external: true,
  });
export const GEMINI_MODELS = Object.freeze([
  model("gemini-3.6-flash", "Gemini 3.6 Flash"),
  model("gemini-helium", "Gemini Helium"),
  model("gemini-4-hydrogen", "Gemini 4 Hydrogen"),
  model("gemini-3.8-flash", "Gemini 3.8 Flash"),
  model("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"),
  model("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite"),
  model("gemini-3-flash-preview", "Gemini 3 Flash Preview"),
]);

// Why a call failed, for the person's screen. Never the provider's own words.
export function geminiFailure(error, httpStatus) {
  if (httpStatus === 503) return "ai_busy";
  if (httpStatus === 400 || httpStatus === 404) return "ai_model";
  return (
    {
      provider_limit: "ai_quota",
      provider_timeout: "ai_timeout",
      model_unavailable: "ai_model",
      truncated: "ai_length",
      model_refusal: "ai_declined",
      document_limit: "ai_length",
      empty_output: "ai_format",
      incomplete_html: "ai_format",
      structured_output: "ai_format",
    }[error?.code] ?? "ai_error"
  );
}

export const RECOMMENDED_GEMINI = "gemini-3.6-flash";
export const geminiModel = (id) => GEMINI_MODELS.find((m) => m.id === id) ?? null;

// Null unless switched on with both private settings present. One call per attempt, never retried.
export function geminiTesting(env, fetchImpl = globalThis.fetch) {
  const founder = founderAllowanceAccount(env?.FOUNDER_ALLOWANCE_ACCOUNT_ID);
  const key = env?.GEMINI_API_KEY;
  if (env?.GEMINI_IN_CREATE !== "founder") return null;
  if (!founder || typeof key !== "string" || !key) return null;
  return Object.freeze({
    allows: (accountId) => accountId === founder,
    // The Workers AI binding's shape, so replies get the same checks and repair.
    provider: Object.freeze({
      // onText asks for the reply as it is written; the result is the same either way.
      async run(id, options, onText = null) {
        if (!geminiModel(id)) throw Error("Model not allowlisted for provider");
        const res = await fetchImpl(ENDPOINT, {
          method: "POST",
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: id,
            messages: options.messages,
            max_tokens: options.max_tokens,
            ...(onText ? { stream: true } : {}),
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) {
          // Never surface the provider's body: it can echo the prompt.
          res.body?.cancel().catch(() => {});
          throw Object.assign(Error("provider status " + res.status), { status: res.status });
        }
        if (
          onText &&
          res.body &&
          /^text\/event-stream/i.test(res.headers.get("Content-Type") ?? "")
        )
          return readChatStream(res.body, onText);
        const text = await res.text();
        if (text.length > MAX_RESPONSE_CHARS) throw Error("provider response too large");
        return JSON.parse(text);
      },
    }),
  });
}

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status, body) => Response.json(body, { status, headers });

// The extra models this signed-in account may choose: none for everyone else.
export function createTestingModelsHttp({ studioOrigin, accountBinding, gemini }) {
  return async function handle(request) {
    const url = new URL(request.url);
    const source = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    if (
      url.origin !== studioOrigin ||
      url.search ||
      request.headers.has("Authorization") ||
      (source !== null && source !== studioOrigin) ||
      (site !== null && site !== "same-origin")
    )
      return reply(403, { status: "forbidden" });
    if (request.method !== "GET") return reply(405, { status: "method_not_allowed" });
    const ref = request.headers.get("X-Liveward-Account-Ref");
    const binding = await accountBinding.authorize(request.headers.get("Cookie"), ref);
    if (binding?.status === "anonymous") return reply(401, { status: "sign_in_required" });
    if (binding?.status !== "authenticated" || binding.accountRef !== ref)
      return reply(409, { status: "session_changed" });
    const models = gemini?.allows(binding.accountId)
      ? GEMINI_MODELS.map(({ id, label }) => ({
          id,
          label,
          ...(id === RECOMMENDED_GEMINI ? { recommended: true } : {}),
        }))
      : [];
    return reply(200, { status: "known", models });
  };
}
