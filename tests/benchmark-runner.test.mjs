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
  boundInputTokens,
  TEMPLATE_INPUT_ALLOWANCE_BYTES,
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
    assert.equal(record.costReconciliation.withinBound, null);
    assert.equal(record.costReconciliation.usageMissing, true);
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
  // A long prompt pushes the byte-length input bound over the 16000-token bound.
  manifest.prompt = "Create a website. " + "x".repeat(20000);
  assert.ok(boundInputTokens([{ role: "user", content: manifest.prompt }]) > 16000);
  assert.throws(() => validateAdapterLimits(manifest), /input_exceeds_bound|assembled input/);
});

test("boundInputTokens cannot undercount dense content the chars/3 estimate misses", () => {
  // Dense JSON/code: a token can be a single character, so chars/3
  // undercounts. The byte-length bound is a proven upper bound (every
  // token is at least one UTF-8 byte), so a manifest whose input bound
  // sits between the two values is refused by the bound and would have
  // been accepted by the old estimate.
  const dense = [
    { role: "user", content: JSON.stringify({ data: "x".repeat(5000), items: [1, 2, 3] }) },
  ];
  const charsPerThree = Math.ceil(dense[0].content.length / 3) + 8;
  const bound = boundInputTokens(dense);
  assert.ok(bound > charsPerThree, `bound ${bound} must exceed chars/3 ${charsPerThree}`);
  const manifest = frozenManifest();
  // Set every model's input bound between the old estimate and the true bound.
  for (const key of Object.keys(manifest.costBounds)) {
    manifest.costBounds[key].maxInputTokens = charsPerThree + 100;
  }
  // The dense prompt alone exceeds the (too-small) input bound.
  manifest.prompt = dense[0].content;
  assert.throws(
    () => validateAdapterLimits(manifest),
    (error) => error.code === "input_exceeds_bound",
  );
});

test("validateManifest refuses a reasoning allowance that does not match the registry", () => {
  // The registry declares gptoss a reasoning model with maxReasoningTokens
  // 8192 (inside the 8192 output cap). A bound that records 0 understates
  // the charge and is refused at freeze time — the recompute alone cannot
  // catch it, because reasoning inside the cap does not change maxNeurons.
  const base = makeManifest();
  base.costBounds.gptoss.maxReasoningTokens = 0;
  assert.throws(() => freezeManifest(base, TEST_REGISTRY), /does not match the reviewed registry/);
  const zeroForNonReasoning = makeManifest();
  zeroForNonReasoning.costBounds.qwen.maxReasoningTokens = 100;
  assert.throws(
    () => freezeManifest(zeroForNonReasoning, TEST_REGISTRY),
    /does not match the reviewed registry/,
  );
});

test("validateAdapterLimits refuses a tampered frozen cost bound", async () => {
  const tampered = frozenManifest();
  tampered.costBounds.qwen.maxNeurons += 1;
  assert.throws(() => validateAdapterLimits(tampered), /does not match recomputed bound/);
  await assert.rejects(
    () =>
      runPreflight({
        manifest: tampered,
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
  assert.equal(limits.gemma.maxReasoningTokens, 8192);
  assert.ok(limits.qwen.boundedInputTokensGuided >= limits.qwen.boundedInputTokensUnguided);
  assert.ok(limits.qwen.boundedInputTokensGuided + 64 <= limits.qwen.maxInputTokens);
});

test("validateAdapterLimits refuses assembled inputs that exceed the context window", () => {
  // A manifest whose frozen caps exceed the window is refused at freeze
  // time: raising the input bound so in + out exceeds qwen's 32,768-token
  // window trips the fit check.
  const base = makeManifest();
  base.costBounds.qwen.maxInputTokens = 30000;
  base.costBounds.qwen.maxNeurons = costBound({
    modelKey: "qwen",
    maxInputTokens: 30000,
    maxOutputTokens: 6144,
    maxReasoningTokens: 0,
    rates: {
      inputNeuronsPerToken: 0.5,
      outputNeuronsPerToken: 1,
      source: "https://example.com/pricing",
      checkedAt: "2026-12-04T00:00:00.000Z",
    },
  }).maxNeurons;
  assert.throws(() => freezeManifest(base, TEST_REGISTRY), /exceed the context window/);
  // And a manifest that passes freeze but whose assembled inputs exceed a
  // window narrowed after freezing is refused at preflight.
  const frozen = frozenManifest();
  frozen.models[0].contextWindow = 5000;
  assert.throws(() => validateAdapterLimits(frozen), /exceeds the context window/);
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

test("runAttempt refuses a deferred model without substituting it", async (t) => {
  const dir = await tempDir(t);
  // The real Qwen 3.8 id (deferred from production) with status deferred:
  // the manifest freezes (the id resolves through the deferred-evidence
  // table) but the attempt cannot run.
  const base = makeManifest();
  base.models[2].id = "@cf/qwen/qwen3.8-27b";
  base.models[2].status = "deferred";
  base.costBounds.qwen38.inputNeuronsPerToken = 0.040909;
  base.costBounds.qwen38.outputNeuronsPerToken = 0.290909;
  base.costBounds.qwen38.maxNeurons = costBound({
    modelKey: "qwen38",
    maxInputTokens: 4000,
    maxOutputTokens: 8192,
    maxReasoningTokens: 8192,
    rates: {
      inputNeuronsPerToken: 0.040909,
      outputNeuronsPerToken: 0.290909,
      source: "https://example.com/pricing",
      checkedAt: "2026-12-04T00:00:00.000Z",
    },
  }).maxNeurons;
  const manifest = freezeManifest(base, TEST_REGISTRY);
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  await assert.rejects(
    () =>
      runAttempt({
        manifest,
        attemptId: "B05",
        workspaceDir: dir,
        fetchImpl,
        token: TOKEN,
        dashboard: DASHBOARD,
        provider,
        auditFn,
        environmentFn: async () => testEnvironment(),
        nowMs: NOW,
      }),
    /deferred/,
  );
  // A deferred id with status "supported" cannot freeze at all.
  const wrongStatus = makeManifest();
  wrongStatus.models[2].id = "@cf/qwen/qwen3.8-27b";
  wrongStatus.models[2].status = "supported";
  assert.throws(() => freezeManifest(wrongStatus, TEST_REGISTRY), /requires deferred/);
});

test("runAttempt re-reads today's app usage immediately before reserving", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  // The D1 count changes between preflight (3 used, allowance remains)
  // and the reserve-time re-read (8 used, allowance exhausted): the
  // reservation must use the fresh value and refuse.
  let d1Calls = 0;
  const fetchImpl = mockCloudflareFetch({
    ...cloudflareIdentityRoutes({ quotaToday: 3 }),
    "/d1/database/": {
      status: 200,
      body: () => {
        d1Calls += 1;
        const count = d1Calls === 1 ? 3 : 8;
        return {
          success: true,
          result: [{ results: [{ day: "2026-12-04", count }], success: true }],
        };
      },
    },
  });
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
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
    /daily attempts remain/,
  );
  assert.equal(d1Calls, 2, "preflight read plus the reserve-time re-read");
});

test("runAttempt records within-bound usage when the provider reports it", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = {
    run: async () => ({
      response: VALID_HTML,
      usage: { prompt_tokens: 100, completion_tokens: 100, neurons: 500 },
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
  assert.equal(record.costReconciliation.withinBound, true);
  assert.equal(record.costReconciliation.usageMissing, false);
  assert.equal(record.costViolation, null);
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

test("boundInputTokens covers dense code, Unicode and JSON framing", () => {
  const messages = [{ role: "user", content: '漢字🦊\n{"x":"y"}'.repeat(50) }];
  assert.equal(
    boundInputTokens(messages),
    new TextEncoder().encode(JSON.stringify(messages)).byteLength + TEMPLATE_INPUT_ALLOWANCE_BYTES,
  );
  assert.ok(boundInputTokens(messages) > messages[0].content.length);
  assert.throws(() => boundInputTokens([{ role: "user", content: [] }]), /string roles/);
  assert.throws(() => boundInputTokens([]), /string roles/);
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
      /operator-confirmed Workers Free plan/,
    );
  }
});
