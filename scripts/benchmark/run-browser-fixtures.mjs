// End-to-end browser test for the offline audit harness.
// Renders every synthetic fixture in the isolated namespace (sandboxed
// Chromium, no egress) at both viewports and verifies the expected finding
// is detected; the clean fixture must pass every check. This is the
// `npm run test:browser` gate for the harness.
//
// If the environment cannot provide the isolation stack (no namespace, no
// sandboxed Chrome), the harness BLOCKS and this script exits non-zero with
// the prerequisite diagnostic — it never silently passes. Use --probe for a
// diagnostic run that reports the block and exits 0.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditDocument } from "./harness.mjs";
import { FIXTURES } from "./fixtures.mjs";
import { VIEWPORTS } from "./manifest.mjs";

function parseArgs(argv) {
  const args = { probe: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--probe") args.probe = true;
    else if (argv[i] === "--chrome-bin") args.chromeBin = argv[++i];
    else if (argv[i] === "--workspace") args.workspace = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace = args.workspace ?? (await mkdtemp(join(tmpdir(), "liveward-bench-e2e-")));
  const chromeBin = args.chromeBin ?? process.env.CHROME_BIN ?? "google-chrome";
  const failures = [];
  const lines = [];
  for (const fixture of FIXTURES) {
    for (const viewport of VIEWPORTS) {
      let report;
      try {
        report = await auditDocument({
          html: fixture.html,
          stage: "repaired",
          repairCounts: null,
          chromeBin,
          workspaceDir: workspace,
          viewports: [viewport],
        });
      } catch (error) {
        if (args.probe) {
          console.log(
            `PROBE: harness blocked on fixture ${fixture.id} (${viewport.name}): ${error.code ?? error.name}: ${error.message}`,
          );
          return;
        }
        console.error(
          `FAIL: harness blocked on fixture ${fixture.id} (${viewport.name}): ${error.code ?? error.name}: ${error.message}`,
        );
        process.exitCode = 1;
        return;
      }
      const checks = report.viewports[0].checks;
      for (const [check, expected] of Object.entries(fixture.expected)) {
        const actual = checks[check]?.status;
        const ok = actual === expected;
        lines.push(
          `${ok ? "PASS" : "FAIL"} ${fixture.id} ${viewport.name} ${check}: expected ${expected}, got ${actual}`,
        );
        if (!ok) failures.push(`${fixture.id}/${viewport.name}/${check}`);
      }
      // The clean fixture must pass every check.
      if (fixture.id === "clean") {
        for (const [check, result] of Object.entries(checks)) {
          if (result.status !== "pass") {
            lines.push(`FAIL clean ${viewport.name} ${check}: expected pass, got ${result.status}`);
            failures.push(`clean/${viewport.name}/${check}`);
          }
        }
      }
    }
  }
  for (const line of lines) console.log(line);
  if (failures.length) {
    console.error(`FAIL: ${failures.length} fixture expectations not met: ${failures.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `PASS: harness detected every declared fixture finding (${FIXTURES.length} fixtures x ${VIEWPORTS.length} viewports) with isolated capture`,
  );
}

main();
