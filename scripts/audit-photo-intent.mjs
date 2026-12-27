// Offline intent benchmark. Run against a local trusted checkout of the
// expanded detector; never calls inference, a photo provider or production.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateCorpus } from "./photo-intent-corpus.mjs";

const detectorPath = process.argv[2];
if (!detectorPath) throw Error("Usage: node scripts/audit-photo-intent.mjs <local detector.js>");
const { detectCuratedIndustry } = await import(pathToFileURL(resolve(detectorPath)).href);
if (typeof detectCuratedIndustry !== "function") throw Error("Missing detector function");
const corpus = JSON.parse(
  await readFile(new URL("../fixtures/photo-intent-benchmark.json", import.meta.url), "utf8"),
);
const { cases, groups, industries } = validateCorpus(corpus);
const outcomes = cases.map(({ id, brief, expected, group }) => {
  const actual = detectCuratedIndustry(brief, { expanded: true });
  if (actual !== null && !industries.has(actual)) {
    throw Error("Unexpected detector result for " + id);
  }
  return { id, expected, group, actual };
});
const ratio = (a, b) => (b ? a / b : null);
function summarize(rows) {
  const count = (predicate) => rows.filter(predicate).length;
  const supported = count((x) => x.expected !== null);
  const unsupported = rows.length - supported;
  const correctPositive = count((x) => x.expected !== null && x.actual === x.expected);
  const wrongIndustry = count(
    (x) => x.expected !== null && x.actual !== null && x.actual !== x.expected,
  );
  const falsePositive = count((x) => x.expected === null && x.actual !== null);
  const wrongPositive = wrongIndustry + falsePositive;
  const missedPositive = count((x) => x.expected !== null && x.actual === null);
  const correctAbstention = count((x) => x.expected === null && x.actual === null);
  return {
    total: rows.length,
    supported,
    unsupported,
    correctPositive,
    wrongPositive,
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
console.log(
  JSON.stringify(
    {
      ...summarize(outcomes),
      byGroup: Object.fromEntries(
        [...groups].map((group) => [
          group,
          summarize(outcomes.filter((result) => result.group === group)),
        ]),
      ),
      failures: outcomes.filter((x) => x.actual !== x.expected),
    },
    null,
    2,
  ),
);
