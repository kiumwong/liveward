import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const status = (value) =>
  ["success", "failure", "cancelled", "skipped"].includes(value) ? value : "not recorded";
const sha = (value) => (/^[0-9a-f]{40}$/.test(value ?? "") ? value : "unavailable");

// Only emit exact numeric TAP aggregates; never dump assertion diagnostics.
export function counts(log) {
  let current = null;
  let last = null;
  for (const line of log.split(/\r?\n/)) {
    const match = /^# (tests|pass|fail|skipped) (\d+)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (key === "tests") current = { tests: Number(value) };
    else if (current) current[key] = Number(value);
    if (current && ["tests", "pass", "fail", "skipped"].every((k) => Object.hasOwn(current, k))) {
      last = [current.tests, current.pass, current.fail, current.skipped];
      current = null;
    }
  }
  return last;
}

export function failures(log, publicTestSources = []) {
  const rows = [];
  for (const m of log.matchAll(/^not ok (\d+) - ([^\r\n]{1,180})$/gm)) {
    if (rows.length === 8) break;
    const title = m[2];
    // Only copy a simple title already present as a literal in public
    // repository test source. Unknown/dynamic data stays in the normal log.
    const safe =
      /^[A-Za-z0-9 .,():/_-]{1,120}$/.test(title) &&
      publicTestSources.some(
        (source) => source.includes('"' + title + '"') || source.includes("'" + title + "'"),
      );
    rows.push(safe ? `test #${m[1]}: ${title}` : `test #${m[1]} (see log)`);
  }
  return rows;
}

// Fixed labels, never arbitrary browser output or page content.
const browserSignals = [
  ["Studio landing", /PASS.*Creation landing/i],
  ["Account settings", /PASS.*V8 account settings entry/i],
  ["Create → edit → save → exact reopen", /PASS.*native landing consent.*exact reopen/i],
  ["Google auth", /PASS.*public Google sign-in Chromium/i],
  ["Photo upload / swap", /PASS.*curated photo swap.*own-photo upload/i],
  ["Photo project isolation", /PASS.*photo editor project isolation/i],
  ["Photo cancellation", /PASS.*photo editor Cancel\/new Add/i],
  ["Editor layout", /^Editor layout \d+x\d+ /],
  ["Inspiration picker", /PASS.*Inspire feature picker/i],
  ["Native editor isolation", /PASS.*actual Chromium HTTPS fetch and editor\/preview isolation/i],
  ["Publication core", /PASS.*local D1 publication core/i],
  ["Quota admission", /PASS.*local D1 admission across two runtimes/i],
];

export function buildSummary({
  env,
  tested,
  unit = "",
  browser = "",
  publicTestSources = [],
  publicScriptNames = [],
}) {
  const lines = [
    "## Liveward CI evidence",
    "",
    "Evidence only; required checks remain authoritative.",
    "",
    `- Tested checkout: \`${sha(tested)}\``,
    `- PR/push head: \`${sha(env.CI_HEAD)}\``,
    `- PR base/previous push: \`${sha(env.CI_BASE)}\``,
    "",
    "| Gate | Outcome |",
    "|---|---|",
  ];
  const gates = [
    ["Checkout", "CI_CHECKOUT"],
    ["Node", "CI_SETUP"],
    ["Install", "CI_INSTALL"],
    ["Formatting", "CI_FORMAT"],
    ["Lint", "CI_LINT"],
    ["Full check", "CI_UNIT"],
    ["Workerd/Chromium", "CI_BROWSER"],
  ];
  for (const [label, key] of gates) lines.push(`| ${label} | ${status(env[key])} |`);
  for (const [label, log] of [
    ["Full check", unit],
    ["Browser integration TAP block", browser],
  ]) {
    const c = counts(log);
    lines.push(
      "",
      c
        ? `- ${label}: ${c[0]} tests; ${c[1]} pass, ${c[2]} fail, ${c[3]} skip (last complete TAP block).`
        : `- ${label}: no complete TAP totals captured.`,
    );
    for (const row of failures(log, publicTestSources)) lines.push(`  - ${row}`);
  }
  if (env.CI_BROWSER === "failure") {
    const locations = new Set();
    for (const m of browser.matchAll(
      /^\s+at .*?\/scripts\/([A-Za-z0-9_-]+\.mjs):(\d{1,6}):\d+/gm,
    )) {
      if (locations.size === 4) break;
      if (publicScriptNames.includes(m[1])) locations.add(`scripts/${m[1]}:${m[2]}`);
    }
    for (const location of locations) lines.push(`- Browser failure location: ${location}`);
  }
  lines.push("", "### Native evidence observed (not a substitute for acceptance)");
  for (const [label, pattern] of browserSignals) {
    const matching = browser.split(/\r?\n/).filter((line) => pattern.test(line));
    if (matching.length) {
      const widths = [1440, 390, 320].filter((w) =>
        matching.some((line) => new RegExp(`\\b${w}(?:px|x\\d+)?\\b`).test(line)),
      );
      lines.push(
        `- ${label}: ${matching.length} observed line(s)${widths.length ? `; widths ${widths.join(", ")}` : ""}.`,
      );
    }
  }
  lines.push(
    "",
    "Absent evidence is unverified. Logs contain details; no raw diagnostic or customer content is copied.",
    "",
  );
  return lines.join("\n");
}

function readBounded(path) {
  try {
    return statSync(path).size <= 16 * 1024 * 1024 ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  let tested = "";
  try {
    tested = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    /* checkout unavailable */
  }
  const publicTestSources = readdirSync("tests")
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => readBounded(join("tests", name)));
  const dir = env.RUNNER_TEMP;
  const report = buildSummary({
    env,
    tested,
    unit: readBounded(join(dir, "liveward-unit.log")),
    browser: readBounded(join(dir, "liveward-browser.log")),
    publicTestSources,
    publicScriptNames: readdirSync("scripts"),
  });
  appendFileSync(env.GITHUB_STEP_SUMMARY, report);
  // Connector clients can extract this bounded block without reading raw logs
  // into a model. The GitHub run UI also renders the same report.
  console.log("LIVEWARD_CI_EVIDENCE_BEGIN");
  console.log(report);
  console.log("LIVEWARD_CI_EVIDENCE_END");
}
