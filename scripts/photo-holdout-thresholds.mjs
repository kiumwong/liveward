// Decision rubric only. A passing report is not authorization to score sealed
// data, activate image matching, or skip independent slot and license review.
export function evaluatePhotoHoldoutThresholds(report) {
  if (
    report?.setId !== "dot-candidate-dec19-a" ||
    report.baselineDetectorMode !== "legacy" ||
    report.candidateDetectorMode !== "expanded"
  )
    throw Error("Unexpected photo holdout or matcher modes");

  function count(bucket, field, total) {
    const value = bucket?.[field];
    if (bucket?.total !== total || !Number.isInteger(value) || value < 0 || value > total)
      throw Error("Missing or invalid photo holdout count");
    return value;
  }

  function side(value) {
    const ordinary = count(value?.business, "correct", 48);
    const multilingual = count(value?.multilingual, "correct", 24);
    const supported = count(value?.supported, "correct", 72);
    const falseMatches = count(value?.unsupported, "falseMatches", 24);
    if (
      supported !== ordinary + multilingual ||
      count(value?.unsupported, "correctAbstentions", 24) + falseMatches !== 24
    )
      throw Error("Inconsistent photo holdout totals");
    return { ordinary, multilingual, supported, falseMatches };
  }

  const baseline = side(report.baselineAbsolute);
  const candidate = side(report.candidateAbsolute);
  const checks = {
    supportedImproved: candidate.supported > baseline.supported,
    multilingualImproved: candidate.multilingual > baseline.multilingual,
    ordinaryNotWorse: candidate.ordinary >= baseline.ordinary,
    unsupportedNotWorse: candidate.falseMatches <= baseline.falseMatches,
  };
  const improvesOffline = Object.values(checks).every(Boolean);
  const withinFalseMatchCeiling = candidate.falseMatches <= 2;
  return {
    checks,
    improvesOffline,
    withinFalseMatchCeiling,
    readyForIndependentSlotAndRightsReview: improvesOffline && withinFalseMatchCeiling,
  };
}
