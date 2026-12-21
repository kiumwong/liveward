// Aggregate-only, local blinded report. Custody and timing checks are external.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { compareHoldouts } from "./photo-intent-holdout.mjs";

const development = new URL("../fixtures/photo-intent-benchmark.json", import.meta.url);
const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const usage =
  "Usage: <briefs> <labels> <baseline-lock> <baseline-predictions> <baseline-digest> " +
  "<candidate-lock> <candidate-predictions> <candidate-digest> [<private-locale-map> <map-digest>]";

export async function runPairedHoldoutCli(args, { readBytes = readFile, stdout, stderr }) {
  if (
    ![8, 10].includes(args.length) ||
    args.some((value) => typeof value !== "string" || !value.length) ||
    !isDigest(args[4]) ||
    !isDigest(args[7]) ||
    (args.length === 10 && !isDigest(args[9]))
  ) {
    stderr(usage + "\n");
    return 1;
  }
  try {
    const [
      briefs,
      labels,
      baselineLock,
      baseline,
      baselineDigest,
      candidateLock,
      candidate,
      candidateDigest,
      localeMap,
      mapDigest,
    ] = args;
    const [
      developmentBytes,
      briefsBytes,
      labelsBytes,
      firstLock,
      firstPredictions,
      secondLock,
      secondPredictions,
      mapBytes,
    ] = await Promise.all([
      readBytes(development),
      readBytes(briefs),
      readBytes(labels),
      readBytes(baselineLock),
      readBytes(baseline),
      readBytes(candidateLock),
      readBytes(candidate),
      ...(localeMap === undefined ? [] : [readBytes(localeMap)]),
    ]);
    const r = compareHoldouts({
      developmentBytes,
      briefsBytes,
      labelsBytes,
      baseline: {
        lockBytes: firstLock,
        predictionsBytes: firstPredictions,
        committedPredictionsSha256: baselineDigest,
      },
      candidate: {
        lockBytes: secondLock,
        predictionsBytes: secondPredictions,
        committedPredictionsSha256: candidateDigest,
      },
      ...(localeMap === undefined
        ? {}
        : {
            unsupportedLanguages: { mapBytes, committedMapSha256: mapDigest },
          }),
    });
    // Explicit projection: never print a set ID, path, case record, or raw error.
    const output = {
      baselineDetectorMode: r.baselineDetectorMode,
      candidateDetectorMode: r.candidateDetectorMode,
      detectorSha256: r.detectorSha256,
      catalogSha256: r.catalogSha256,
      baselineLockSha256: r.baselineLockSha256,
      candidateLockSha256: r.candidateLockSha256,
      baselinePredictionsSha256: r.baselinePredictionsSha256,
      candidatePredictionsSha256: r.candidatePredictionsSha256,
      total: r.total,
      byGroup: r.byGroup,
      byIndustry: r.byIndustry,
      baselineAbsolute: r.baselineAbsolute,
      candidateAbsolute: r.candidateAbsolute,
      ...(localeMap === undefined
        ? {}
        : {
            unsupportedLanguageMapSha256: mapDigest,
            unsupportedByLanguage: r.unsupportedByLanguage,
          }),
    };
    stdout(JSON.stringify(output, null, 2) + "\n");
    return 0;
  } catch {
    stderr("Paired report failed: check inputs and independent commitments privately.\n");
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runPairedHoldoutCli(process.argv.slice(2), {
    stdout: (message) => process.stdout.write(message),
    stderr: (message) => process.stderr.write(message),
  });
}
