// Offline, blinded evaluation protocol. No production detector or catalog changes.
import { createHash } from "node:crypto";
import { validateCorpus } from "./photo-intent-corpus.mjs";

const protocol = "liveward-photo-holdout-v1";
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const exact = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const read = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
const normalized = (brief) => brief.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const groups = ["business", "multilingual", "unsupported"];
const total = 96;
const expectedGroups = { business: 48, multilingual: 24, unsupported: 24 };
const detectorModes = ["legacy", "expanded"];
const hashKeys = [
  "developmentSha256",
  "briefsSha256",
  "labelsSha256",
  "detectorSha256",
  "catalogSha256",
];
const lockKeys = ["protocol", "setId", ...hashKeys, "detectorMode"];

function requireHash(bytes, expected, label) {
  if (!isHash(expected) || sha256(bytes) !== expected) throw Error(label + " hash mismatch");
}

function context({ lockBytes, developmentBytes, briefsBytes }) {
  const lock = read(lockBytes);
  if (
    !exact(lock, lockKeys) ||
    lock.protocol !== protocol ||
    typeof lock.setId !== "string" ||
    !/^[a-z0-9-]{1,64}$/.test(lock.setId) ||
    !hashKeys.every((key) => isHash(lock[key])) ||
    !detectorModes.includes(lock.detectorMode)
  )
    throw Error("Invalid holdout lock");
  requireHash(developmentBytes, lock.developmentSha256, "Development corpus");
  requireHash(briefsBytes, lock.briefsSha256, "Holdout briefs");
  const development = validateCorpus(read(developmentBytes));
  const seen = new Set(development.cases.map((row) => normalized(row.brief)));
  const data = read(briefsBytes);
  if (
    !exact(data, ["protocol", "setId", "cases"]) ||
    data.protocol !== protocol ||
    data.setId !== lock.setId ||
    !Array.isArray(data.cases) ||
    data.cases.length !== total
  )
    throw Error("Invalid holdout brief envelope");
  const ids = new Set();
  for (const row of data.cases) {
    if (
      !exact(row, ["id", "brief"]) ||
      typeof row.id !== "string" ||
      !/^h-[0-9]{3}$/.test(row.id) ||
      Number(row.id.slice(2)) < 1 ||
      Number(row.id.slice(2)) > total ||
      ids.has(row.id) ||
      typeof row.brief !== "string" ||
      !row.brief.isWellFormed() ||
      !row.brief.trim() ||
      row.brief.length > 4000 ||
      seen.has(normalized(row.brief))
    )
      throw Error("Invalid, duplicate or overlapping holdout brief");
    ids.add(row.id);
    seen.add(normalized(row.brief));
  }
  return {
    lock,
    lockSha256: sha256(lockBytes),
    cases: data.cases,
    ids,
    industries: development.industries,
  };
}

function validIndustry(value, industries) {
  return value === null || industries.has(value);
}

// Evaluate only after all commitments have been verified. The caller passes
// a trusted local detector function from the verified exact source bytes.
export async function predictHoldout({
  lockBytes,
  developmentBytes,
  briefsBytes,
  detectorBytes,
  catalogBytes,
  loadDetector,
}) {
  const c = context({ lockBytes, developmentBytes, briefsBytes });
  requireHash(detectorBytes, c.lock.detectorSha256, "Detector");
  requireHash(catalogBytes, c.lock.catalogSha256, "Catalog manifest");
  const detector = await loadDetector(detectorBytes);
  if (typeof detector !== "function") throw Error("Missing detector function");
  const predictions = c.cases.map(({ id, brief }) => {
    const actual = detector(brief, { expanded: c.lock.detectorMode === "expanded" });
    if (!validIndustry(actual, c.industries)) throw Error("Invalid detector result");
    return { id, actual };
  });
  return { protocol, setId: c.lock.setId, lockSha256: c.lockSha256, predictions };
}

function labelMap(bytes, c) {
  requireHash(bytes, c.lock.labelsSha256, "Holdout labels");
  const data = read(bytes);
  if (
    !exact(data, ["protocol", "setId", "cases"]) ||
    data.protocol !== protocol ||
    data.setId !== c.lock.setId ||
    !Array.isArray(data.cases) ||
    data.cases.length !== total
  )
    throw Error("Invalid holdout label envelope");
  const byId = new Map();
  const counts = Object.fromEntries(groups.map((group) => [group, 0]));
  const balance = new Map(
    [...c.industries].map((industry) => [industry, { business: 0, multilingual: 0 }]),
  );
  for (const row of data.cases) {
    if (
      !exact(row, ["id", "expected", "group"]) ||
      !c.ids.has(row.id) ||
      byId.has(row.id) ||
      !groups.includes(row.group) ||
      !validIndustry(row.expected, c.industries) ||
      (row.group === "unsupported") !== (row.expected === null)
    )
      throw Error("Invalid or duplicate holdout label");
    counts[row.group]++;
    if (row.expected !== null) balance.get(row.expected)[row.group]++;
    byId.set(row.id, row);
  }
  for (const group of groups) {
    if (counts[group] !== expectedGroups[group]) throw Error("Unexpected holdout group balance");
  }
  for (const count of balance.values()) {
    if (count.business !== 4 || count.multilingual !== 2)
      throw Error("Unexpected holdout industry balance");
  }
  return byId;
}

function summary(rows) {
  const count = (predicate) => rows.filter(predicate).length;
  const supported = count((x) => x.expected !== null);
  const unsupported = rows.length - supported;
  const correctPositive = count((x) => x.expected !== null && x.actual === x.expected);
  const wrongIndustry = count(
    (x) => x.expected !== null && x.actual !== null && x.actual !== x.expected,
  );
  const falsePositive = count((x) => x.expected === null && x.actual !== null);
  const missedPositive = count((x) => x.expected !== null && x.actual === null);
  const correctAbstention = count((x) => x.expected === null && x.actual === null);
  const wrongPositive = wrongIndustry + falsePositive;
  const ratio = (a, b) => (b ? a / b : null);
  return {
    total: rows.length,
    supported,
    unsupported,
    correctPositive,
    wrongIndustry,
    falsePositive,
    missedPositive,
    correctAbstention,
    accuracy: ratio(correctPositive + correctAbstention, rows.length),
    precision: ratio(correctPositive, correctPositive + wrongPositive),
    coverage: ratio(correctPositive, supported),
    unsupportedFalsePositiveRate: ratio(falsePositive, unsupported),
  };
}

// Predictions must be externally committed before labels are disclosed.
// This function verifies bytes, not reviewer independence or temporal order.
export function scoreHoldout({
  lockBytes,
  developmentBytes,
  briefsBytes,
  labelsBytes,
  predictionsBytes,
  committedPredictionsSha256,
}) {
  const c = context({ lockBytes, developmentBytes, briefsBytes });
  requireHash(predictionsBytes, committedPredictionsSha256, "Predictions");
  const labels = labelMap(labelsBytes, c);
  const data = read(predictionsBytes);
  if (
    !exact(data, ["protocol", "setId", "lockSha256", "predictions"]) ||
    data.protocol !== protocol ||
    data.setId !== c.lock.setId ||
    data.lockSha256 !== c.lockSha256 ||
    !Array.isArray(data.predictions) ||
    data.predictions.length !== total
  )
    throw Error("Invalid predictions envelope");
  const seen = new Set();
  const outcomes = data.predictions.map((row) => {
    if (
      !exact(row, ["id", "actual"]) ||
      !labels.has(row.id) ||
      seen.has(row.id) ||
      !validIndustry(row.actual, c.industries)
    )
      throw Error("Invalid or duplicate holdout prediction");
    seen.add(row.id);
    return { ...labels.get(row.id), actual: row.actual };
  });
  return {
    protocol,
    setId: c.lock.setId,
    lockSha256: c.lockSha256,
    predictionsSha256: committedPredictionsSha256,
    detectorMode: c.lock.detectorMode,
    ...summary(outcomes),
    byGroup: Object.fromEntries(
      groups.map((group) => [group, summary(outcomes.filter((x) => x.group === group))]),
    ),
    byIndustry: Object.fromEntries(
      [...c.industries].map((industry) => [
        industry,
        summary(outcomes.filter((x) => x.expected === industry)),
      ]),
    ),
    failures: outcomes.filter((x) => x.actual !== x.expected),
  };
}

// Optional private reporting input: this verifies the committed bytes, not
// when they were committed or who kept custody. Never return the locale map.
function summarizeUnsupportedLanguages(input, setId, labels, baseline, candidate) {
  if (!exact(input, ["mapBytes", "committedMapSha256"]) || !(input.mapBytes instanceof Uint8Array))
    throw Error("Invalid unsupported language input");
  requireHash(input.mapBytes, input.committedMapSha256, "Unsupported language map");
  let map;
  try {
    map = read(input.mapBytes);
  } catch {
    throw Error("Invalid unsupported language map");
  }
  const expected = new Set(
    labels.filter(({ group }) => group === "unsupported").map(({ id }) => id),
  );
  if (
    !exact(map, ["protocol", "setId", "cases"]) ||
    map.protocol !== "liveward-photo-unsupported-language-v1" ||
    map.setId !== setId ||
    !Array.isArray(map.cases) ||
    map.cases.length !== expected.size
  )
    throw Error("Invalid unsupported language map");
  const empty = () => ({ total: 0, baselineFalseMatches: 0, candidateFalseMatches: 0 });
  const report = { english: empty(), other: empty() };
  for (const row of map.cases) {
    if (
      !exact(row, ["id", "language"]) ||
      (row.language !== "english" && row.language !== "other") ||
      !expected.delete(row.id)
    )
      throw Error("Invalid or duplicate unsupported language row");
    const bucket = report[row.language];
    bucket.total++;
    if (baseline.get(row.id) !== null) bucket.baselineFalseMatches++;
    if (candidate.get(row.id) !== null) bucket.candidateFalseMatches++;
  }
  if (expected.size !== 0) throw Error("Missing unsupported language rows");
  return report;
}

export function compareHoldouts({
  developmentBytes,
  briefsBytes,
  labelsBytes,
  baseline,
  candidate,
  unsupportedLanguages,
}) {
  const shared = { developmentBytes, briefsBytes, labelsBytes };
  function side({ lockBytes, predictionsBytes, committedPredictionsSha256 }) {
    const score = scoreHoldout({
      ...shared,
      lockBytes,
      predictionsBytes,
      committedPredictionsSha256,
    });
    return {
      score,
      lock: read(lockBytes),
      actual: new Map(read(predictionsBytes).predictions.map(({ id, actual }) => [id, actual])),
    };
  }
  const a = side(baseline),
    b = side(candidate);
  if (a.score.detectorMode !== "legacy" || b.score.detectorMode !== "expanded")
    throw Error("Paired holdout requires a legacy baseline and expanded candidate");
  if (
    a.lock.detectorSha256 !== b.lock.detectorSha256 ||
    a.lock.catalogSha256 !== b.lock.catalogSha256
  )
    throw Error("Paired matcher-mode comparison requires the same detector and catalog");
  const make = () => ({ total: 0, wins: 0, losses: 0, unchanged: 0, changedPrediction: 0 });
  const total = make(),
    byGroup = Object.fromEntries(groups.map((g) => [g, make()])),
    byIndustry = Object.fromEntries(Object.keys(a.score.byIndustry).map((key) => [key, make()]));
  const labels = read(labelsBytes).cases;
  for (const { id, expected, group } of labels) {
    const before = a.actual.get(id),
      after = b.actual.get(id);
    const outcome =
      (before === expected) === (after === expected)
        ? "unchanged"
        : after === expected
          ? "wins"
          : "losses";
    const buckets = [total, byGroup[group]];
    if (expected !== null) buckets.push(byIndustry[expected]);
    for (const out of buckets) {
      out.total++;
      out[outcome]++;
      if (before !== after) out.changedPrediction++;
    }
  }
  // Return only predeclared group totals, never individual outcomes.
  const absolute = (score) => ({
    supported: { correct: score.correctPositive, total: score.supported },
    business: {
      correct: score.byGroup.business.correctPositive,
      total: score.byGroup.business.total,
    },
    multilingual: {
      correct: score.byGroup.multilingual.correctPositive,
      total: score.byGroup.multilingual.total,
    },
    unsupported: {
      falseMatches: score.falsePositive,
      correctAbstentions: score.correctAbstention,
      total: score.unsupported,
    },
  });
  return {
    setId: a.score.setId,
    baselineDetectorMode: a.score.detectorMode,
    candidateDetectorMode: b.score.detectorMode,
    detectorSha256: a.lock.detectorSha256,
    catalogSha256: a.lock.catalogSha256,
    baselineLockSha256: a.score.lockSha256,
    candidateLockSha256: b.score.lockSha256,
    baselinePredictionsSha256: a.score.predictionsSha256,
    candidatePredictionsSha256: b.score.predictionsSha256,
    total,
    byGroup,
    byIndustry,
    baselineAbsolute: absolute(a.score),
    candidateAbsolute: absolute(b.score),
    ...(unsupportedLanguages === undefined
      ? {}
      : {
          unsupportedByLanguage: summarizeUnsupportedLanguages(
            unsupportedLanguages,
            a.score.setId,
            labels,
            a.actual,
            b.actual,
          ),
        }),
  };
}
