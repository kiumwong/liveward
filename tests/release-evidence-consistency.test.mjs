import assert from "node:assert/strict";
import test from "node:test";

// #94/#95 offline contract: a single-serving-build read, not release approval.
// Evidence is already supplied by the caller. This does not poll or write.
function releaseEvidence({ control, mapping, registry, asOf, maxAgeMs }) {
  const noClaim = (status, reason) => ({ status, reason, serving: null });
  const timestamp = (v) => Number.isSafeInteger(v) && v >= 0;
  const known = (v) => typeof v === "string" && v.trim().length > 0;
  const exactCommit = (v) => typeof v === "string" && /^[0-9a-f]{40}$/.test(v);
  if (!timestamp(asOf) || !timestamp(maxAgeMs))
    return noClaim("unknown", "observation-window-missing");
  if (
    !known(control?.deploymentId) ||
    !known(control?.workerVersion) ||
    !timestamp(control?.deployedAt) ||
    !timestamp(control?.observedAt) ||
    control.traffic !== 100
  )
    return noClaim("unknown", "single-serving-build-unproven");
  if (control.deployedAt > control.observedAt || control.observedAt > asOf)
    return noClaim("contradictory", "control-time-order");
  if (asOf - control.observedAt > maxAgeMs) return noClaim("stale", "control-observation-expired");
  if (
    !known(mapping?.buildId) ||
    !known(mapping?.workerVersion) ||
    !exactCommit(mapping?.commit) ||
    mapping?.outcome !== "success"
  )
    return noClaim("unknown", "successful-build-mapping-missing");
  if (control.workerVersion !== mapping.workerVersion)
    return noClaim("contradictory", "build-worker-mismatch");
  if (
    !known(registry?.deploymentId) ||
    !known(registry?.workerVersion) ||
    !exactCommit(registry?.commit) ||
    !timestamp(registry?.verifiedAt)
  )
    return noClaim("unknown", "registry-evidence-missing");
  if (registry.verifiedAt > asOf) return noClaim("contradictory", "registry-time-order");
  if (registry.verifiedAt < control.deployedAt || asOf - registry.verifiedAt > maxAgeMs)
    return noClaim("stale", "registry-observation-expired");
  if (
    registry.deploymentId !== control.deploymentId ||
    registry.workerVersion !== control.workerVersion ||
    registry.commit !== mapping.commit
  )
    return noClaim("contradictory", "registry-build-mismatch");
  return {
    status: "verified",
    serving: {
      deploymentId: control.deploymentId,
      workerVersion: control.workerVersion,
      commit: mapping.commit,
    },
  };
}

const commit = "a".repeat(40);
const baseline = {
  control: {
    deploymentId: "synthetic-deploy",
    workerVersion: "synthetic-worker",
    traffic: 100,
    deployedAt: 100,
    observedAt: 150,
  },
  mapping: {
    buildId: "synthetic-build",
    workerVersion: "synthetic-worker",
    commit,
    outcome: "success",
  },
  registry: {
    deploymentId: "synthetic-deploy",
    workerVersion: "synthetic-worker",
    commit,
    verifiedAt: 145,
  },
  asOf: 160,
  maxAgeMs: 30, // Test input, not a policy threshold.
};
const read = (overrides) => releaseEvidence({ ...baseline, ...overrides });

test("matched current control, successful build and registry evidence proves source identity only", () => {
  assert.deepEqual(read(), {
    status: "verified",
    serving: { deploymentId: "synthetic-deploy", workerVersion: "synthetic-worker", commit },
  });
});

test("healthy SemVer and historical build evidence cannot identify an unmapped serving build", () => {
  const health = { status: 200, version: "0.5.8" };
  for (const overrides of [
    { mapping: undefined, health },
    { mapping: { ...baseline.mapping, outcome: "failed" }, health },
    { control: { ...baseline.control, traffic: 55 }, health },
  ]) {
    assert.equal(read(overrides).status, "unknown");
    assert.equal(read(overrides).serving, null);
  }
});

test("expired observations and verified registry records predating deployment remain stale", () => {
  assert.equal(read({ asOf: 190 }).status, "stale");
  assert.equal(read({ registry: { ...baseline.registry, verifiedAt: 90 } }).status, "stale");
});

test("fresh conflicting release evidence cannot produce a serving claim", () => {
  for (const overrides of [
    { mapping: { ...baseline.mapping, workerVersion: "other" } },
    { registry: { ...baseline.registry, commit: "b".repeat(40) } },
    { registry: { ...baseline.registry, deploymentId: "other" } },
    { control: { ...baseline.control, observedAt: 170 } },
  ]) {
    assert.equal(read(overrides).status, "contradictory");
    assert.equal(read(overrides).serving, null);
  }
});
