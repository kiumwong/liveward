// Offline intent benchmark. Run against a local trusted checkout of the
// expanded detector; never calls inference, a photo provider or production.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const detectorPath = process.argv[2];
if (!detectorPath) throw Error("Usage: node scripts/audit-photo-intent.mjs <local detector.js>");
const { detectCuratedIndustry } = await import(pathToFileURL(resolve(detectorPath)).href);
if (typeof detectCuratedIndustry !== "function") throw Error("Missing detector function");
const { cases } = JSON.parse(
  await readFile(new URL("../fixtures/photo-intent-benchmark.json", import.meta.url), "utf8"),
);
const outcomes = cases.map(({ id, brief, expected, group }) => ({
  id,
  expected,
  group,
  actual: detectCuratedIndustry(brief, { expanded: true }),
}));
const count = (predicate) => outcomes.filter(predicate).length;
const supported = count((x) => x.expected !== null);
const unsupported = outcomes.length - supported;
const correctPositive = count((x) => x.expected !== null && x.actual === x.expected);
const wrongPositive = count((x) => x.actual !== null && x.actual !== x.expected);
const missedPositive = count((x) => x.expected !== null && x.actual === null);
const correctAbstention = count((x) => x.expected === null && x.actual === null);
const ratio = (a, b) => (b ? a / b : null);
console.log(
  JSON.stringify(
    {
      total: outcomes.length,
      supported,
      unsupported,
      correctPositive,
      wrongPositive,
      missedPositive,
      correctAbstention,
      accuracy: ratio(correctPositive + correctAbstention, outcomes.length),
      precision: ratio(correctPositive, correctPositive + wrongPositive),
      coverage: ratio(correctPositive, supported),
      failures: outcomes.filter((x) => x.actual !== x.expected),
    },
    null,
    2,
  ),
);
