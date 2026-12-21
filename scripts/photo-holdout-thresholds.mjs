// Numeric rubric only. Passing does not establish independent custody,
// preregistered language coverage, prediction commitments, or slot and license review.
// It does not authorize scoring sealed data or activating image matching.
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
  let unsupportedLanguageTotalsConsistent = null;
  if (report.unsupportedByLanguage !== undefined) {
    const split = report.unsupportedByLanguage;
    const english = split?.english;
    const other = split?.other;
    if (
      !Number.isInteger(english?.total) ||
      !Number.isInteger(other?.total) ||
      english.total < 0 ||
      other.total < 0 ||
      english.total + other.total !== 24 ||
      count(english, "baselineFalseMatches", english.total) +
        count(other, "baselineFalseMatches", other.total) !==
        baseline.falseMatches ||
      count(english, "candidateFalseMatches", english.total) +
        count(other, "candidateFalseMatches", other.total) !==
        candidate.falseMatches
    )
      throw Error("Inconsistent photo holdout language totals");
    unsupportedLanguageTotalsConsistent = true;
  }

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
    unsupportedLanguageTotalsConsistent,
    passesNumericGateForIndependentSlotAndRightsReview: improvesOffline && withinFalseMatchCeiling,
  };
}
