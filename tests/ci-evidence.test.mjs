import test from "node:test";
import assert from "node:assert/strict";
import { counts, failures, buildSummary } from "../scripts/ci-evidence.mjs";

const aggregate = (total, pass, fail, skip) =>
  `# tests ${total}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled 0\n# skipped ${skip}\n# todo 0\n`;

test("evidence reports latest complete TAP block and observed fixed labels", () => {
  const unit = aggregate(2112, 2090, 0, 22);
  const browser =
    "PASS V8 account settings entry, keyboard focus and unchanged brief at 1440\nPASS V8 account settings entry at 390\n" +
    aggregate(39, 39, 0, 0);
  const sha = "a".repeat(40);
  const result = buildSummary({
    env: { CI_HEAD: sha, CI_BASE: "b".repeat(40), CI_UNIT: "success", CI_BROWSER: "success" },
    tested: "c".repeat(40),
    unit,
    browser,
  });
  assert.match(result, /2112 tests; 2090 pass, 0 fail, 22 skip/);
  assert.match(result, /39 tests; 39 pass, 0 fail, 0 skip/);
  assert.match(result, /Account settings: 2 observed line\(s\); widths 1440, 390/);
  assert.match(result, /Workerd\/Chromium \| success/);
  assert.deepEqual(counts(unit + browser), [39, 39, 0, 0]);
});

test("failure / partial stages cannot masquerade as a pass", () => {
  const unit =
    "not ok 12 - known public title\nnot ok 13 - private@example.test\n" + aggregate(3, 1, 2, 0);
  const result = buildSummary({
    env: { CI_UNIT: "failure", CI_BROWSER: "skipped", CI_HEAD: "invalid" },
    unit,
    browser: "# tests 100\n",
    publicTestSources: ['test("known public title", () => {})'],
  });
  assert.match(result, /Full check \| failure/);
  assert.match(result, /Workerd\/Chromium \| skipped/);
  assert.match(result, /test #12: known public title/);
  assert.match(result, /test #13 \(see log\)/);
  assert.doesNotMatch(result, /private@example/);
  assert.match(result, /no complete TAP totals captured/);
  assert.doesNotMatch(result, /invalid/);
  assert.equal(counts("# tests 100\n"), null);
});

test("bounded failure names never copy dynamic diagnostics", () => {
  const log = Array.from({ length: 100 }, (_, i) => `not ok ${i + 1} - secret text\n`).join("");
  const rows = failures(log);
  assert.equal(rows.length, 8);
  assert.ok(rows.every((row) => !row.includes("secret")));
});

test("browser failure summary locates public scripts, not assertion data or host paths", () => {
  const result = buildSummary({
    env: { CI_BROWSER: "failure" },
    browser:
      "AssertionError: secret actual data\n    at file:///home/runner/work/liveward/liveward/scripts/browser-lw-library.mjs:205:12 {",
    publicScriptNames: ["browser-lw-library.mjs"],
  });
  assert.match(result, /Browser failure location: scripts\/browser-lw-library.mjs:205/);
  assert.doesNotMatch(result, /secret actual|home\/runner/);
});
