// Signed-in account generation, mounted through the account workspace router.
// No pilot bearer, legacy reserveGeneration, provider fallback or schema here.
import { geminiFailure, geminiModel, TESTING_UNITS } from "./gemini-testing.mjs";
import {
  completeDocument,
  inspectAccountGenerationRequest,
  runAccountGeneration,
} from "./account-generation-admission.mjs";
import {
  chooseModel,
  dispatchBound,
  generationMessages,
  generateText,
  GenerationError,
} from "./generation.mjs";
import {
  validateEvidence,
  validateLibraryFeatures,
  evidenceContext,
  ReferenceError,
} from "./references.mjs";
import { stripInjectedFonts } from "../public/design.js";
import { workspaceSourceFence } from "./workspace-production-policy.mjs";
import { createAccountGenerationDelivery } from "./account-generation-delivery.mjs";
import {
  exactRepair,
  generateSections,
  SECTION_KINDS,
  sectionMessages,
} from "./section-generation.mjs";
import { createProgressReporter, readChatStream } from "./live-progress.mjs";

const MAX_BODY_BYTES = 240000;
const STREAM = "application/x-ndjson";
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const offeredModel = (gemini, id) => gemini?.models.find((model) => model.id === id) ?? null;

async function readBody(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    return JSON.parse(raw);
  } catch {
    try {
      await reader.cancel();
    } catch {
      // Malformed/disconnected input is not admissible.
    }
    return null;
  } finally {
    reader.releaseLock();
  }
}

// Server-owned preparation uses the same model registry, message constructor,
// reference validation and conservative bound as the pilot. photoOptions is the
// same validated option for the prompt and the resolver (src/photo-options.mjs).
// Section-based generation (#69) is accepted only when the server switch is
// on, and only for a new site with no catalog picks: those picks are not in
// the section contract yet, so they are refused rather than silently dropped.
function prepare(
  body,
  configuredModel,
  structuredGeneration = false,
  photoOptions = null,
  forms = false,
  photos = false,
  gemini = null,
) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(
      (key) =>
        ![
          "prompt",
          "html",
          "model",
          "references",
          "libraryFeatures",
          "allowExternalFallback",
          "structured",
        ].includes(key),
    ) ||
    (body.structured !== undefined &&
      (structuredGeneration !== true ||
        body.structured !== true ||
        body.html != null ||
        (Array.isArray(body.libraryFeatures) && body.libraryFeatures.length > 0))) ||
    (body.allowExternalFallback !== undefined && body.allowExternalFallback !== false) ||
    typeof body.prompt !== "string" ||
    !body.prompt.trim() ||
    body.prompt.length > 4000 ||
    (body.html != null && !completeDocument(body.html))
  )
    return { status: "invalid_input" };
  // Founder testing models never see an existing page, only a new idea.
  const external = gemini && body.html == null ? offeredModel(gemini, body.model) : null;
  const model = external ?? chooseModel(body.model, configuredModel);
  if (!model)
    return {
      status: body.model === undefined || body.model === "auto" ? "unavailable" : "invalid_input",
    };
  try {
    const references = validateEvidence(body.references ?? [], { photos });
    if (references.some((reference) => !["website", "photo"].includes(reference.kind)))
      return { status: "invalid_input" };
    const library = validateLibraryFeatures(body.libraryFeatures);
    const html = body.html == null ? null : stripInjectedFonts(body.html);
    if (html !== null && (!completeDocument(html) || html.length > 48000))
      return { status: "invalid_input" };
    const structured = body.structured === true;
    if (structured && library.length) return { status: "invalid_input" };
    const messages = structured
      ? sectionMessages(body.prompt, evidenceContext(references), photoOptions)
      : generationMessages(
          body.prompt,
          html,
          model,
          evidenceContext(references),
          library,
          photoOptions,
          forms,
        );
    return {
      status: "prepared",
      input: {
        ...(structured ? { structured: true } : {}),
        html,
        modelId: model.id,
        messages,
        completionParam: model.completionParam ?? "max_tokens",
        maxTokens: model.max,
        neurons: external ? TESTING_UNITS : dispatchBound(model, messages),
      },
    };
  } catch (error) {
    if (error instanceof ReferenceError || error instanceof GenerationError)
      return { status: "invalid_input" };
    return { status: "unavailable" };
  }
}

const codes = Object.freeze({
  completed: 200,
  disabled: 404,
  forbidden: 403,
  invalid_operation: 400,
  invalid_input: 400,
  sign_in_required: 401,
  session_changed: 401,
  limit: 429,
  active: 409,
  conflict: 409,
  replay: 409,
  failed_counted: 502,
  unknown: 503,
  unavailable: 503,
});

function response(result) {
  const status = codes[result.status] ?? 503;
  return Response.json(result, { status, headers });
}

// Workers AI answers a streamed request with the event stream itself. Usage is
// asked for because Gemma's reply is refused without it (generation.mjs).
async function runWorkersAi(provider, id, options, onText) {
  if (!onText) return provider.run(id, options);
  const result = await provider.run(id, {
    ...options,
    stream: true,
    stream_options: { include_usage: true },
  });
  return typeof result?.getReader === "function" ? readChatStream(result, onText) : result;
}

// Only a provider response actually received before output validation fails
// can be classified as failed_counted. A thrown provider call remains unknown,
// except for a free external model: an unknown result blocks the account's next
// Create to prevent an overlapping charge, and these have none.
function dispatchOnce(
  provider,
  photoOptions = null,
  gemini = null,
  liveModels = null,
  report = null,
  countRequest = null,
) {
  return async (input) => {
    const external = offeredModel(gemini, input.modelId);
    const model = external ?? chooseModel(undefined, input.modelId);
    if (
      !model ||
      model.max !== input.maxTokens ||
      (model.completionParam ?? "max_tokens") !== input.completionParam
    )
      return { status: "unknown" };
    let received = false;
    let invoked = false;
    let httpStatus = null;
    const live =
      report !== null &&
      liveModels?.has(model.id) === true &&
      (!external || gemini.streams?.(model.id) === true);
    const onText = live ? (piece) => report.text(piece, input.structured === true) : null;
    const single = {
      async run(id, options) {
        if (invoked) throw Error("Duplicate provider invocation refused");
        invoked = true;
        // Only a number on the founder's screen, so a failed count never stops the page.
        await countRequest?.(id).catch(() => console.warn("Liveward model count failed"));
        try {
          report?.sent(live);
          const result = external
            ? await gemini.provider.run(id, options, onText)
            : await runWorkersAi(provider, id, options, onText);
          received = true;
          return result;
        } catch (error) {
          httpStatus = error?.status ?? null;
          throw error;
        }
      },
    };
    try {
      if (input.structured === true) {
        // The server assigns the stored revision id at Save; "draft" marks an
        // unsaved candidate. The renderer's own CSP meta is the only change
        // repair may make, so any other drift fails as a counted failure.
        const result = await generateSections(
          single,
          model,
          input.messages,
          "draft",
          photoOptions,
          report?.checking,
        );
        const repaired = exactRepair(result.html);
        if (!repaired)
          return { status: "failed_counted", ...(external ? { reason: "ai_format" } : {}) };
        return { status: "completed", html: repaired.html, revision: result.revision };
      }
      const result = await generateText(
        single,
        model,
        input.messages,
        report?.checking,
        photoOptions,
      );
      return { status: "completed", html: result.html };
    } catch (error) {
      if (!external) return { status: received ? "failed_counted" : "unknown" };
      const reason = geminiFailure(error, httpStatus);
      // The model, the reason and the HTTP status only: never the idea or the reply.
      console.warn("Liveward Gemini", model.id, reason, httpStatus ?? "");
      return { status: "failed_counted", reason };
    }
  };
}

export function createAccountGenerationHttp({
  mode,
  studioOrigin,
  configuredModel,
  ledger,
  accountBinding,
  provider,
  deliveryDb,
  structuredGeneration = false,
  photoOptions = null,
  photos = false, // whether a checked photo may be used as inspiration (#176)
  forms = false, // whether a website can have a working form
  gemini = null, // founder testing models (gemini-testing.mjs)
  liveModels = null, // models read as they write (live-progress.mjs)
  countRequest = null, // today's requests per model (model-usage.mjs)
  waitUntil,
}) {
  const verifyDelivery = createAccountGenerationDelivery({
    db: deliveryDb,
    sourceFence: workspaceSourceFence(mode),
  });
  return async function handle(request) {
    const ingress = await inspectAccountGenerationRequest({ mode, request, studioOrigin });
    if (ingress.status !== "valid") return response({ status: ingress.status });
    if (
      typeof provider?.run !== "function" ||
      typeof deliveryDb?.withSession !== "function" ||
      typeof accountBinding?.authorize !== "function"
    )
      return response({ status: "unavailable" });
    const body = await readBody(request);
    const prepared = prepare(
      body,
      configuredModel,
      structuredGeneration === true,
      photoOptions,
      forms === true,
      photos === true,
      gemini,
    );
    if (prepared.status !== "prepared") return response({ status: prepared.status });
    const execute = (report = null) => {
      const work = runAccountGeneration({
        mode,
        request,
        studioOrigin,
        ledger,
        accountBinding,
        prepared: prepared.input,
        expectedIngress: ingress,
        dispatch: dispatchOnce(provider, photoOptions, gemini, liveModels, report, countRequest),
        admitAccount: geminiModel(prepared.input.modelId) ? gemini.allows : null,
        verifyDelivery,
      });
      // A disconnected browser may cancel this request's work. This buys an
      // almost finished generation a short grace period to settle its own row;
      // a longer one may stay dispatched, which keeps blocking a new Create.
      waitUntil?.(work);
      return work;
    };
    if (request.headers.get("Accept") !== STREAM) return response(await execute());

    // Transport emits the ordinary terminal result envelope, after progress
    // frames only when this page asked for them: an older page that is still
    // open would take any extra line for a broken reply. It never
    // retries, switches provider or refunds if the reader disconnects.
    let cancelled = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        const report =
          request.headers.get("X-Liveward-Progress") === "1"
            ? createProgressReporter((frame) => {
                if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
              }, SECTION_KINDS)
            : null;
        void execute(report).then((result) => {
          if (cancelled) return;
          try {
            controller.enqueue(
              encoder.encode(
                JSON.stringify({
                  type: "result",
                  status: codes[result.status] ?? 503,
                  data: result,
                }) + "\n",
              ),
            );
            controller.close();
          } catch {
            // The admission has already settled; a disconnected reader
            // does not authorize another dispatch.
          }
        });
      },
      cancel() {
        cancelled = true;
      },
    });
    return new Response(stream, {
      headers: {
        ...headers,
        "Content-Type": STREAM + "; charset=utf-8",
        "X-Accel-Buffering": "no",
      },
    });
  };
}
