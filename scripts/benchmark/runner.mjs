// Operator-authenticated benchmark runner for the V0.5.1 screening pilot
// (docs/V0.5.1-benchmark.md; founder plan in issue #26, comment 7408379544).
//
// Execution identity: the operator's existing authorized Cloudflare
// credential (see identity.mjs) — never the founder PILOT_TOKEN, never a
// founder login, no new secret/route/binding, no production auth change.
// The runner executes the SAME pinned generation modules as production
// (generationMessages, generateText, extractDocument, repairDocument) via
// the Cloudflare REST API instead of the Workers AI binding.
//
// Commands (all artifact paths are the restricted local benchmark workspace,
// outside Git — the runner refuses a workspace inside the repo):
//   verify-identity   Read-only identity demonstration (no inference).
//   freeze            Validate and freeze a manifest (no inference).
//   preflight         Identity + allowance + cost guards (no inference).
//   attempt           Execute ONE frozen-manifest attempt (live inference).
//   audit             Offline harness audit of a local HTML file (no inference).
//
// Attempt accounting (ChatGPT PR #34 review finding 1): every attempt is
// reserved in a durable operator-controlled ledger BEFORE dispatch. The
// reservation is atomic (O_EXCL), counts as consumed from the moment it
// exists — including across restart and after an interrupted dispatch — and
// is reconciled against a D1 preflight snapshot. Runner calls never
// increment D1, so the ledger is the only record of runner usage.
//
// Cost bounds (finding 2): preflight validates that the output cap the
// adapter actually sends fits the cap the bound was computed from, that the
// complete assembled inputs (guided and unguided) fit the input bound, and
// that the bound includes the billed reasoning allowance. After the attempt,
// the actual usage is reconciled against the bound and any overrun is
// recorded as a cost violation.
//
// Live inference is refused when CI=true and the provider is live. An
// injected (mocked) provider runs the offline attempt path, which is
// permitted in CI: it makes no network call and no inference. The CLI never
// injects a provider, so the CLI path is always live and always refused in
// CI. No retries: a failed attempt is recorded as failed and never
// replaced. No production writes: the runner never calls /api/publish,
// never writes to D1 (read-only quota SELECT only) and never touches the
// Worker.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { generateText, generationMessages, MODELS } from "../../src/generation.mjs";
import { evidenceContext, validateEvidence } from "../../src/references.mjs";
import { canonicalJson, freezeManifest, isFrozen, validateManifest } from "./manifest.mjs";
import { verifyIdentity } from "./identity.mjs";
import { checkAllowance, costBound, enforceCostBound } from "./guards.mjs";
import { createWorkersAiProvider } from "./provider.mjs";
import { auditStages } from "./harness.mjs";
import { environmentDiff, recordEnvironment, sha256Hex } from "./environment.mjs";
import { GuardError } from "./guards.mjs";
import { IdentityError } from "./identity.mjs";
import { HarnessError } from "./harness.mjs";
import { LedgerError, markDispatched, reserveAttempt, settleReservation } from "./ledger.mjs";
import {
  assertPathWithinWorkspace,
  assertWorkspaceOutsideRepo,
  ensurePrivateDir,
} from "./workspace.mjs";

export { assertWorkspaceOutsideRepo };

export class RunnerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RunnerError";
    this.code = code;
  }
}

const DASHBOARD_FRESHNESS_MS = 60 * 60 * 1000;

// Allowance for provider-side request wrapping (message framing, system
// wrappers) inside the input bound. The provider's exact tokenizer is
// internal, so the assembled-input estimate below is a conservative bound,
// not a measurement; the post-hoc usage reconciliation catches real
// overruns.
export const PROVIDER_INPUT_OVERHEAD_TOKENS = 1024;

export function checkDashboardFreshness(checkedAtIso, nowMs = Date.now()) {
  const checkedAt = Date.parse(checkedAtIso);
  if (!Number.isFinite(checkedAt))
    throw new RunnerError("dashboard_stale", "dashboard check time is invalid");
  if (checkedAt > nowMs + 5 * 60 * 1000)
    throw new RunnerError("dashboard_stale", "dashboard check time is in the future");
  if (nowMs - checkedAt > DASHBOARD_FRESHNESS_MS)
    throw new RunnerError(
      "dashboard_stale",
      "dashboard verification is older than 60 minutes; re-verify before the attempt",
    );
  return { checkedAt: checkedAtIso, ageMs: nowMs - checkedAt };
}

export async function loadManifest(path, registry = MODELS) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new RunnerError("manifest_unreadable", `cannot read manifest ${path}: ${error.message}`);
  }
  try {
    validateManifest(parsed, registry);
  } catch (error) {
    throw new RunnerError("manifest_invalid", error.message);
  }
  if (!isFrozen(parsed))
    throw new RunnerError("manifest_not_frozen", "the manifest must be frozen before any attempt");
  return parsed;
}

// Guided runs require a successful reference analysis response with
// nonempty evidence matching the approved fixture, and that evidence
// actually passed to generation. The frozen manifest carries the evidence
// captured at freeze time; the runner verifies its hash and validates it
// with the pinned references module before any inference.
export function checkGuidedEvidence(manifest) {
  const fixture = manifest.referenceFixture;
  if (!Array.isArray(fixture.evidence) || fixture.evidence.length === 0)
    throw new RunnerError(
      "reference_missing",
      "guided attempt requires nonempty reference evidence",
    );
  const digest = sha256Hex(canonicalJson(fixture.evidence));
  if (digest !== fixture.evidenceHash)
    throw new RunnerError(
      "reference_mismatch",
      "reference evidence does not match the frozen evidence hash",
    );
  let validated;
  try {
    validated = validateEvidence(fixture.evidence);
  } catch (error) {
    throw new RunnerError(
      "reference_invalid",
      `reference evidence failed validation: ${error.message}`,
    );
  }
  return evidenceContext(validated);
}

// Count UTF-8 bytes of the entire serialized message list, including roles
// and JSON framing, rather than assuming a characters-per-token ratio.
// This is deliberately pessimistic for byte-based tokenizers; the separate
// provider template allowance is an engineering estimate, not a verified
// universal tokenizer ceiling. Live execution still requires model-specific
// evidence that the complete frozen bound covers billed input and reasoning.
export function estimateInputTokens(messages) {
  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.some(
      (message) => typeof message?.role !== "string" || typeof message?.content !== "string",
    )
  )
    throw new RunnerError("input_estimate", "messages must contain string roles and content");
  return new TextEncoder().encode(JSON.stringify(messages)).byteLength;
}

function modelSpecFor(manifest, modelKey) {
  const model = manifest.models.find((entry) => entry.key === modelKey);
  if (!model) throw new RunnerError("model_unknown", `model ${modelKey} is not in the manifest`);
  return {
    id: model.id,
    label: model.label ?? model.key,
    max: model.settings.maxTokens,
    style: model.settings.style ?? "code",
  };
}

// Validate that the request the adapter will actually send fits the frozen
// cost bound: the output cap sent to the provider must not exceed the cap
// the bound was computed from; the complete assembled inputs (guided and
// unguided) must fit the input bound including the provider overhead
// allowance; and the bound must include the billed reasoning allowance.
// Returns the per-model validated limits for the preflight record.
export function validateAdapterLimits(manifest) {
  const guidedReferences = checkGuidedEvidence(manifest);
  const limits = {};
  for (const model of manifest.models) {
    const bound = manifest.costBounds[model.key];
    if (!bound) throw new RunnerError("cost_unknown", `cost bound missing for ${model.key}`);
    const spec = modelSpecFor(manifest, model.key);
    if (spec.max > bound.maxOutputTokens)
      throw new RunnerError(
        "adapter_cap_exceeds_bound",
        `adapter output cap for ${model.key} (${spec.max} tokens) exceeds the frozen ` +
          `cost bound output cap (${bound.maxOutputTokens} tokens)`,
      );
    const unguided = generationMessages(manifest.prompt, null, spec, []);
    const guided = generationMessages(manifest.prompt, null, spec, guidedReferences);
    const estimatedUnguided = estimateInputTokens(unguided);
    const estimatedGuided = estimateInputTokens(guided);
    const estimated = Math.max(estimatedUnguided, estimatedGuided);
    if (estimated + PROVIDER_INPUT_OVERHEAD_TOKENS > bound.maxInputTokens)
      throw new RunnerError(
        "input_exceeds_bound",
        `assembled input for ${model.key} is estimated at ${estimated} tokens ` +
          `(+ ${PROVIDER_INPUT_OVERHEAD_TOKENS} provider overhead) over the frozen ` +
          `input bound of ${bound.maxInputTokens} tokens`,
      );
    const recomputed = costBound({
      modelKey: model.key,
      maxInputTokens: bound.maxInputTokens,
      maxOutputTokens: bound.maxOutputTokens,
      maxReasoningTokens: bound.maxReasoningTokens ?? 0,
      rates: {
        inputNeuronsPerToken: bound.inputNeuronsPerToken,
        outputNeuronsPerToken: bound.outputNeuronsPerToken,
        source: bound.rateSource,
        checkedAt: bound.rateCheckedAt,
      },
    });
    if (recomputed.maxNeurons !== bound.maxNeurons)
      throw new RunnerError(
        "cost_mismatch",
        `frozen cost bound for ${model.key} (${bound.maxNeurons}) does not match recomputed bound (${recomputed.maxNeurons})`,
      );
    limits[model.key] = {
      adapterMaxTokens: spec.max,
      estimatedInputTokensUnguided: estimatedUnguided,
      estimatedInputTokensGuided: estimatedGuided,
      maxInputTokens: bound.maxInputTokens,
      maxOutputTokens: bound.maxOutputTokens,
      maxReasoningTokens: bound.maxReasoningTokens ?? 0,
      maxNeurons: bound.maxNeurons,
    };
  }
  return limits;
}

export async function runPreflight({
  manifest,
  fetchImpl = fetch,
  token,
  dashboard,
  nowMs = Date.now(),
}) {
  const identity = await verifyIdentity({ fetchImpl, token, accountId: manifest.accountId });
  const allowance = checkAllowance({
    quotaToday: identity.quotaToday,
    dailyAttemptCeiling: manifest.dailyAttemptCeiling,
    attemptsPlanned: 1,
  });
  const dashboardCheck = checkDashboardFreshness(dashboard.checkedAt, nowMs);
  if (typeof dashboard.plan !== "string" || dashboard.plan.trim().toLowerCase() !== "free")
    throw new RunnerError("dashboard_unknown", "verified Workers Free plan is required");
  if (!Number.isFinite(dashboard.remainingNeurons) || dashboard.remainingNeurons < 0)
    throw new RunnerError("dashboard_unknown", "remaining free neuron allowance is unknown");
  const adapterLimits = validateAdapterLimits(manifest);
  const bounds = {};
  for (const model of manifest.models) {
    bounds[model.key] = enforceCostBound(
      costBound({
        modelKey: model.key,
        maxInputTokens: manifest.costBounds[model.key].maxInputTokens,
        maxOutputTokens: manifest.costBounds[model.key].maxOutputTokens,
        maxReasoningTokens: manifest.costBounds[model.key].maxReasoningTokens ?? 0,
        rates: {
          inputNeuronsPerToken: manifest.costBounds[model.key].inputNeuronsPerToken,
          outputNeuronsPerToken: manifest.costBounds[model.key].outputNeuronsPerToken,
          source: manifest.costBounds[model.key].rateSource,
          checkedAt: manifest.costBounds[model.key].rateCheckedAt,
        },
      }),
      dashboard.remainingNeurons,
    );
  }
  return {
    identity: {
      accountId: identity.accountId,
      accountName: identity.accountName,
      tokenFingerprint: identity.tokenFingerprint,
      verifiedAtUtc: identity.verifiedAtUtc,
      quotaToday: identity.quotaToday,
    },
    allowance,
    dashboard: {
      plan: dashboard.plan,
      ...dashboardCheck,
      remainingNeurons: dashboard.remainingNeurons,
    },
    adapterLimits,
    bounds,
    checkedAtUtc: new Date(nowMs).toISOString(),
  };
}

function attemptPaths(workspaceDir, runId, attemptId) {
  const dir = join(workspaceDir, runId, "attempts");
  return {
    dir,
    recordPath: join(dir, `${attemptId}.json`),
    htmlPath: join(dir, `${attemptId}.html`),
  };
}

export async function runAttempt({
  manifest,
  attemptId,
  workspaceDir,
  fetchImpl = fetch,
  token = process.env.CLOUDFLARE_API_TOKEN,
  dashboard,
  chromeBin,
  provider = null,
  auditFn = auditStages,
  environmentFn = recordEnvironment,
  nowMs = Date.now(),
} = {}) {
  // The provider kind decides the CI gate: an injected provider is the
  // offline mocked attempt path (no network, no inference) and is permitted
  // in CI; the live provider is constructed here and is always refused in
  // CI. The CLI never injects a provider, so the CLI path is always live.
  const providerKind = provider ? "mock" : "live";
  if (process.env.CI && providerKind === "live")
    throw new RunnerError("ci_inference", "live inference is not permitted in CI");
  if (!isFrozen(manifest))
    throw new RunnerError("manifest_not_frozen", "the manifest must be frozen");
  const workspace = assertWorkspaceOutsideRepo(workspaceDir);
  const attempt = manifest.attempts.find((entry) => entry.id === attemptId);
  if (!attempt)
    throw new RunnerError("attempt_unknown", `attempt ${attemptId} is not in the manifest`);
  const model = manifest.models.find((entry) => entry.key === attempt.modelKey);
  const { dir, recordPath, htmlPath } = attemptPaths(workspace, manifest.runId, attemptId);
  await assertPathWithinWorkspace(workspace, dir);
  await assertPathWithinWorkspace(workspace, recordPath);
  await assertPathWithinWorkspace(workspace, htmlPath);
  await ensurePrivateDir(dir, 0o700);
  if (await readFile(recordPath, "utf8").catch(() => null))
    throw new RunnerError(
      "attempt_recorded",
      `attempt ${attemptId} is already recorded; no replacement`,
    );
  const environment = await environmentFn({ chromeBin });
  const envChanges = environmentDiff(manifest.environment, environment);
  if (envChanges.length)
    throw new RunnerError(
      "environment_changed",
      `environment changed since the manifest was frozen (${envChanges.join(", ")}); ` +
        "establish a new baseline before running",
    );
  const preflight = await runPreflight({ manifest, fetchImpl, token, dashboard, nowMs });
  // Atomic reservation BEFORE dispatch: exactly one process wins a
  // concurrent start, and an interrupted dispatch stays consumed.
  const bound = preflight.bounds[model.key];
  let reservation;
  try {
    reservation = await reserveAttempt({
      workspaceDir: workspace,
      runId: manifest.runId,
      attemptId,
      modelKey: model.key,
      condition: attempt.condition,
      maxNeurons: bound.maxNeurons,
      dailyAttemptCeiling: manifest.dailyAttemptCeiling,
      quotaToday: preflight.identity.quotaToday,
      dashboardRemainingNeurons: dashboard.remainingNeurons,
      nowMs,
    });
  } catch (error) {
    if (error instanceof LedgerError) throw new RunnerError(error.code, error.message);
    throw error;
  }
  const references = attempt.condition === "guided" ? checkGuidedEvidence(manifest) : [];
  const modelSpec = modelSpecFor(manifest, model.key);
  const startedAt = Date.now();
  const record = {
    attemptId,
    blindId: attemptId,
    modelKey: model.key,
    modelId: model.id,
    condition: attempt.condition,
    status: "failed",
    failure: null,
    metrics: null,
    repairReport: null,
    htmlSha256: null,
    htmlBytes: null,
    audit: null,
    identity: preflight.identity,
    environment,
    preflightCheckedAtUtc: preflight.checkedAtUtc,
    reservation: {
      state: reservation.state,
      maxNeurons: reservation.maxNeurons,
      reservedAtUtc: reservation.reservedAtUtc,
    },
    costReconciliation: null,
    costViolation: null,
    createdAtUtc: new Date(nowMs).toISOString(),
  };
  const settle = async (status) => {
    try {
      await settleReservation({
        workspaceDir: workspace,
        runId: manifest.runId,
        attemptId,
        status,
        actualNeurons: record.metrics?.neurons ?? null,
        actualInputTokens: record.metrics?.inputTokens ?? null,
        actualOutputTokens: record.metrics?.outputTokens ?? null,
        nowMs: Date.now(),
      });
    } catch {
      // The ledger settle must never mask the attempt outcome.
    }
  };
  try {
    await markDispatched({
      workspaceDir: workspace,
      runId: manifest.runId,
      attemptId,
      nowMs: Date.now(),
    });
    const activeProvider =
      provider ?? createWorkersAiProvider({ fetchImpl, token, accountId: manifest.accountId });
    const messages = generationMessages(manifest.prompt, null, modelSpec, references);
    const result = await generateText(activeProvider, modelSpec, messages);
    record.metrics = result.metrics;
    record.repairReport = result.quality;
    record.htmlSha256 = sha256Hex(result.html);
    record.htmlBytes = Buffer.byteLength(result.html, "utf8");
    await writeFile(htmlPath, result.html, { mode: 0o600 });
    // Post-hoc cost reconciliation: the actual billed usage is compared
    // against the frozen bound. An overrun is recorded as a cost violation
    // on the attempt (the attempt is already billed; the violation blocks
    // nothing retroactively, but it is visible and the ledger keeps the
    // bound held).
    const frozenBound = manifest.costBounds[model.key];
    const actual = {
      inputTokens: record.metrics.inputTokens,
      outputTokens: record.metrics.outputTokens,
      neurons: record.metrics.neurons,
    };
    const withinBound =
      (actual.inputTokens === null || actual.inputTokens <= frozenBound.maxInputTokens) &&
      (actual.outputTokens === null || actual.outputTokens <= frozenBound.maxOutputTokens) &&
      (actual.neurons === null || actual.neurons <= frozenBound.maxNeurons);
    record.costReconciliation = {
      withinBound,
      ...actual,
      maxInputTokens: frozenBound.maxInputTokens,
      maxOutputTokens: frozenBound.maxOutputTokens,
      maxNeurons: frozenBound.maxNeurons,
    };
    if (!withinBound)
      record.costViolation = {
        code: "cost_overrun",
        message:
          `actual usage ${JSON.stringify(actual)} exceeds the frozen bound ` +
          `(${frozenBound.maxInputTokens} in / ${frozenBound.maxOutputTokens} out / ` +
          `${frozenBound.maxNeurons} neurons) for ${model.key}`,
      };
    record.audit = await auditFn({
      html: result.html,
      repairCounts: result.quality,
      workspaceDir: workspace,
      chromeBin,
    });
    record.status = "completed";
    record.elapsedMs = Date.now() - startedAt;
  } catch (error) {
    record.failure = {
      code: error?.code ?? error?.name ?? "attempt_failed",
      message: String(error?.message ?? error).slice(0, 300),
    };
    record.elapsedMs = Date.now() - startedAt;
    await writeFile(recordPath, JSON.stringify(record, null, 2), { mode: 0o600 });
    await settle("failed");
    throw error;
  }
  await writeFile(recordPath, JSON.stringify(record, null, 2), { mode: 0o600 });
  await settle("completed");
  return record;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      args[key] = argv[i + 1]?.startsWith("--") ? true : argv[++i];
    }
  }
  return args;
}

function printRecord(label, record) {
  console.log(`${label}: ${JSON.stringify(record, null, 2)}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  try {
    if (command === "verify-identity") {
      if (!token) throw new RunnerError("identity_missing", "set CLOUDFLARE_API_TOKEN");
      const identity = await verifyIdentity({ token });
      printRecord("identity", identity);
      return;
    }
    if (command === "freeze") {
      const parsed = JSON.parse(await readFile(args.manifest, "utf8"));
      if (args["record-environment"]) {
        const { recordEnvironment } = await import("./environment.mjs");
        parsed.environment = await recordEnvironment({
          chromeBin: args["chrome-bin"],
          commit: args.commit,
        });
      }
      // Adapter limits are validated at freeze time too, so a manifest
      // whose assembled inputs or adapter cap cannot fit its own bound is
      // refused before it can be frozen.
      validateAdapterLimits(parsed);
      const frozen = freezeManifest(parsed, MODELS);
      await mkdir(dirname(resolve(args.out)), { recursive: true });
      await writeFile(args.out, JSON.stringify(frozen, null, 2));
      console.log(`frozen ${args.out} hash=${frozen.frozenHash}`);
      return;
    }
    if (command === "preflight") {
      const manifest = await loadManifest(args.manifest);
      const dashboard = {
        plan: args["dashboard-plan"],
        remainingNeurons: Number(args["dashboard-remaining-neurons"]),
        checkedAt: args["dashboard-checked-at"],
      };
      const preflight = await runPreflight({ manifest, token, dashboard });
      printRecord("preflight", preflight);
      return;
    }
    if (command === "attempt") {
      const manifest = await loadManifest(args.manifest);
      const dashboard = {
        plan: args["dashboard-plan"],
        remainingNeurons: Number(args["dashboard-remaining-neurons"]),
        checkedAt: args["dashboard-checked-at"],
      };
      const record = await runAttempt({
        manifest,
        attemptId: args.attempt,
        workspaceDir: args.workspace,
        token,
        dashboard,
        chromeBin: args["chrome-bin"],
      });
      printRecord("attempt", {
        attemptId: record.attemptId,
        modelId: record.modelId,
        condition: record.condition,
        status: record.status,
        metrics: record.metrics,
        repairReport: record.repairReport,
        costReconciliation: record.costReconciliation,
        costViolation: record.costViolation,
      });
      return;
    }
    if (command === "audit") {
      const html = await readFile(args.html, "utf8");
      const workspace = assertWorkspaceOutsideRepo(args.workspace);
      const report = await auditStages({
        html,
        repairCounts: null,
        workspaceDir: workspace,
        chromeBin: args["chrome-bin"],
      });
      printRecord("audit", report);
      return;
    }
    console.error(
      "usage: runner.mjs <verify-identity|freeze|preflight|attempt|audit> [--manifest ...] [--attempt B01] [--workspace ...] [--dashboard-plan ...] [--dashboard-remaining-neurons ...] [--dashboard-checked-at ...] [--chrome-bin ...] [--html ...] [--out ...]",
    );
    process.exitCode = 2;
  } catch (error) {
    if (
      error instanceof RunnerError ||
      error instanceof GuardError ||
      error instanceof IdentityError ||
      error instanceof HarnessError ||
      error instanceof LedgerError
    ) {
      console.error(`${error.name} [${error.code ?? ""}]: ${error.message}`);
    } else {
      console.error(`${error?.name ?? "Error"}: ${error?.message ?? error}`);
    }
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
