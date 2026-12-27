// Run only with a trusted, standalone detector from a reviewed local checkout.
// No inference, upload, photo-provider requests or production configuration.
import { readFile } from "node:fs/promises";
import { predictHoldout, scoreHoldout } from "./photo-intent-holdout.mjs";

const [mode, ...args] = process.argv.slice(2);
if (!["predict", "score"].includes(mode) || args.length !== (mode === "predict" ? 4 : 5)) {
  throw Error(
    "Usage: predict <lock> <briefs> <detector> <catalog-manifest> OR score <lock> <briefs> <labels> <predictions> <committed-prediction-sha256>",
  );
}
const [lockBytes, briefsBytes, third, fourth] = await Promise.all(
  args.slice(0, 4).map((file) => readFile(file)),
);
const developmentBytes = await readFile(
  new URL("../fixtures/photo-intent-benchmark.json", import.meta.url),
);
const base = { lockBytes, briefsBytes, developmentBytes };
const result =
  mode === "predict"
    ? await predictHoldout({
        ...base,
        detectorBytes: third,
        catalogBytes: fourth,
        // Execute the exact verified bytes, not a path that could move after
        // checking. Relative imports unsupported; current detector is standalone.
        loadDetector: async (bytes) =>
          (await import("data:text/javascript;base64," + bytes.toString("base64")))
            .detectCuratedIndustry,
      })
    : scoreHoldout({
        ...base,
        labelsBytes: third,
        predictionsBytes: fourth,
        committedPredictionsSha256: args[4],
      });
console.log(JSON.stringify(result, null, 2));
