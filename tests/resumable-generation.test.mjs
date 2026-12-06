import test from "node:test";
import assert from "node:assert/strict";
import { nextGenerationStep } from "../src/resumable-generation.mjs";

const now = 100;
const quota = {
  verified: true,
  validUntil: 200,
  dailyCeiling: 10000,
  availableNeurons: 1500,
  availableAttempts: 2,
};
const pending = (id, maxNeurons = 1000) => ({ id, maxNeurons, state: "pending" });
const complete = (id) => ({ ...pending(id), state: "complete", artifactId: "asset-" + id });
const job = (...steps) => ({ state: "active", steps });

test("checkpoint resumes only the first unfinished step", () => {
  const checkpoint = job(complete("plan"), complete("hero"), pending("menu", 2000));
  assert.deepEqual(nextGenerationStep(checkpoint, quota, now), {
    status: "paused_quota",
    stepId: "menu",
  });
  const restored = JSON.parse(JSON.stringify(checkpoint));
  assert.deepEqual(nextGenerationStep(restored, { ...quota, availableNeurons: 4000 }, now), {
    status: "reservation_required",
    stepId: "menu",
    maxNeurons: 2000,
  });
  assert.deepEqual(nextGenerationStep(job(complete("plan")), quota, now), {
    status: "ready_for_validation",
  });
});

test("quota evidence fails closed on unknown, stale or invalid values", () => {
  const j = job(pending("hero"));
  for (const q of [
    null,
    { ...quota, verified: false },
    { ...quota, validUntil: now },
    { ...quota, availableNeurons: -1 },
    { ...quota, availableNeurons: 10001 },
    { ...quota, availableAttempts: NaN },
  ])
    assert.equal(nextGenerationStep(j, q, now).status, "quota_unverified");
});

test("distinguishes impossible work and exhausted attempt allowance", () => {
  assert.equal(
    nextGenerationStep(job(pending("hero", 10001)), quota, now).status,
    "split_required",
  );
  assert.equal(
    nextGenerationStep(job(pending("hero")), { ...quota, availableAttempts: 0 }, now).status,
    "paused_quota",
  );
});

test("never automatically retries uncertain or running work", () => {
  for (const state of ["uncertain", "running"]) {
    const j = job(complete("plan"), { ...pending("hero"), state }, pending("menu"));
    assert.deepEqual(nextGenerationStep(j, quota, now), {
      status: "reconciliation_required",
      stepId: "hero",
    });
  }
});

test("rejects malformed or out-of-order checkpoint data", () => {
  for (const j of [
    job(),
    job(pending("hero"), pending("hero")),
    job(pending("hero"), complete("menu")),
    job(pending("hero", 0)),
    job({ ...complete("hero"), artifactId: "" }),
    job(pending("hero"), { ...pending("menu"), state: "running" }),
  ])
    assert.equal(nextGenerationStep(j, quota, now).status, "invalid_checkpoint");
});

test("cancelled and expired jobs never request reservations", () => {
  for (const state of ["cancelled", "expired"])
    assert.equal(nextGenerationStep({ ...job(pending("hero")), state }, quota, now).status, state);
});
