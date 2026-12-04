import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MODELS,
  DEFAULT_MODEL,
  chooseModel,
  generationMessages,
  maxNeurons,
} from "../src/generation.mjs";

const EXPECTED_IDS = {
  gemma: "@cf/google/gemma-4-26b-a4b-it",
  qwen: "@cf/qwen/qwen2.5-coder-32b-instruct",
  qwen38: "@cf/qwen/qwen3.8-27b",
  gpt: "@cf/openai/gpt-oss-120b",
  gpt20: "@cf/openai/gpt-oss-20b",
  glm: "@cf/zai-org/glm-4.7-flash",
  llama33: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  llama32: "@cf/meta/llama-3.2-11b-vision-instruct",
  llama4: "@cf/meta/llama-4-scout-17b-16e-instruct",
  mistral: "@cf/mistralai/mistral-small-3.1-24b-instruct",
  granite: "@cf/ibm-granite/granite-4.0-h-micro",
  sealion: "@cf/aisingapore/gemma-sea-lion-v4-27b-it",
};

test("registry holds exactly the verified free-tier model IDs", () => {
  assert.deepEqual(Object.keys(MODELS).sort(), Object.keys(EXPECTED_IDS).sort());
  for (const [key, id] of Object.entries(EXPECTED_IDS)) {
    assert.equal(MODELS[key].id, id, `registry id for ${key}`);
    assert.equal(typeof MODELS[key].label, "string");
    assert.ok(MODELS[key].label.length > 0);
    assert.ok(Number.isInteger(MODELS[key].max) && MODELS[key].max > 0);
    assert.ok(Number.isInteger(MODELS[key].contextWindow) && MODELS[key].contextWindow > 0);
    assert.equal(typeof MODELS[key].reasoning, "boolean");
    assert.ok(Number.isInteger(MODELS[key].maxReasoningTokens));
    assert.ok(MODELS[key].neuronsPerMTokens.input > 0);
    assert.ok(MODELS[key].neuronsPerMTokens.output > 0);
    assert.ok(MODELS[key].usdPerMTokens.input >= 0);
    assert.ok(MODELS[key].usdPerMTokens.output > 0);
    assert.ok(["code", "concise"].includes(MODELS[key].style));
  }
});

test("Gemma 4 26B is the effective default", () => {
  assert.equal(DEFAULT_MODEL, MODELS.gemma);
  assert.equal(chooseModel(undefined), MODELS.gemma);
  assert.equal(chooseModel("auto"), MODELS.gemma);
  assert.equal(chooseModel("auto", undefined), MODELS.gemma);
  // A configured ID that names no registry model falls back to Gemma.
  assert.equal(chooseModel("auto", "@cf/qwen/qwen3-30b-a3b-fp8"), MODELS.gemma);
  // A configured override is still respected.
  assert.equal(chooseModel("auto", "@cf/qwen/qwen2.5-coder-32b-instruct"), MODELS.qwen);
  assert.equal(chooseModel("auto", "@cf/google/gemma-4-26b-a4b-it"), MODELS.gemma);
});

test("existing API aliases keep working and unknown models are rejected", () => {
  // Backward compatibility: the three original keys resolve to the same IDs.
  assert.equal(chooseModel("qwen").id, "@cf/qwen/qwen2.5-coder-32b-instruct");
  assert.equal(chooseModel("glm").id, "@cf/zai-org/glm-4.7-flash");
  assert.equal(chooseModel("gpt").id, "@cf/openai/gpt-oss-120b");
  // Explicit Qwen control is preserved.
  assert.equal(chooseModel("qwen").max, 6144);
  assert.equal(chooseModel("arbitrary"), null);
  assert.equal(chooseModel(""), null);
  assert.equal(chooseModel(123), null);
  assert.equal(chooseModel("constructor"), null);
  assert.equal(chooseModel("__proto__"), null);
  assert.equal(chooseModel("gemma-4"), null);
});

test("reasoning bound is the output cap for reasoning models, zero otherwise", () => {
  for (const model of Object.values(MODELS)) {
    if (model.reasoning) assert.equal(model.maxReasoningTokens, model.max, model.id);
    else assert.equal(model.maxReasoningTokens, 0, model.id);
  }
  assert.equal(MODELS.gemma.reasoning, true);
  assert.equal(MODELS.qwen38.reasoning, true);
  assert.equal(MODELS.gpt.reasoning, true);
  assert.equal(MODELS.gpt20.reasoning, true);
  assert.equal(MODELS.glm.reasoning, true);
  assert.equal(MODELS.qwen.reasoning, false);
  assert.equal(MODELS.llama33.reasoning, false);
});

test("worst-case neuron bound uses published per-model rates", () => {
  // Gemma 4, 10,000 input tokens: (10000*9091 + 8192*27273) / 1e6 = 314.35… -> 315.
  assert.equal(maxNeurons(MODELS.gemma, 10000), 315);
  // Qwen 3.8, 10,000 input tokens: (10000*40909 + 8192*290909) / 1e6 = 2792.21… -> 2793.
  assert.equal(maxNeurons(MODELS.qwen38, 10000), 2793);
  // Qwen control, 10,000 input tokens: (10000*60000 + 6144*90909) / 1e6 = 1158.54… -> 1159.
  assert.equal(maxNeurons(MODELS.qwen, 10000), 1159);
  // Zero input still bounds the full output cap.
  assert.equal(maxNeurons(MODELS.gemma, 0), 224);
  assert.equal(maxNeurons(MODELS.gemma, -5), 224);
  // The most expensive model at the caps is Qwen 3.8.
  const bounds = Object.values(MODELS).map((m) => maxNeurons(m, 10000));
  assert.equal(Math.max(...bounds), maxNeurons(MODELS.qwen38, 10000));
});

test("smallest context window in the registry is Llama 3.3 70B", () => {
  const smallest = Object.values(MODELS).reduce((a, b) =>
    a.contextWindow <= b.contextWindow ? a : b,
  );
  assert.equal(smallest, MODELS.llama33);
  assert.equal(smallest.contextWindow, 24000);
});

test("Studio selector lists every registry key plus auto, with Gemma recommended", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const select = html.match(/<select id="model">([\s\S]*?)<\/select>/);
  assert.ok(select, "model select exists");
  const values = [...select[1].matchAll(/<option value="([^"]+)">([^<]*)<\/option>/g)];
  const keys = values.map((v) => v[1]);
  assert.deepEqual(keys.sort(), ["auto", ...Object.keys(MODELS)].sort());
  const auto = values.find((v) => v[1] === "auto");
  assert.match(auto[2], /Gemma 4/);
  assert.match(auto[2], /Recommended/);
  const qwen = values.find((v) => v[1] === "qwen");
  assert.match(qwen[2], /Qwen 2\.5 Coder/);
  // Every option label matches its registry label.
  for (const [, value, label] of values) {
    if (value === "auto") continue;
    assert.equal(label, MODELS[value].label, `label for ${value}`);
  }
});

test("default generation uses the Gemma concise profile", () => {
  const messages = generationMessages("test");
  assert.match(messages[0].content, /Keep reasoning brief/);
  assert.match(
    generationMessages("test", null, MODELS.qwen)[0].content,
    /finish the entire document/,
  );
});
