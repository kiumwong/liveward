import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BLIND_IDS,
  PROPOSED_PROMPT,
  freezeManifest,
  isFrozen,
  manifestHash,
  validateManifest,
} from "../scripts/benchmark/manifest.mjs";
import { makeManifest, TEST_REGISTRY } from "./benchmark-helpers.mjs";

test("a complete manifest validates and freezes with a stable hash", () => {
  const manifest = makeManifest();
  assert.equal(validateManifest(manifest, TEST_REGISTRY), manifest);
  const frozen = freezeManifest(manifest, TEST_REGISTRY);
  assert.equal(typeof frozen.frozenHash, "string");
  assert.equal(frozen.frozenHash.length, 64);
  assert.equal(manifestHash(frozen), frozen.frozenHash);
  assert.equal(isFrozen(frozen), true);
  assert.equal(isFrozen(manifest), false);
  // Freezing twice is refused.
  assert.throws(() => freezeManifest(frozen, TEST_REGISTRY), /already frozen/);
});

test("tampering with a frozen manifest breaks the hash", () => {
  const frozen = freezeManifest(makeManifest(), TEST_REGISTRY);
  const tampered = { ...frozen, dailyAttemptCeiling: 9 };
  assert.equal(isFrozen(tampered), false);
  const tamperedPrompt = { ...frozen, prompt: "different prompt" };
  assert.equal(isFrozen(tamperedPrompt), false);
});

test("validation rejects wrong model counts, roles and attempt coverage", () => {
  const threeModels = makeManifest();
  threeModels.models = threeModels.models.slice(0, 3);
  assert.throws(() => validateManifest(threeModels, TEST_REGISTRY), /exactly four models/);
  const twoControls = makeManifest();
  twoControls.models[1].role = "control";
  assert.throws(
    () => validateManifest(twoControls, TEST_REGISTRY),
    /exactly one model must be the control/,
  );
  const badAttempts = makeManifest();
  badAttempts.attempts[0] = { id: "B01", modelKey: "qwen", condition: "unguided" };
  badAttempts.attempts[1] = { id: "B02", modelKey: "qwen", condition: "unguided" };
  assert.throws(() => validateManifest(badAttempts, TEST_REGISTRY), /both conditions exactly once/);
  const unknownModel = makeManifest();
  unknownModel.attempts[0] = { id: "B01", modelKey: "nope", condition: "unguided" };
  assert.throws(() => validateManifest(unknownModel, TEST_REGISTRY), /unknown model/);
  const badBlind = makeManifest();
  badBlind.attempts[0] = { id: "B09", modelKey: "qwen", condition: "unguided" };
  assert.throws(() => validateManifest(badBlind, TEST_REGISTRY), /not a blind ID/);
  assert.deepEqual(BLIND_IDS, ["B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08"]);
});

test("validation rejects unknown model ids and over-large ceilings", () => {
  const unknownId = makeManifest();
  unknownId.models[0].id = "@cf/unknown/model";
  assert.throws(() => validateManifest(unknownId, TEST_REGISTRY), /not in the reviewed registry/);
  const bigCeiling = makeManifest();
  bigCeiling.dailyAttemptCeiling = 11;
  assert.throws(
    () => validateManifest(bigCeiling, TEST_REGISTRY),
    /must not exceed the 10-attempt/,
  );
  const longPrompt = makeManifest();
  longPrompt.prompt = "x".repeat(4001);
  assert.throws(() => validateManifest(longPrompt, TEST_REGISTRY), /exceeds 4000/);
});

test("validation requires the reasoning allowance and the adapter cap to fit the bound", () => {
  const noReasoning = makeManifest();
  delete noReasoning.costBounds.qwen.maxReasoningTokens;
  assert.throws(() => validateManifest(noReasoning, TEST_REGISTRY), /maxReasoningTokens/);
  const capTooBig = makeManifest();
  capTooBig.models[0].settings.maxTokens = 8192;
  assert.throws(
    () => validateManifest(capTooBig, TEST_REGISTRY),
    /exceeds the frozen cost bound output cap/,
  );
  const fitting = makeManifest();
  fitting.models[0].settings.maxTokens = 4096;
  assert.equal(validateManifest(fitting, TEST_REGISTRY), fitting);
});

test("validation rejects unfinished TBD placeholders", () => {
  const tbd = makeManifest();
  tbd.candidateBuildSha = "TBD - the reviewed build";
  assert.throws(() => validateManifest(tbd, TEST_REGISTRY), /TBD placeholder/);
});

test("the shipped template is explicitly not freezable", async () => {
  const template = JSON.parse(
    await readFile(new URL("../scripts/benchmark/manifest.template.json", import.meta.url), "utf8"),
  );
  assert.throws(
    () => freezeManifest(template, TEST_REGISTRY),
    /TBD|exactly four|not in the reviewed registry/,
  );
});

test("the proposed prompt is the founder-plan Kinu brief", () => {
  assert.match(PROPOSED_PROMPT, /Kinu/);
  assert.match(PROPOSED_PROMPT, /luxurious modern Japanese restaurant/);
  assert.ok(PROPOSED_PROMPT.length <= 4000);
});
