import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MODELS,
  DEFAULT_MODEL,
  chooseModel,
  dispatchBound,
  maxNeurons,
} from "../src/generation.mjs";

test("only the four approved aliases are exposed", () => {
  assert.deepEqual(Object.keys(MODELS).sort(), ["gemma", "glm", "gpt", "qwen"]);
  assert.equal(MODELS.gemma.id, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(chooseModel("qwen38"), null);
  assert.equal(chooseModel("gpt20"), null);
  assert.equal(chooseModel("llama33"), null);
  assert.equal(chooseModel("llama32"), null);
  assert.equal(chooseModel("llama4"), null);
  assert.equal(chooseModel("mistral"), null);
  assert.equal(chooseModel("granite"), null);
  assert.equal(chooseModel("sealion"), null);
  assert.equal(chooseModel("__proto__"), null);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const select = html.match(/<select id="model">([\s\S]*?)<\/select>/)[1];
  const values = [...select.matchAll(/<option value="([^"]+)">/g)];
  const keys = values.map((v) => v[1]).sort();
  assert.deepEqual(keys, ["auto", "gemma", "glm", "gpt", "qwen"]);
});

test("auto follows actual configuration and fails closed for unknown IDs", () => {
  assert.equal(DEFAULT_MODEL, MODELS.qwen);
  assert.equal(chooseModel("auto", MODELS.gemma.id), MODELS.gemma);
  assert.equal(chooseModel("auto", MODELS.qwen.id), MODELS.qwen);
  assert.equal(chooseModel("auto", "unsupported"), null);
  assert.equal(chooseModel("gemma", "unsupported"), MODELS.gemma);
});

test("cost bounds reject missing, invalid and negative estimates", () => {
  assert.equal(maxNeurons(MODELS.gemma, 10000), 315);
  assert.equal(maxNeurons(MODELS.glm, 10000), 652);
  for (const model of [MODELS.gemma, MODELS.glm]) {
    assert.throws(() => maxNeurons(model, undefined), RangeError);
    assert.throws(() => maxNeurons(model, null), RangeError);
    assert.throws(() => maxNeurons(model, NaN), RangeError);
    assert.throws(() => maxNeurons(model, -1), RangeError);
    assert.throws(() => maxNeurons(model, 0), RangeError);
    assert.throws(() => maxNeurons(model, Infinity), RangeError);
    assert.throws(() => maxNeurons(model, 0.5), RangeError);
  }
});

test("GLM completion budget is the documented max_completion_tokens; other models unchanged", () => {
  // GLM-only revision: the live provider schema marks max_tokens as
  // deprecated in favor of max_completion_tokens (no stated maximum), so
  // GLM's 16,384 budget is sent under that name. Gemma, GPT-OSS and Qwen
  // keep max_tokens at their main caps. No model declares a reasoning
  // toggle: the founder reversed the reasoning-off fix (draft head
  // fd323b12), and reasoning is preserved for all models.
  assert.equal(MODELS.glm.max, 16384);
  assert.equal(MODELS.glm.completionParam, "max_completion_tokens");
  assert.equal(MODELS.glm.maxReasoningTokens, 16384);
  assert.equal(MODELS.gemma.max, 8192);
  assert.equal(MODELS.gpt.max, 8192);
  assert.equal(MODELS.qwen.max, 6144);
  for (const model of Object.values(MODELS)) {
    assert.equal("chatTemplateKwargs" in model, false);
  }
  assert.equal("completionParam" in MODELS.gemma, false);
  assert.equal("completionParam" in MODELS.gpt, false);
  assert.equal("completionParam" in MODELS.qwen, false);
  // The new bound is registry-derived: 10,000 input tokens at 5,500 plus
  // 16,384 completion tokens at 36,400 neurons per M, rounded up — and ten
  // attempts still fit the 10,000/day free allowance.
  assert.equal(maxNeurons(MODELS.glm, 10000), 652);
  assert.equal(
    maxNeurons(MODELS.glm, 10000),
    Math.ceil(
      (10000 * MODELS.glm.neuronsPerMTokens.input + 16384 * MODELS.glm.neuronsPerMTokens.output) /
        1e6,
    ),
  );
  assert.equal(maxNeurons(MODELS.glm, 10000) * 10 < 10000, true);
  assert.equal(maxNeurons(MODELS.gemma, 10000) * 10 < 10000, true);
});

test("GLM dispatch bound reserves the 16,384 completion budget within its context window", () => {
  // dispatchBound returns the neuron reservation for the messages and
  // throws context_limit when input + completion budget exceeds the
  // context window. The 10,000-token-equivalent input (8,946 content bytes
  // + 30 bytes of JSON framing + 1,024 template allowance, byte-counted
  // exactly) reserves the 652-neuron bound; a 120,000-byte input fails
  // closed because input + 16,384 exceeds GLM's 131,072-token context
  // window.
  const messages = [{ role: "user", content: "x".repeat(8946) }];
  const bytes = new TextEncoder().encode(JSON.stringify(messages)).byteLength + 1024;
  assert.equal(bytes, 10000);
  assert.equal(dispatchBound(MODELS.glm, messages), 652);
  assert.equal(dispatchBound(MODELS.glm, messages), maxNeurons(MODELS.glm, 10000));
  assert.throws(
    () => dispatchBound(MODELS.glm, [{ role: "user", content: "x".repeat(120000) }]),
    (e) => e.code === "context_limit",
  );
});
