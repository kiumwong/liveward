import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, DEFAULT_MODEL, chooseModel, maxNeurons } from "../src/generation.mjs";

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
  assert.equal(maxNeurons(MODELS.glm, 10000), 354);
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

test("reasoning-off toggle is declared only where the provider supports it", () => {
  // GLM and Gemma expose the documented chat_template_kwargs.enable_thinking
  // field (reasoning default-on, not mandatory). GPT-OSS reasoning is
  // mandatory and Qwen does not reason, so neither declares the field.
  assert.deepEqual(MODELS.glm.chatTemplateKwargs, { enable_thinking: false });
  assert.deepEqual(MODELS.gemma.chatTemplateKwargs, { enable_thinking: false });
  assert.equal("chatTemplateKwargs" in MODELS.gpt, false);
  assert.equal("chatTemplateKwargs" in MODELS.qwen, false);
  // The toggle changes no cost bound: caps are unchanged, so the worst-case
  // neuron bounds stay within the 10,000/day free allowance at 10 attempts.
  assert.equal(MODELS.glm.max, 8192);
  assert.equal(MODELS.gemma.max, 8192);
  assert.equal(maxNeurons(MODELS.glm, 10000) * 10 < 10000, true);
  assert.equal(maxNeurons(MODELS.gemma, 10000) * 10 < 10000, true);
});
