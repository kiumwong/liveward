// Child process for one benchmark variant. It loads a ref's own generation
// code from a git worktree, so that code never runs in the parent process
// that holds the API token. The parent starts it with credentials removed
// from the environment and performs every network call on its behalf: the
// provider below only asks the parent over IPC.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { selectPrompts } from "./prompts.mjs";

const dir = process.argv[2];
const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const send = (m) => process.send(m);

let gen, model, prompts;
let nextReq = 0;
const pending = new Map();

const provider = {
  run(modelId, options) {
    const reqId = ++nextReq;
    send({ type: "run", reqId, modelId, options });
    return new Promise((resolve, reject) => pending.set(reqId, { resolve, reject }));
  },
};

async function handle(msg) {
  if (msg.type === "plan") {
    gen = await import(pathToFileURL(join(dir, "src/generation.mjs")).href);
    const { CONTENT_CSP } = await import(pathToFileURL(join(dir, "public/content-csp.js")).href);
    model = gen.MODELS[msg.modelKey];
    if (!model) throw new Error(`Model ${msg.modelKey} is not in this ref's MODELS`);
    prompts = selectPrompts(msg.promptSpec, dir, msg.ids);
    // Prompt version: the system prompt with no industry-specific additions,
    // so it changes only when the shared brief does. Each job also gets the
    // hash of its exact system and user prompt.
    const promptVersion = hash(gen.generationMessages("", "", model)[0].content);
    send({
      type: "plan",
      promptVersion,
      csp: CONTENT_CSP,
      model: { id: model.id, neuronsPerMTokens: model.neuronsPerMTokens },
      jobs: prompts.map((p) => {
        const messages = gen.generationMessages(p.prompt, "", model);
        return {
          promptId: p.id,
          messages, // the runner hashes these and derives its own bound
          bound: gen.dispatchBound(model, messages),
          systemHash: hash(messages[0].content),
          promptHash: hash(messages[1].content),
        };
      }),
    });
  } else if (msg.type === "generate") {
    const p = prompts.find((x) => x.id === msg.promptId);
    try {
      const r = await gen.generateText(
        provider,
        model,
        gen.generationMessages(p.prompt, "", model),
      );
      send({ type: "generated", ok: true, html: r.html, metrics: r.metrics, quality: r.quality });
    } catch (e) {
      send({ type: "generated", ok: false, code: e?.code ?? "runner_error", metrics: e?.metrics });
    }
  } else if (msg.type === "runResult") {
    const p = pending.get(msg.reqId);
    pending.delete(msg.reqId);
    if (!p) return;
    if (msg.ok) p.resolve(msg.result);
    else {
      const e = new Error(msg.message ?? "provider error");
      e.status = msg.status;
      p.reject(e);
    }
  } else if (msg.type === "exit") process.exit(0);
}

process.on("message", (msg) =>
  handle(msg).catch((e) => {
    send({ type: "fatal", message: String(e?.message ?? e) });
  }),
);
