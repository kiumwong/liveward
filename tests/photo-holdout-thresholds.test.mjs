import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePhotoHoldoutThresholds } from "../scripts/photo-holdout-thresholds.mjs";

function side(ordinary, multilingual, falseMatches) {
  return {
    business: { correct: ordinary, total: 48 },
    multilingual: { correct: multilingual, total: 24 },
    supported: { correct: ordinary + multilingual, total: 72 },
    unsupported: { falseMatches, correctAbstentions: 24 - falseMatches, total: 24 },
  };
}

function report(baselineAbsolute, candidateAbsolute) {
  return {
    setId: "dot-candidate-dec19-a",
    baselineDetectorMode: "legacy",
    candidateDetectorMode: "expanded",
    baselineAbsolute,
    candidateAbsolute,
  };
}

test("all relative gates and the inclusive ceiling open only independent review", () => {
  const result = evaluatePhotoHoldoutThresholds(report(side(36, 8, 2), side(36, 9, 2)));
  assert.deepEqual(result, {
    checks: {
      supportedImproved: true,
      multilingualImproved: true,
      ordinaryNotWorse: true,
      unsupportedNotWorse: true,
    },
    improvesOffline: true,
    withinFalseMatchCeiling: true,
    readyForIndependentSlotAndRightsReview: true,
  });
});

test("equal performance and individual relative regressions do not pass", () => {
  for (const [candidate, key] of [
    [side(36, 8, 2), "supportedImproved"],
    [side(37, 8, 2), "multilingualImproved"],
    [side(35, 10, 2), "ordinaryNotWorse"],
    [side(36, 9, 3), "unsupportedNotWorse"],
  ]) {
    const result = evaluatePhotoHoldoutThresholds(report(side(36, 8, 2), candidate));
    assert.equal(result.checks[key], false);
    assert.equal(result.readyForIndependentSlotAndRightsReview, false);
  }
  const belowCeilingButWorse = evaluatePhotoHoldoutThresholds(
    report(side(36, 8, 1), side(36, 9, 2)),
  );
  assert.equal(belowCeilingButWorse.withinFalseMatchCeiling, true);
  assert.equal(belowCeilingButWorse.readyForIndependentSlotAndRightsReview, false);
});

test("relative improvement cannot bypass the absolute ceiling", () => {
  const result = evaluatePhotoHoldoutThresholds(report(side(36, 8, 4), side(36, 9, 3)));
  assert.equal(result.improvesOffline, true);
  assert.equal(result.withinFalseMatchCeiling, false);
  assert.equal(result.readyForIndependentSlotAndRightsReview, false);
});

test("missing, inconsistent, and wrong-cohort values are rejected", () => {
  const valid = () => report(side(36, 8, 2), side(36, 9, 2));
  for (const alter of [
    (r) => delete r.candidateAbsolute.unsupported.falseMatches,
    (r) => (r.candidateAbsolute.unsupported.falseMatches = -1),
    (r) => (r.candidateAbsolute.unsupported.total = 23),
    (r) => (r.candidateAbsolute.supported.correct += 1),
    (r) => (r.candidateAbsolute.unsupported.correctAbstentions -= 1),
    (r) => (r.candidateAbsolute.business.correct = 49),
    (r) => (r.candidateDetectorMode = "legacy"),
    (r) => (r.setId = "unexpected"),
  ]) {
    const input = valid();
    alter(input);
    assert.throws(() => evaluatePhotoHoldoutThresholds(input), /photo holdout/);
  }
});
