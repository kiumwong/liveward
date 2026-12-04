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
  loadManifest,
  runAttempt,
  runPreflight,
} from "../scripts/benchmark/runner.mjs";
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

test("runAttempt refuses live inference in CI and on environment change", async (t) => {
  const dir = await tempDir(t);
  const manifest = frozenManifest();
  const fetchImpl = mockCloudflareFetch(cloudflareIdentityRoutes({ quotaToday: 3 }));
  const provider = { run: async () => ({ response: VALID_HTML }) };
  const auditFn = async () => ({ repaired: {}, preview: {} });
  const env = async () => testEnvironment();
  const previousCi = process.env.CI;
  process.env.CI = "true";
  try {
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
          environmentFn: env,
          nowMs: NOW,
        }),
      /not permitted in CI/,
    );
  } finally {
    if (previousCi === undefined) delete process.env.CI;
    else process.env.CI = previousCi;
  }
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
        environmentFn: async () => testEnvironment({ commit: "different-commit" }),
        nowMs: NOW,
      }),
    /environment changed/,
  );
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
