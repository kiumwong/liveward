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
// Live inference is refused when CI=true. No retries: a failed attempt is
// recorded as failed and never replaced. No production writes: the runner
// never calls /api/publish, never writes to D1 (read-only quota SELECT
// only) and never touches the Worker.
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

export class RunnerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RunnerError";
    this.code = code;
  }
}

const DASHBOARD_FRESHNESS_MS = 60 * 60 * 1000;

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

export function assertWorkspaceOutsideRepo(workspaceDir) {
  const workspace = resolve(workspaceDir);
  const repo = resolve(process.cwd());
  if (workspace === repo || workspace.startsWith(repo + "/"))
    throw new RunnerError(
      "workspace_in_repo",
      "the benchmark workspace must be outside the repository (restricted local storage)",
    );
  return workspace;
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
  if (typeof dashboard.plan !== "string" || !dashboard.plan)
    throw new RunnerError("dashboard_unknown", "Cloudflare dashboard account plan is required");
  if (!Number.isFinite(dashboard.remainingNeurons) || dashboard.remainingNeurons < 0)
    throw new RunnerError("dashboard_unknown", "remaining free neuron allowance is unknown");
  const bounds = {};
  for (const model of manifest.models) {
    const frozenBound = manifest.costBounds[model.key];
    const recomputed = costBound({
      modelKey: model.key,
      maxInputTokens: frozenBound.maxInputTokens,
      maxOutputTokens: frozenBound.maxOutputTokens,
      rates: {
        inputNeuronsPerToken: frozenBound.inputNeuronsPerToken,
        outputNeuronsPerToken: frozenBound.outputNeuronsPerToken,
        source: frozenBound.rateSource,
        checkedAt: frozenBound.rateCheckedAt,
      },
    });
    if (recomputed.maxNeurons !== frozenBound.maxNeurons)
      throw new RunnerError(
        "cost_mismatch",
        `frozen cost bound for ${model.key} (${frozenBound.maxNeurons}) does not match recomputed bound (${recomputed.maxNeurons})`,
      );
    bounds[model.key] = enforceCostBound(recomputed, dashboard.remainingNeurons);
  }
  return {
    identity: {
      accountId: identity.accountId,
      accountName: identity.accountName,
      tokenFingerprint: identity.tokenFingerprint,
      verifiedAtUtc: identity.verifiedAtUtc,
    },
    allowance,
    dashboard: {
      plan: dashboard.plan,
      ...dashboardCheck,
      remainingNeurons: dashboard.remainingNeurons,
    },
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
  if (process.env.CI)
    throw new RunnerError("ci_inference", "live inference is not permitted in CI");
  if (!isFrozen(manifest))
    throw new RunnerError("manifest_not_frozen", "the manifest must be frozen");
  const workspace = assertWorkspaceOutsideRepo(workspaceDir);
  const attempt = manifest.attempts.find((entry) => entry.id === attemptId);
  if (!attempt)
    throw new RunnerError("attempt_unknown", `attempt ${attemptId} is not in the manifest`);
  const model = manifest.models.find((entry) => entry.key === attempt.modelKey);
  const { dir, recordPath, htmlPath } = attemptPaths(workspace, manifest.runId, attemptId);
  await mkdir(dir, { recursive: true });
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
  const references = attempt.condition === "guided" ? checkGuidedEvidence(manifest) : [];
  const modelSpec = {
    id: model.id,
    label: model.label ?? model.key,
    max: model.settings.maxTokens,
    style: model.settings.style ?? "code",
  };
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
    createdAtUtc: new Date(nowMs).toISOString(),
  };
  try {
    const activeProvider =
      provider ?? createWorkersAiProvider({ fetchImpl, token, accountId: manifest.accountId });
    const messages = generationMessages(manifest.prompt, null, modelSpec, references);
    const result = await generateText(activeProvider, modelSpec, messages);
    record.metrics = result.metrics;
    record.repairReport = result.quality;
    record.htmlSha256 = sha256Hex(result.html);
    record.htmlBytes = Buffer.byteLength(result.html, "utf8");
    await writeFile(htmlPath, result.html);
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
    await writeFile(recordPath, JSON.stringify(record, null, 2));
    throw error;
  }
  await writeFile(recordPath, JSON.stringify(record, null, 2));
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
      error instanceof HarnessError
    ) {
      console.error(`${error.name} [${error.code ?? ""}]: ${error.message}`);
    } else {
      console.error(`${error?.name ?? "Error"}: ${error?.message ?? error}`);
    }
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
