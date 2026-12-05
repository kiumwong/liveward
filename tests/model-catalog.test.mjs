import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, DEFAULT_MODEL, chooseModel, maxNeurons } from "../src/generation.mjs";

test("only the four approved aliases are exposed", () => {
  assert.deepEqual(Object.keys(MODELS).sort(), ["gemma", "glm", "gpt", "qwen"]);
  assert.equal(MODELS.gemma.id, "@cf/google/gemma-4-26b-a4b-it");
  const deferred = [
    "qwen38",
    "gpt20",
    "llama33",
    "llama32",
    "llama4",
    "mistral",
    "granite",
    "sealion",
  ];
  for (const key of deferred) {
    assert.equal(chooseModel(key), null);
  }
  assert.equal(chooseModel("__proto__"), null);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const select = html.match(/<select id="model">([\s\S]*?)<\/select>/)[1];
  assert.deepEqual(
    [...select.matchAll(/<option value="([^"]+)">/g)].map((v) => v[1]).sort(),
    ["auto", "gemma", "glm", "gpt", "qwen"],
  );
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
  for (const estimate of [undefined, null, NaN, -1, 0, Infinity, 0.5]) {
    assert.throws(() => maxNeurons(MODELS.gemma, estimate), RangeError);
  }
});
