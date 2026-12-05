import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "../scripts/benchmark/manifest.mjs";
import { sha256Hex } from "../scripts/benchmark/environment.mjs";
import { freezeManifest } from "../scripts/benchmark/manifest.mjs";
import {
  assertWorkspaceOutsideRepo,
  checkDashboardFreshness,
  checkGuidedEvidence,
  estimateInputTokens,
  PROVIDER_INPUT_OVERHEAD_TOKENS,
  loadManifest,
  runAttempt,
  runPreflight,
  validateAdapterLimits,
} from "../scripts/benchmark/runner.mjs";
import { readReservations } from "../scripts/benchmark/ledger.mjs";
import { costBound } from "../scripts/benchmark/guards.mjs";
import {
  TOKEN,
  cloudflareIdentityRoutes,
  makeManifest,
  mockCloudflareFetch,
  testEnvironment,
  TEST_REGISTRY,
} from "./benchmark-helpers.mjs";

const VALID_HTML =
  "<!doctype html><html><head><title>Kinu</title></head><body><h1>Kinu</h1><p>Welcome.</p></body></html>";
const NOW = new Date("2026-12-04T10:00:00.000Z").getTime();
const DASHBOARD = {
  plan: "Free",
  remainingNeurons: 1000000,
  checkedAt: new Date(NOW).toISOString(),
};

function frozenManifest(overrides = {}) {
  return freezeManifest(makeManifest(overrides), TEST_REGISTRY);
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "liveward-bench-runner-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("loadManifest accepts a frozen manifest and refuses unfrozen or invalid ones", async (t) => {
  const dir = await tempDir(t);
  const frozen = frozenManifest();
  const frozenPath = join(dir, "frozen.json");
  await writeFile(frozenPath, JSON.stringify(frozen));
  // The test manifest uses the test registry (the real registry gains its
  // fourth model in #33); loadManifest accepts a registry for that reason.
  const loaded = await loadManifest(frozenPath, TEST_REGISTRY);
  assert.equal(loaded.runId, "pilot-test-001");
  const unfrozenPath = join(dir, "unfrozen.json");
  await writeFile(unfrozenPath, JSON.stringify(makeManifest()));
  await assert.rejects(() => loadManifest(unfrozenPath, TEST_REGISTRY), /must be frozen/);
  const badPath = join(dir, "bad.json");
  await writeFile(badPath, "{not json");
  await assert.rejects(() => loadManifest(badPath, TEST_REGISTRY), /cannot read manifest/);
  const invalidPath = join(dir, "invalid.json");
  await writeFile(invalidPath, JSON.stringify({ runId: "x" }));
  await assert.rejects(
    () => loadManifest(invalidPath, TEST_REGISTRY),
    (error) => error.code === "manifest_invalid",
  );
});

test("checkGuidedEvidence verifies the frozen hash and validates evidence", () => {
  const manifest = frozenManifest();
  const context = checkGuidedEvidence(manifest);
  assert.ok(Array.isArray(context) && context.length > 0);
  assert.equal(context[0].priority, "primary");
  const tampered = frozenManifest();
  tampered.referenceFixture.evidenceHash = "0".repeat(64);
  assert.throws(() => checkGuidedEvidence(tampered), /does not match the frozen evidence hash/);
  const empty = frozenManifest();
  empty.referenceFixture.evidence = [];
  empty.referenceFixture.evidenceHash = sha256Hex(canonicalJson([]));
  assert.throws(() => checkGuidedEvidence(empty), /nonempty reference evidence/);
});

test("checkDashboardFreshness requires a check within the last hour", () => {
  assert.equal(checkDashboardFreshness(new Date(NOW).toISOString(), NOW).ageMs, 0);
  assert.throws(
    () => checkDashboardFreshness(new Date(NOW - 61 * 60 * 1000).toISOString(), NOW),
    /older than 60 minutes/,
  );
  assert.throws(
    () => checkDashboardFreshness(new Date(NOW + 10 * 60 * 1000).toISOString(), NOW),
    /in the future/,
  );
  assert.throws(() => checkDashboardFreshness("not-a-date", NOW), /invalid/);
});

test("assertWorkspaceOutsideRepo refuses the repository tree", async (t) => {
  const dir = await tempDir(t);
  assert.equal(assertWorkspaceOutsideRepo(dir), dir);
  assert.throws(() => assertWorkspaceOutsideRepo(process.cwd()), /outside the repository/);
  assert.throws(
    () => assertWorkspaceOutsideRepo(join(process.cwd(), "sub")),
    /outside the repository/,
  );
});

test("runPreflight verifies identity, allowance and recomputed cost bounds", async () => {
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const preflight = await runPreflight({
    manifest,
    fetchImpl,
    token: TOKEN,
    dashboard: DASHBOARD,
    nowMs: NOW,
  });
  assert.equal(preflight.identity.accountId, manifest.accountId);
  assert.equal(preflight.allowance.remaining, 5);
  assert.equal(preflight.dashboard.plan, "Free");
  assert.equal(Object.keys(preflight.bounds).length, 4);
  assert.ok(preflight.bounds.qwen.maxNeurons > 0);
  assert.equal(JSON.stringify(preflight).includes(TOKEN), false);
});

test("runPreflight stops on insufficient allowance and tampered bounds", async () => {
  const manifest = frozenManifest();
  const full = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 8 }));
  await assert.rejects(
    () =>
      runPreflight({ manifest, fetchImpl: full, token: TOKEN, dashboard: DASHBOARD, nowMs: NOW }),
    /only 0 of 8 daily attempts remain/,
  );
  const tampered = frozenManifest();
  tampered.costBounds.qwen.maxNeurons += 1;
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  await assert.rejects(
    () =>
      runPreflight({
        manifest: tampered,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        nowMs: NOW,
      }),
    /does not match recomputed bound/,
  );
  const broke = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  await assert.rejects(
    () =>
      runPreflight({
        manifest,
        fetchImpl: broke,
        token: TOKEN,
        dashboard: { ...DASHBOARD, remainingNeurons: 1 },
        nowMs: NOW,
      }),
    /exceeds remaining free allowance/,
  );
});

test("runAttempt completes with a mocked provider and audit, recording the attempt", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: { runId: "r1" }, preview: { runId: "r2" } });
  const record = await runAttempt({
    manifest,
    attemptId: "B01",
    workspaceDir: dir,
    fetchImpl,
    token: TOKEN,
    dashboard: DASHBOARD,
    provider,
    auditFn,
    environmentFn: async () => testEnvironment(),
    nowMs: NOW,
  });
  assert.equal(record.status, "completed");
  assert.equal(record.modelId, TEST_REGISTRY.qwen.id);
  assert.equal(record.condition, "unguided");
  assert.equal(record.htmlSha256, sha256Hex(VALID_HTML));
  assert.equal(record.audit.repaired.runId, "r1");
  const saved = JSON.parse(
    await readFile(join(dir, manifest.runId, "attempts", "B01.json"), "utf8"),
  );
  assert.equal(saved.status, "completed");
  assert.equal(
    await readFile(join(dir, manifest.runId, "attempts", "B01.html"), "utf8"),
    VALID_HTML,
  );
  // No replacement: a second run of the same attempt is refused.
  await assert.rejects(
    () =>
      runAttempt({
        manifest,
        attemptId: "B01",
        workspaceDir: dir,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        provider,
        auditFn,
        environmentFn: async () => testEnvironment(),
        nowMs: NOW,
      }),
    /already recorded/,
  );
});

test("runAttempt records a failed attempt without retrying", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  let calls = 0;
  const provider = {
    run: async () => {
      calls += 1;
      const error = new Error("quota or rate limit reached");
      error.status = 429;
      throw error;
    },
  };
  const auditFn = async () => {
    throw new Error("audit must not run after a failed generation");
  };
  await assert.rejects(
    () =>
      runAttempt({
        manifest,
        attemptId: "B01",
        workspaceDir: dir,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        provider,
        auditFn,
        environmentFn: async () => testEnvironment(),
        nowMs: NOW,
      }),
    /quota or rate limit/,
  );
  assert.equal(calls, 1);
  const saved = JSON.parse(
    await readFile(join(dir, manifest.runId, "attempts", "B01.json"), "utf8"),
  );
  assert.equal(saved.status, "failed");
  assert.equal(saved.failure.code, "provider_limit");
});

test("runAttempt refuses live inference in CI but permits the mocked offline path", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const auditFn = async () => ({ repaired: {}, preview: {} });
  const env = async () => testEnvironment();
  const previousCi = process.env.CI;
  process.env.CI = "true";
  try {
    // Live path (no injected provider): refused in CI before any dispatch.
    await assert.rejects(
      () =>
        runAttempt({
          manifest,
          attemptId: "B01",
          workspaceDir: dir,
          fetchImpl,
          token: TOKEN,
          dashboard: DASHBOARD,
          auditFn,
          environmentFn: env,
          nowMs: NOW,
        }),
      /not permitted in CI/,
    );
    // Mocked path (injected provider): permitted in CI, completes offline.
    const provider = { run: async () => ({ response: VALID_HTML }) };
    const record = await runAttempt({
      manifest,
      attemptId: "B01",
      workspaceDir: dir,
      fetchImpl,
      token: TOKEN,
      dashboard: DASHBOARD,
      provider,
      auditFn,
      environmentFn: env,
      nowMs: NOW,
    });
    assert.equal(record.status, "completed");
    assert.equal(record.costReconciliation.withinBound, true);
    // The mocked path still enforces the environment check in CI.
    await assert.rejects(
      () =>
        runAttempt({
          manifest,
          attemptId: "B02",
          workspaceDir: dir,
          fetchImpl,
          token: TOKEN,
          dashboard: DASHBOARD,
          provider,
          auditFn,
          environmentFn: async () => testEnvironment({ commit: "different-commit" }),
          nowMs: NOW,
        }),
      /environment changed/,
    );
  } finally {
    if (previousCi === undefined) delete process.env.CI;
    else process.env.CI = previousCi;
  }
});

test("runAttempt requires frozen guided evidence for guided attempts", async (t) => {
  const dir = await tempDir(t);
  // Freeze AFTER emptying the evidence, so the manifest is frozen but
  // carries no evidence for the guided attempt.
  const base = makeManifest();
  base.referenceFixture.evidence = [];
  base.referenceFixture.evidenceHash = sha256Hex(canonicalJson([]));
  const manifest = freezeManifest(base, TEST_REGISTRY);
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  await assert.rejects(
    () =>
      runAttempt({
        manifest,
        attemptId: "B02",
        workspaceDir: dir,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        provider,
        auditFn,
        environmentFn: async () => testEnvironment(),
        nowMs: NOW,
      }),
    /nonempty reference evidence/,
  );
});

test("validateAdapterLimits refuses an adapter cap above the bound output cap", async () => {
  const manifest = frozenManifest();
  // The adapter would send 8192 tokens for qwen while the bound allows 6144.
  manifest.models[0].settings.maxTokens = 8192;
  await assert.rejects(
    () =>
      runPreflight({
        manifest,
        fetchImpl: mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 })),
        token: TOKEN,
        dashboard: DASHBOARD,
        nowMs: NOW,
      }),
    /adapter output cap/,
  );
  assert.throws(() => validateAdapterLimits(manifest), /adapter output cap/);
});

test("validateAdapterLimits refuses assembled inputs over the input bound", async () => {
  const manifest = frozenManifest();
  // A long prompt pushes the conservative input estimate over the 16000-token bound.
  manifest.prompt = "Create a website. " + "x".repeat(20000);
  assert.ok(estimateInputTokens([{ role: "user", content: manifest.prompt }]) > 16000);
  assert.throws(() => validateAdapterLimits(manifest), /input_exceeds_bound|assembled input/);
});

test("validateAdapterLimits refuses a bound that omits the reasoning allowance", async () => {
  const base = makeManifest();
  // gptoss carries a 500-token reasoning allowance, but the frozen bound
  // was computed as if it were 0: the recompute must catch the mismatch.
  const withoutReasoning = costBound({
    modelKey: "gptoss",
    maxInputTokens: 16000,
    maxOutputTokens: 8192,
    maxReasoningTokens: 0,
    rates: {
      inputNeuronsPerToken: 0.5,
      outputNeuronsPerToken: 1,
      source: "https://example.com/pricing",
      checkedAt: "2026-12-04T00:00:00.000Z",
    },
  });
  base.costBounds.gptoss.maxReasoningTokens = 500;
  base.costBounds.gptoss.maxNeurons = withoutReasoning.maxNeurons;
  const manifest = freezeManifest(base, TEST_REGISTRY);
  assert.throws(() => validateAdapterLimits(manifest), /does not match recomputed bound/);
  await assert.rejects(
    () =>
      runPreflight({
        manifest,
        fetchImpl: mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 })),
        token: TOKEN,
        dashboard: DASHBOARD,
        nowMs: NOW,
      }),
    /does not match recomputed bound/,
  );
});

test("validateAdapterLimits returns the validated limits for a fitting manifest", () => {
  const limits = validateAdapterLimits(frozenManifest());
  assert.equal(limits.qwen.adapterMaxTokens, 6144);
  assert.equal(limits.qwen.maxOutputTokens, 6144);
  assert.equal(limits.qwen.maxReasoningTokens, 0);
  assert.ok(limits.qwen.estimatedInputTokensGuided >= limits.qwen.estimatedInputTokensUnguided);
  assert.ok(
    limits.qwen.estimatedInputTokensGuided + PROVIDER_INPUT_OVERHEAD_TOKENS <=
      limits.qwen.maxInputTokens,
  );
});

test("runAttempt reconciles actual usage against the bound and flags an overrun", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  // The mock provider reports usage above the frozen bound.
  const provider = {
    run: async () => ({
      response: VALID_HTML,
      usage: { prompt_tokens: 99999, completion_tokens: 99999, neurons: 999999 },
    }),
  };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  const record = await runAttempt({
    manifest,
    attemptId: "B01",
    workspaceDir: dir,
    fetchImpl,
    token: TOKEN,
    dashboard: DASHBOARD,
    provider,
    auditFn,
    environmentFn: async () => testEnvironment(),
    nowMs: NOW,
  });
  assert.equal(record.status, "completed");
  assert.equal(record.costReconciliation.withinBound, false);
  assert.equal(record.costViolation.code, "cost_overrun");
  assert.equal(record.costReconciliation.neurons, 999999);
  const reservations = await readReservations({ workspaceDir: dir, runId: manifest.runId });
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].state, "completed");
  assert.equal(reservations[0].actualNeurons, 999999);
});

test("runAttempt reserves atomically: concurrent starts for one attempt, one wins", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  const env = async () => testEnvironment();
  const attempt = () =>
    runAttempt({
      manifest,
      attemptId: "B01",
      workspaceDir: dir,
      fetchImpl,
      token: TOKEN,
      dashboard: DASHBOARD,
      provider,
      auditFn,
      environmentFn: env,
      nowMs: NOW,
    });
  const results = await Promise.allSettled([attempt(), attempt()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  const reason = results.find((r) => r.status === "rejected").reason;
  assert.match(reason.message, /already recorded|already has a reservation/);
  const reservations = await readReservations({ workspaceDir: dir, runId: manifest.runId });
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].attemptId, "B01");
});

test("runAttempt refuses a second distinct attempt when the allowance is exhausted", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 7 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  const env = async () => testEnvironment();
  const first = await runAttempt({
    manifest,
    attemptId: "B01",
    workspaceDir: dir,
    fetchImpl,
    token: TOKEN,
    dashboard: DASHBOARD,
    provider,
    auditFn,
    environmentFn: env,
    nowMs: NOW,
  });
  assert.equal(first.status, "completed");
  // D1 says 7 used of 8; the ledger holds B01, so nothing remains.
  await assert.rejects(
    () =>
      runAttempt({
        manifest,
        attemptId: "B02",
        workspaceDir: dir,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        provider,
        auditFn,
        environmentFn: env,
        nowMs: NOW,
      }),
    /daily attempts remain/,
  );
});

test("serialized input estimation covers dense code, Unicode and JSON framing", () => {
  const messages = [{ role: "user", content: '漢字🦊\\n{"x":"y"}'.repeat(50) }];
  assert.equal(
    estimateInputTokens(messages),
    new TextEncoder().encode(JSON.stringify(messages)).byteLength,
  );
  assert.ok(estimateInputTokens(messages) > messages[0].content.length);
  assert.throws(() => estimateInputTokens([{ role: "user", content: [] }]), /string roles/);
  assert.throws(() => estimateInputTokens([]), /string roles/);
});

test("runPreflight refuses a paid or unknown plan before dispatch", async () => {
  for (const plan of ["Paid", "unknown", ""]) {
    await assert.rejects(
      () =>
        runPreflight({
          manifest: frozenManifest(),
          fetchImpl: mockCloudflareFetch(cloudflareIdentityRoutes()),
          token: TOKEN,
          dashboard: { ...DASHBOARD, plan },
          nowMs: NOW,
        }),
      /verified Workers Free plan/,
    );
  }
});
