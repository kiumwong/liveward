import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDigest, ciState, clean, overlaps } from "../scripts/repo-digest.mjs";

const sha = "a".repeat(40);
const pr = (number, extra = {}) => ({
  number,
  title: `PR ${number}`,
  draft: true,
  sha,
  ci: { text: "CI success" },
  files: [],
  ...extra,
});

test("digest titles cannot mention users, link or inject markup", () => {
  const out = clean("Hi @dave <img src=x> [a](https://evil.test)\n# new `code`");
  assert.doesNotMatch(out, /[@<>[\]`\n]|https?:/);
  assert.equal(clean("x".repeat(500)).length, 90);
});

test("digest CI state uses the exact head and never guesses a pass", () => {
  const runs = [
    { head_sha: sha, status: "completed", conclusion: "failure" },
    { head_sha: sha, status: "completed", conclusion: "success" },
    { head_sha: "b", status: "in_progress", conclusion: null },
  ];
  assert.equal(ciState(sha, runs).text, "CI failure");
  assert.equal(ciState("b", runs).text, "CI running");
  assert.equal(ciState("c", runs).text, "CI not found");
});

test("digest reports failed steps, conflicts and overlapping files", () => {
  const active = [
    pr(1, { files: ["a.js", "b.js"], conflict: true }),
    pr(2, { files: ["a.js"], ci: { text: "CI failure", step: "Lint (ESLint)", job: 7 } }),
  ];
  assert.deepEqual(overlaps(active), [["a.js", [1, 2]]]);
  const out = buildDigest({
    repo: "o/r",
    now: new Date("2026-12-31T00:00:00Z"),
    active,
    stale: [3],
    issues: Array.from({ length: 50 }, (_, i) => ({ number: 100 + i, title: "t" })),
    merged: [{ number: 9, title: "done" }],
  });
  assert.match(out, /#1 PR 1 \(draft; CI success; has conflicts/);
  assert.match(out, /failed step: Lint \(ESLint\); job 7/);
  assert.match(out, /a\.js: #1, #2/);
  assert.match(out, /and 10 more/);
});

test("digest workflow stays free, least-privilege and off untrusted code", () => {
  const yml = readFileSync(
    new URL("../.github/workflows/repo-digest.yml", import.meta.url),
    "utf8",
  );
  assert.match(yml, /if: github\.event\.repository\.private == false/);
  assert.match(yml, /runs-on: ubuntu-latest/);
  assert.match(yml, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(yml, /secrets\.|contents: write|upload-artifact|actions\/cache/);
});
