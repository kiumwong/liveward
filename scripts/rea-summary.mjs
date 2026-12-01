// Local bridge: import an already-produced REA 7 summary, never launch REA or the target.
import { readFile, stat } from "node:fs/promises";
import { importReaSummary } from "../src/references.mjs";
const path = process.argv[2];
if (!path) {
  console.error("Usage: node scripts/rea-summary.mjs /path/to/rea-summary.json");
  process.exitCode = 1;
} else {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 100000) throw Error("Use a summary JSON file under 100 KB.");
    const raw = JSON.parse(await readFile(path, "utf8"));
    const evidence = importReaSummary(raw);
    // Output a minimal REA-compatible summary for upload, with no local paths.
    console.log(
      JSON.stringify(
        {
          parent_operation: "analyze_javascript_application",
          summary: {
            root_artifact_sha256: evidence.digest,
            statistics: evidence.observations.counts,
          },
        },
        null,
        2,
      ),
    );
  } catch {
    console.error("Invalid or oversized REA summary; use the documented JavaScript summary view.");
    process.exitCode = 1;
  }
}
