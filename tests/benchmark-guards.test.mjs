import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAllowance,
  costBound,
  enforceCostBound,
  SAFETY_MARGIN,
} from "../scripts/benchmark/guards.mjs";

const RATES = {
  inputNeuronsPerToken: 0.5,
  outputNeuronsPerToken: 1,
  source: "https://example.com/pricing",
  checkedAt: "2026-12-04T00:00:00.000Z",
};

test("checkAllowance permits attempts within the ceiling and stops past it", () => {
  const ok = checkAllowance({ quotaToday: 3, dailyAttemptCeiling: 10, attemptsPlanned: 1 });
  assert.equal(ok.remaining, 7);
  assert.throws(
    () => checkAllowance({ quotaToday: 10, dailyAttemptCeiling: 10, attemptsPlanned: 1 }),
    /only 0 of 10 daily attempts remain/,
  );
  assert.throws(
    () => checkAllowance({ quotaToday: 9, dailyAttemptCeiling: 10, attemptsPlanned: 2 }),
    /only 1 of 10 daily attempts remain/,
  );
  assert.throws(() => checkAllowance({ quotaToday: null, dailyAttemptCeiling: 10 }), /unknown/);
});

test("costBound applies the safety margin and refuses unknown rates", () => {
  const bound = costBound({
    modelKey: "qwen",
    maxInputTokens: 4000,
    maxOutputTokens: 6144,
    rates: RATES,
  });
  assert.equal(bound.rawNeurons, 4000 * 0.5 + 6144 * 1);
  assert.equal(bound.maxNeurons, Math.ceil((4000 * 0.5 + 6144 * 1) * SAFETY_MARGIN));
  assert.equal(bound.safetyMargin, SAFETY_MARGIN);
  assert.equal(bound.maxReasoningTokens, 0);
  assert.throws(
    () =>
      costBound({
        modelKey: "qwen",
        maxInputTokens: 4000,
        maxOutputTokens: 6144,
        rates: { ...RATES, inputNeuronsPerToken: undefined },
      }),
    /input neuron rate unknown/,
  );
  assert.throws(
    () =>
      costBound({
        modelKey: "qwen",
        maxInputTokens: 4000,
        maxOutputTokens: 6144,
        rates: { ...RATES, source: "" },
      }),
    /rate source\/date missing/,
  );
  assert.throws(
    () => costBound({ modelKey: "qwen", maxInputTokens: 0, maxOutputTokens: 6144, rates: RATES }),
    /max input tokens unknown/,
  );
});

test("costBound counts reasoning inside the output cap, not on top of it", () => {
  // The output cap is the TOTAL cap the adapter sends (max_tokens):
  // reasoning tokens are billed as output tokens and are already inside
  // it, so a reasoning allowance must not change the bound. Charging
  // cap + reasoning would double-count the same tokens (production's
  // maxNeurons() charges the cap once).
  const without = costBound({
    modelKey: "gptoss",
    maxInputTokens: 4000,
    maxOutputTokens: 8192,
    maxReasoningTokens: 0,
    rates: RATES,
  });
  const withReasoning = costBound({
    modelKey: "gptoss",
    maxInputTokens: 4000,
    maxOutputTokens: 8192,
    maxReasoningTokens: 8192,
    rates: RATES,
  });
  assert.equal(withReasoning.rawNeurons, without.rawNeurons);
  assert.equal(withReasoning.maxNeurons, without.maxNeurons);
  assert.equal(withReasoning.maxReasoningTokens, 8192);
  // A reasoning allowance above the output cap is refused: reasoning is
  // inside the cap, never on top of it.
  assert.throws(
    () =>
      costBound({
        modelKey: "gptoss",
        maxInputTokens: 4000,
        maxOutputTokens: 8192,
        maxReasoningTokens: 8193,
        rates: RATES,
      }),
    /exceed the output cap/,
  );
  assert.throws(
    () =>
      costBound({
        modelKey: "gptoss",
        maxInputTokens: 4000,
        maxOutputTokens: 8192,
        maxReasoningTokens: -1,
        rates: RATES,
      }),
    /max reasoning tokens unknown/,
  );
});

test("enforceCostBound stops when the bound exceeds remaining allowance", () => {
  const bound = costBound({
    modelKey: "qwen",
    maxInputTokens: 4000,
    maxOutputTokens: 6144,
    rates: RATES,
  });
  assert.equal(enforceCostBound(bound, bound.maxNeurons).maxNeurons, bound.maxNeurons);
  assert.throws(
    () => enforceCostBound(bound, bound.maxNeurons - 1),
    /exceeds remaining free allowance/,
  );
  assert.throws(
    () => enforceCostBound(bound, undefined),
    /remaining free neuron allowance is unknown/,
  );
  assert.throws(() => enforceCostBound(bound, -1), /remaining free neuron allowance is unknown/);
});
