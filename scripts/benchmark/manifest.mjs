// Frozen run manifest for the V0.5.1 four-model screening pilot
// (docs/V0.5.1-benchmark.md; founder plan in issue #26, comment 7408379544).
// The manifest is frozen BEFORE any inference. The runner refuses to run
// with an unfrozen manifest or a manifest whose frozen hash no longer
// matches. The manifest and its blind-ID mapping live ONLY in the
// restricted local benchmark workspace, never in Git, D1, CI artifacts or
// provider logging.
import { sha256Hex } from "./environment.mjs";

export const MAX_ATTEMPTS = 8;
export const MAX_DOCUMENT_BYTES = 160000;
export const VIEWPORTS = Object.freeze([
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]);

// Proposed (NOT frozen) fixed synthetic prompt from the founder plan.
// It becomes frozen only when the operator verifies and freezes a manifest
// that carries it verbatim.
export const PROPOSED_PROMPT =
  "Create a luxurious modern Japanese restaurant website for a fictional " +
  "restaurant called Kinu. Include a full-width hero, signature dishes, a " +
  "menu with sample prices, opening hours, location/contact and a " +
  "reservation section. Use elegant typography, a sophisticated dark palette " +
  "and responsive desktop/mobile layouts. Use only original or permitted " +
  "assets, readable accessible text, working section navigation and no " +
  "fabricated live booking backend.";

export const BLIND_IDS = Object.freeze(["B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08"]);

// Verified Qwen 3.8 27B evidence (#33; DEFERRED from production).
// Qwen 3.8 is not in the shipped MODELS registry (src/generation.mjs), so
// the benchmark registry is the shipped registry PLUS this entry. Source:
// docs/model-catalog.md release matrix + the #33 model inventory (account
// catalog + Workers AI pricing page, updated 2026-11-18): ctx 262,144,
// reasoning default xhigh (not mandatory), $0.45/$3.20 per M in/out,
// 40,909/290,909 neurons per M in/out, output cap 8,192 tokens. The
// benchmark may LIST Qwen 3.8, but the runner refuses to RUN it
// (model.status must be "deferred") until its adapter, eligibility and
// bounds are separately verified — see runner.mjs runAttempt.
export const DEFERRED_MODEL_EVIDENCE = Object.freeze({
  qwen38: Object.freeze({
    id: "@cf/qwen/qwen3.8-27b",
    label: "Qwen 3.8 27B",
    max: 8192,
    style: "concise",
    contextWindow: 262144,
    reasoning: true,
    maxReasoningTokens: 8192,
    neuronsPerMTokens: Object.freeze({ input: 40909, output: 290909 }),
    usdPerMTokens: Object.freeze({ input: 0.45, output: 3.2 }),
    source: "docs/model-catalog.md; #33 model inventory (pricing 2026-11-18)",
  }),
});

// Resolve a model id against the benchmark registry: the shipped registry
// passed in, plus the deferred-evidence table. Returns { entry, status }
// where status is "supported" for shipped models and "deferred" for the
// Qwen 3.8 evidence entry, or null when the id is in neither.
export function resolveModelEvidence(modelId, registry = null) {
  if (registry) {
    const entry = Object.values(registry).find((candidate) => candidate.id === modelId);
    if (entry) return { entry, status: "supported" };
  }
  for (const entry of Object.values(DEFERRED_MODEL_EVIDENCE)) {
    if (entry.id === modelId) return { entry, status: "deferred" };
  }
  return null;
}

export class ManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = "ManifestError";
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new ManifestError(`${label} is required`);
  return value;
}

function requireNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0)
    throw new ManifestError(`${label} must be a non-negative integer`);
  return value;
}

// Canonical JSON: sorted keys, no whitespace. The frozen hash is computed
// over this form so key order cannot change the hash.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function assertNoPlaceholders(value, path = "manifest") {
  if (typeof value === "string" && value.includes("TBD"))
    throw new ManifestError(`${path} contains an unfinished TBD placeholder`);
  if (Array.isArray(value))
    value.forEach((entry, i) => assertNoPlaceholders(entry, `${path}[${i}]`));
  else if (isPlainObject(value))
    for (const [key, entry] of Object.entries(value)) assertNoPlaceholders(entry, `${path}.${key}`);
}

export function manifestHash(manifest) {
  const rest = { ...manifest };
  delete rest.frozenHash;
  return sha256Hex(canonicalJson(rest));
}

// Validate a manifest object. Returns the manifest unchanged on success.
// `registry` is the pinned MODELS registry (src/generation.mjs) used to
// verify exact model IDs; pass null to skip registry verification.
export function validateManifest(manifest, registry = null) {
  if (!isPlainObject(manifest)) throw new ManifestError("manifest must be an object");
  assertNoPlaceholders(manifest);
  requireString(manifest.runId, "runId");
  requireString(manifest.operator, "operator");
  requireString(manifest.retentionOwner, "retentionOwner");
  requireString(manifest.protocolCommit, "protocolCommit");
  requireString(manifest.candidateBuildSha, "candidateBuildSha");
  requireString(manifest.accountId, "accountId");
  requireString(manifest.prompt, "prompt");
  if (manifest.prompt.length > 4000) throw new ManifestError("prompt exceeds 4000 characters");
  if (!isPlainObject(manifest.environment)) throw new ManifestError("environment is required");
  if (!manifest.environment.commit) throw new ManifestError("environment.commit is required");
  if (!Array.isArray(manifest.models) || manifest.models.length !== 4)
    throw new ManifestError("models must list exactly four models");
  const seenConditions = new Set();
  for (const model of manifest.models) {
    if (!isPlainObject(model)) throw new ManifestError("each model must be an object");
    requireString(model.id, "model.id");
    requireString(model.key, "model.key");
    requireString(model.role, "model.role");
    if (!["control", "challenger"].includes(model.role))
      throw new ManifestError("model.role must be control or challenger");
    // Run status: "supported" models may run; "deferred" models are listed
    // but the runner refuses them (Qwen 3.8, pending separate verification).
    if (!["supported", "deferred"].includes(model.status))
      throw new ManifestError("model.status must be supported or deferred");
    // The context window the input + output caps must fit inside (P1-2).
    requireNonNegativeInteger(model.contextWindow, "model.contextWindow");
    if (model.contextWindow <= 0)
      throw new ManifestError("model.contextWindow must be a positive integer");
    if (!isPlainObject(model.settings)) throw new ManifestError("model.settings is required");
    requireNonNegativeInteger(model.settings.maxTokens, "model.settings.maxTokens");
    // The id must be in the shipped registry or the deferred-evidence
    // table (when a registry is passed — isFrozen calls this without one
    // and only checks structure); when the registry declares contextWindow
    // / reasoning / maxReasoningTokens, the manifest must match them
    // exactly. A deferred id must carry status "deferred"; every other id
    // must be "supported".
    const resolved = resolveModelEvidence(model.id, registry);
    if (registry && !resolved)
      throw new ManifestError(`model id ${model.id} is not in the reviewed registry`);
    if (resolved && model.status !== resolved.status)
      throw new ManifestError(
        `model ${model.key} (${model.id}) has status ${model.status} but the reviewed ` +
          `registry requires ${resolved.status}`,
      );
    const entry = resolved?.entry;
    if (
      resolved &&
      typeof entry.contextWindow === "number" &&
      model.contextWindow !== entry.contextWindow
    )
      throw new ManifestError(
        `model.contextWindow for ${model.key} (${model.contextWindow}) does not match ` +
          `the reviewed registry (${entry.contextWindow})`,
      );
    if (resolved && typeof entry.max === "number" && model.settings.maxTokens > entry.max)
      throw new ManifestError(
        `model.settings.maxTokens for ${model.key} (${model.settings.maxTokens}) exceeds ` +
          `the reviewed registry cap (${entry.max})`,
      );
  }
  if (manifest.models.filter((m) => m.role === "control").length !== 1)
    throw new ManifestError("exactly one model must be the control");
  if (!Array.isArray(manifest.attempts) || manifest.attempts.length !== MAX_ATTEMPTS)
    throw new ManifestError(`attempts must list exactly ${MAX_ATTEMPTS} attempts`);
  for (const attempt of manifest.attempts) {
    if (!isPlainObject(attempt)) throw new ManifestError("each attempt must be an object");
    if (!BLIND_IDS.includes(attempt.id))
      throw new ManifestError(`attempt id ${attempt.id} is not a blind ID`);
    if (!["guided", "unguided"].includes(attempt.condition))
      throw new ManifestError("attempt.condition must be guided or unguided");
    if (!manifest.models.some((m) => m.key === attempt.modelKey))
      throw new ManifestError(`attempt ${attempt.id} references unknown model ${attempt.modelKey}`);
    seenConditions.add(`${attempt.modelKey}:${attempt.condition}`);
  }
  if (seenConditions.size !== MAX_ATTEMPTS)
    throw new ManifestError("attempts must cover each model in both conditions exactly once");
  if (!isPlainObject(manifest.referenceFixture))
    throw new ManifestError("referenceFixture is required");
  requireString(manifest.referenceFixture.identity, "referenceFixture.identity");
  requireString(manifest.referenceFixture.permission, "referenceFixture.permission");
  requireString(manifest.referenceFixture.evidenceHash, "referenceFixture.evidenceHash");
  if (!Array.isArray(manifest.referenceFixture.evidence))
    throw new ManifestError("referenceFixture.evidence is required");
  if (!isPlainObject(manifest.costBounds)) throw new ManifestError("costBounds is required");
  for (const model of manifest.models) {
    const bound = manifest.costBounds[model.key];
    if (!isPlainObject(bound)) throw new ManifestError(`costBounds.${model.key} is required`);
    // The bound is recomputed by the runner at preflight from these frozen
    // inputs and must equal the frozen maxNeurons; any mismatch stops the run.
    requireNonNegativeInteger(bound.maxInputTokens, `costBounds.${model.key}.maxInputTokens`);
    requireNonNegativeInteger(bound.maxOutputTokens, `costBounds.${model.key}.maxOutputTokens`);
    // The billed reasoning allowance for reasoning models, as the worst-case
    // share INSIDE the output cap (guards.mjs costBound). It must be a
    // verified value: when the reviewed registry declares it, the bound must
    // match exactly — a reasoning model with 0 here understates the charge
    // (P1-1), and a value above the output cap double-counts (guards.mjs).
    requireNonNegativeInteger(
      bound.maxReasoningTokens,
      `costBounds.${model.key}.maxReasoningTokens`,
    );
    if (bound.maxReasoningTokens > bound.maxOutputTokens)
      throw new ManifestError(
        `costBounds.${model.key}.maxReasoningTokens exceeds the frozen cost bound output cap`,
      );
    const resolved = resolveModelEvidence(model.id, registry);
    if (resolved && typeof resolved.entry.maxReasoningTokens === "number") {
      if (bound.maxReasoningTokens !== resolved.entry.maxReasoningTokens)
        throw new ManifestError(
          `costBounds.${model.key}.maxReasoningTokens (${bound.maxReasoningTokens}) does not ` +
            `match the reviewed registry (${resolved.entry.maxReasoningTokens})`,
        );
    }
    if (resolved && resolved.entry.reasoning === true && bound.maxReasoningTokens <= 0)
      throw new ManifestError(
        `costBounds.${model.key}.maxReasoningTokens must be a verified non-zero value ` +
          `for a reasoning model`,
      );
    if (resolved && resolved.entry.reasoning === false && bound.maxReasoningTokens !== 0)
      throw new ManifestError(
        `costBounds.${model.key}.maxReasoningTokens must be 0 for a non-reasoning model`,
      );
    // The frozen input + output caps must fit the model's context window
    // (P1-2); the runner re-checks the assembled inputs at preflight.
    if (bound.maxInputTokens + bound.maxOutputTokens > model.contextWindow)
      throw new ManifestError(
        `cost bounds for ${model.key} (${bound.maxInputTokens} in + ` +
          `${bound.maxOutputTokens} out) exceed the context window (${model.contextWindow})`,
      );
    // The output cap the adapter actually sends (model.settings.maxTokens)
    // must fit the cap the bound was computed from. A larger adapter cap
    // could be charged beyond the bound.
    if (model.settings.maxTokens > bound.maxOutputTokens)
      throw new ManifestError(
        `model.settings.maxTokens for ${model.key} exceeds the frozen cost bound output cap`,
      );
    if (typeof bound.inputNeuronsPerToken !== "number" || bound.inputNeuronsPerToken < 0)
      throw new ManifestError(`costBounds.${model.key}.inputNeuronsPerToken must be a number`);
    if (typeof bound.outputNeuronsPerToken !== "number" || bound.outputNeuronsPerToken < 0)
      throw new ManifestError(`costBounds.${model.key}.outputNeuronsPerToken must be a number`);
    requireNonNegativeInteger(bound.maxNeurons, `costBounds.${model.key}.maxNeurons`);
    requireString(bound.rateSource, `costBounds.${model.key}.rateSource`);
    requireString(bound.rateCheckedAt, `costBounds.${model.key}.rateCheckedAt`);
  }
  requireNonNegativeInteger(manifest.dailyAttemptCeiling, "dailyAttemptCeiling");
  if (manifest.dailyAttemptCeiling > 10)
    throw new ManifestError("dailyAttemptCeiling must not exceed the 10-attempt app limit");
  if (manifest.orderSeed !== undefined && typeof manifest.orderSeed !== "string")
    throw new ManifestError("orderSeed must be a string");
  return manifest;
}

// Freeze a validated manifest: returns a new object carrying frozenHash and
// frozenAtUtc. Freezing is a one-way operator step; the runner re-checks the
// hash before every attempt.
export function freezeManifest(manifest, registry = null) {
  validateManifest(manifest, registry);
  if (manifest.frozenHash) throw new ManifestError("manifest is already frozen");
  const frozen = { ...manifest, frozenAtUtc: new Date().toISOString() };
  frozen.frozenHash = manifestHash(frozen);
  return frozen;
}

export function isFrozen(manifest) {
  if (!isPlainObject(manifest) || typeof manifest.frozenHash !== "string") return false;
  try {
    validateManifest(manifest);
  } catch {
    return false;
  }
  return manifestHash(manifest) === manifest.frozenHash;
}
