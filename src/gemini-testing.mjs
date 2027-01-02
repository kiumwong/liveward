// Google AI Studio's free models (Gemini, Gemma and the Antigravity agent), for the founder's own testing only
// (founder request, Jan 1, 2027). Google may use what is sent to a free model
// to improve its products and people may read it, and the free tier may not
// serve users in the EEA, Switzerland or the UK. So no customer reaches these:
// the server lists and runs them only for FOUNDER_ALLOWANCE_ACCOUNT_ID, and
// only while GEMINI_API_KEY is set and GEMINI_IN_CREATE is "founder". Opening them to anyone else needs the
// consent box, privacy policy and region check in docs/DECISIONS.md (Dec 10).
import { founderAllowanceAccount } from "./founder-personal-allowance.mjs";
import { readChatStream } from "./live-progress.mjs";

export const MODELS_PATH = "/api/workspace/models";
const API = "https://generativelanguage.googleapis.com/v1beta/";
const TIMEOUT_MS = 170_000;
const AGENT_MAX_TOKENS = 90_000; // under its free 100,000 tokens a minute
const AGENT_CHECK_MS = 10_000;
const AGENT_LIMIT_MS = 300_000; // at most 30 checks, few enough requests for one Worker call
const MAX_RESPONSE_CHARS = 1_048_576;

// Every model with a free tier that writes text, from Google's pricing page on
// Jan 1, 2027. gemini-2.5-flash-lite is left out: Google refuses it to new keys.
// max covers thinking as well as the page. A call spends none of the shared
// Cloudflare allowance, but the ledger needs at least 1 unit per attempt.
// perDay is the free requests a day on the founder's AI Studio limits page that
// day. It is only shown; Google enforces the real limit.
export const TESTING_UNITS = 1; // no Cloudflare model's bound is this small
// The founder's own testing has this daily cap instead of the shared 25 attempts.
export const DAILY_TESTING_LIMIT = 200;
const model = (id, label, perDay) =>
  Object.freeze({
    id,
    label,
    perDay,
    max: 32768,
    style: "concise",
    contextWindow: 1_000_000,
    external: true,
  });
export const GEMINI_MODELS = Object.freeze([
  model("gemini-3.6-flash", "Gemini 3.6 Flash", 20),
  model("gemini-helium", "Gemini Helium", 20),
  model("gemini-4-hydrogen", "Gemini 4 Hydrogen", 20),
  model("gemini-3.8-flash", "Gemini 3.8 Flash", 20),
  model("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", 500),
  model("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", 500),
  model("gemini-3-flash-preview", "Gemini 3 Flash Preview", 20),
  model("gemma-4-31b-it", "Gemma 4 31B", 14400),
  model("gemma-4-26b-a4b-it", "Gemma 4 26B (AI Studio)", 14400),
  model("antigravity-preview-09-2026", "Antigravity agent", 100),
]);

const ADDED = new Set(["gemma-4-31b-it", "gemma-4-26b-a4b-it", "antigravity-preview-09-2026"]);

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

// How each kind of model is asked, and its reply in the one shape the shared
// checks read (providerReply in generation.mjs).
const reply = (finish_reason, content) => ({ choices: [{ finish_reason, message: { content } }] });
const text = (parts) =>
  (Array.isArray(parts) ? parts : [])
    .filter((p) => typeof p?.text === "string" && p.thought !== true)
    .map((p) => p.text)
    .join("");

const chat = {
  request: (id, { messages, max_tokens }) => ({
    url: API + "openai/chat/completions",
    body: { model: id, messages, max_tokens },
  }),
  read: (data) => data,
};

const BLOCKED = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"]);

// Gemma's own guide covers only this call. Thinking is off: it can't be told
// apart from the page on the chat endpoint, and it would use up the time limit.
const gemma = {
  request: (id, { messages: [system, user], max_tokens }) => ({
    url: API + "models/" + id + ":generateContent",
    body: {
      systemInstruction: { parts: [{ text: system.content }] },
      contents: [{ role: "user", parts: [{ text: user.content }] }],
      generationConfig: {
        maxOutputTokens: max_tokens,
        thinkingConfig: { thinkingLevel: "minimal" },
      },
    },
  }),
  read(data) {
    const candidate = data?.candidates?.[0];
    const finish = candidate?.finishReason;
    if (data?.promptFeedback?.blockReason) return reply("content_filter", "");
    if (finish === "MAX_TOKENS") return reply("length", "");
    if (BLOCKED.has(finish)) return reply("content_filter", "");
    if (finish !== "STOP") throw Error("unsupported finish reason");
    return reply("stop", text(candidate.content?.parts));
  },
};

// The agent can't run without tools, so it gets only code, in a sandbox with no
// network: it can't open a link from the idea or send the idea anywhere else. It
// runs in the background because only that kind can be stopped, and Google must
// store a background run, so both the run and the sandbox are deleted afterwards.
const agent = {
  request: (id, { messages: [system, user] }) => ({
    url: API + "interactions",
    body: {
      agent: id,
      input:
        system.content +
        "\n\nReply in one final message holding only the requested output. Do not save files, run code or describe your work.\n\n" +
        user.content,
      tools: [{ type: "code_execution" }],
      environment: { type: "remote", network: "disabled" },
      agent_config: { type: "antigravity", max_total_tokens: AGENT_MAX_TOKENS },
      background: true,
      store: true,
    },
  }),
  async finish(started, send, wait, now) {
    const safe = (value) => typeof value === "string" && /^[\w-]{1,300}$/.test(value);
    if (!safe(started?.id)) throw Error("agent did not start");
    const run = API + "interactions/" + started.id;
    const tidy = (method, url) => send(method, url).catch(() => null);
    let data = started;
    const ended = () => !["in_progress", "requires_action"].includes(data.status);
    const check = async (ms) => {
      await wait(ms);
      data = (await tidy("GET", run)) ?? data; // one missed check isn't a failure
    };
    const deadline = now() + AGENT_LIMIT_MS; // real time, slow checks included
    while (!ended() && now() < deadline) await check(AGENT_CHECK_MS);
    const late = !ended();
    if (late) {
      await tidy("POST", run + "/cancel");
      for (let i = 0; i < 3 && !ended(); i++) await check(2_000);
    }
    // Deleting a run that may still be going would hide it, so that one is left for
    // Google to end: the token cap bounds it and nothing it writes is ever read.
    if (ended()) {
      const sandbox = data.environment_id ?? started.environment_id;
      await Promise.all([
        tidy("DELETE", run),
        safe(sandbox) ? tidy("DELETE", API + "environments/" + sandbox) : null,
      ]);
    } else console.warn("Liveward Antigravity stop not confirmed");
    if (late) throw Error("agent timed out"); // these words decide the reason shown
    return data;
  },
  read(data) {
    if (data.status === "incomplete") return reply("length", "");
    if (data.status !== "completed") throw Error("agent did not complete");
    const said = (data.steps ?? []).filter((step) => step?.type === "model_output");
    return reply("stop", text(said.at(-1)?.content));
  },
};

const callFor = (id) =>
  id.startsWith("gemma-") ? gemma : id.startsWith("antigravity-") ? agent : chat;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Null unless switched on with both private settings present. One call per attempt, never retried.
export function geminiTesting(env, fetchImpl = globalThis.fetch, wait = pause, now = Date.now) {
  const founder = founderAllowanceAccount(env?.FOUNDER_ALLOWANCE_ACCOUNT_ID);
  const key = env?.GEMINI_API_KEY;
  if (env?.GEMINI_IN_CREATE !== "founder") return null;
  if (!founder || typeof key !== "string" || !key) return null;
  // A model added after the first seven stays off until GEMINI_ADDED_MODELS names it.
  const added = String(env.GEMINI_ADDED_MODELS ?? "").split(",");
  const offered = GEMINI_MODELS.filter(({ id }) => !ADDED.has(id) || added.includes(id));
  return Object.freeze({
    models: Object.freeze(offered),
    allows: (accountId) => accountId === founder,
    // Only the chat endpoint is read as it writes; Gemma and the agent reply at once.
    streams: (id) => callFor(id) === chat,
    // The Workers AI binding's shape, so replies get the same checks and repair.
    provider: Object.freeze({
      // onText asks for the reply as it is written; the result is the same either way.
      async run(id, options, onText = null) {
        if (!offered.some((m) => m.id === id)) throw Error("Model not allowlisted for provider");
        const call = callFor(id);
        const { url, body } = call.request(id, options);
        if (onText && call === chat) body.stream = true;
        const send = async (method, target, payload) => {
          const res = await fetchImpl(target, {
            method,
            headers: {
              ...(call === chat ? { Authorization: "Bearer " + key } : { "x-goog-api-key": key }),
              ...(call === agent ? { "Api-Revision": "2026-05-20" } : {}),
              "Content-Type": "application/json",
            },
            ...(payload ? { body: JSON.stringify(payload) } : {}),
            redirect: "manual",
            signal: AbortSignal.timeout(call !== agent ? TIMEOUT_MS : payload ? 30_000 : 10_000),
          });
          if (!res.ok) {
            // Never surface the provider's body: it can echo the prompt.
            res.body?.cancel().catch(() => {});
            throw Object.assign(Error("provider status " + res.status), { status: res.status });
          }
          if (
            body.stream &&
            res.body &&
            /^text\/event-stream/i.test(res.headers.get("Content-Type") ?? "")
          )
            return readChatStream(res.body, onText);
          const raw = await res.text();
          if (raw.length > MAX_RESPONSE_CHARS) throw Error("provider response too large");
          return raw ? JSON.parse(raw) : null;
        };
        const data = await send("POST", url, body);
        return call.read(call.finish ? await call.finish(data, send, wait, now) : data);
      },
    }),
  });
}

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const respond = (status, body) => Response.json(body, { status, headers });

// The extra models this signed-in account may choose, with today's requests for
// every model (model-usage.mjs): nothing for everyone else.
export function createTestingModelsHttp({
  studioOrigin,
  accountBinding,
  gemini,
  readRequests = async () => null,
  readLeft = async () => null, // attempts left under the founder's own daily cap
  builtIn = [], // Create's own choices, which only gain a count
}) {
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
      return respond(403, { status: "forbidden" });
    if (request.method !== "GET") return respond(405, { status: "method_not_allowed" });
    const ref = request.headers.get("X-Liveward-Account-Ref");
    const binding = await accountBinding.authorize(request.headers.get("Cookie"), ref);
    if (binding?.status === "anonymous") return respond(401, { status: "sign_in_required" });
    if (binding?.status !== "authenticated" || binding.accountRef !== ref)
      return respond(409, { status: "session_changed" });
    if (!gemini?.allows(binding.accountId)) return respond(200, { status: "known", models: [] });
    const [requests, left] = await Promise.all([readRequests(), readLeft(binding.accountId)]);
    const used = (id) => ({ used: requests?.get(id) ?? null });
    const models = [
      ...gemini.models.map(({ id, label, perDay }) => ({
        id,
        label,
        perDay,
        ...used(id),
        left,
        ...(id === RECOMMENDED_GEMINI ? { recommended: true } : {}),
      })),
      ...builtIn.map(({ id, label }) => ({ id, label, builtIn: true, ...used(id) })),
    ];
    return respond(200, { status: "known", models });
  };
}
