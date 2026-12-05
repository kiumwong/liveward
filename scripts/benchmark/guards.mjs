// Preflight quota and cost guards for benchmark attempts
// (docs/V0.5.1-benchmark.md). Every guard FAILS CLOSED: unknown or
// insufficient allowance, an unknown rate or bound, or a bound that exceeds
// the remaining free allowance stops the attempt. No paid use, no retries,
// no reliance on typical usage or historical per-request estimates.
export class GuardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GuardError";
    this.code = code;
  }
}

export const SAFETY_MARGIN = 1.25;

// Check the app daily allowance against the runner's aggregate attempt
// ceiling. `quotaToday` is today's used count from the read-only D1
// generation_quota aggregate; `attemptsPlanned` counts the runner's own
// recorded attempts for this run (prior UX attempts are already in the D1
// count, so they are not double-counted).
export function checkAllowance({ quotaToday, dailyAttemptCeiling, attemptsPlanned = 1 }) {
  if (!Number.isInteger(quotaToday) || quotaToday < 0)
    throw new GuardError("allowance_unknown", "today's app generation count is unknown");
  if (!Number.isInteger(dailyAttemptCeiling) || dailyAttemptCeiling <= 0)
    throw new GuardError("allowance_unknown", "daily attempt ceiling is not set");
  const remaining = dailyAttemptCeiling - quotaToday;
  if (remaining < attemptsPlanned) {
    throw new GuardError(
      "allowance_insufficient",
      `only ${Math.max(0, remaining)} of ${dailyAttemptCeiling} daily attempts remain; ` +
        `${attemptsPlanned} planned`,
    );
  }
  return { quotaToday, dailyAttemptCeiling, remaining, attemptsPlanned };
}

// Conservative maximum neuron cost for one attempt, from the pinned rates
// table in the frozen manifest and the model's maximum allowed token bounds.
// Inputs are the model's maximum input tokens (prompt + system + reference
// context + provider overhead) and maximum output tokens (the model's cap).
// The output cap is the TOTAL cap the adapter sends (max_tokens): for
// reasoning models it covers reasoning tokens too, because reasoning is
// billed as output tokens (production's maxNeurons() in src/generation.mjs
// charges the cap once, not cap + reasoning). `maxReasoningTokens` is
// therefore the worst-case reasoning SHARE inside that cap — it must be a
// verified value for reasoning models (#33) and must not exceed the output
// cap. Charging cap + reasoning would double-count the same tokens. `rates`
// must name its source and check date; any missing rate stops the attempt.
// The bound is multiplied by SAFETY_MARGIN and rounded up.
export function costBound({
  modelKey,
  maxInputTokens,
  maxOutputTokens,
  maxReasoningTokens = 0,
  rates,
}) {
  if (!Number.isInteger(maxInputTokens) || maxInputTokens <= 0)
    throw new GuardError("cost_unknown", `max input tokens unknown for ${modelKey}`);
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0)
    throw new GuardError("cost_unknown", `max output tokens unknown for ${modelKey}`);
  if (!Number.isInteger(maxReasoningTokens) || maxReasoningTokens < 0)
    throw new GuardError("cost_unknown", `max reasoning tokens unknown for ${modelKey}`);
  if (maxReasoningTokens > maxOutputTokens)
    throw new GuardError(
      "cost_unknown",
      `max reasoning tokens (${maxReasoningTokens}) exceed the output cap ` +
        `(${maxOutputTokens}) for ${modelKey}; reasoning is inside the cap, not on top of it`,
    );
  if (!rates || typeof rates !== "object")
    throw new GuardError("cost_unknown", `published rates missing for ${modelKey}`);
  const { inputNeuronsPerToken, outputNeuronsPerToken, source, checkedAt } = rates;
  if (typeof inputNeuronsPerToken !== "number" || inputNeuronsPerToken < 0)
    throw new GuardError("cost_unknown", `input neuron rate unknown for ${modelKey}`);
  if (typeof outputNeuronsPerToken !== "number" || outputNeuronsPerToken < 0)
    throw new GuardError("cost_unknown", `output neuron rate unknown for ${modelKey}`);
  if (typeof source !== "string" || !source || typeof checkedAt !== "string" || !checkedAt)
    throw new GuardError("cost_unknown", `rate source/date missing for ${modelKey}`);
  // The output term is the cap alone: reasoning tokens are billed as
  // output tokens and are already inside the cap, so adding them would
  // double-count. maxReasoningTokens is recorded (and validated against
  // the registry at freeze) but does not change the bound.
  const raw = maxInputTokens * inputNeuronsPerToken + maxOutputTokens * outputNeuronsPerToken;
  return {
    modelKey,
    maxInputTokens,
    maxOutputTokens,
    maxReasoningTokens,
    rawNeurons: raw,
    maxNeurons: Math.ceil(raw * SAFETY_MARGIN),
    safetyMargin: SAFETY_MARGIN,
    source,
    checkedAt,
  };
}

// Enforce the cost bound against the remaining free allowance. `remaining`
// is the operator-verified remaining applicable free allowance in neurons
// (from the manual Cloudflare dashboard check recorded at preflight).
// Unknown or insufficient allowance stops the attempt.
export function enforceCostBound(bound, remainingNeurons) {
  if (!Number.isFinite(remainingNeurons) || remainingNeurons < 0)
    throw new GuardError("cost_unknown", "remaining free neuron allowance is unknown");
  if (bound.maxNeurons > remainingNeurons) {
    throw new GuardError(
      "cost_exceeds_allowance",
      `attempt bound ${bound.maxNeurons} neurons exceeds remaining free allowance ` +
        `${remainingNeurons} neurons for ${bound.modelKey}`,
    );
  }
  return { ...bound, remainingNeurons };
}
