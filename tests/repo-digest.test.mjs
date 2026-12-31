import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildDigest,
  ciState,
  clean,
  hasConflict,
  overlaps,
  publish,
} from "../scripts/repo-digest.mjs";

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

test("digest waits for GitHub's conflict check and never reports unknown as clean", async () => {
  const answers = (...states) => {
    return async () => (states.length > 1 ? states.shift() : states[0]);
  };
  const noWait = async () => {};
  assert.equal(await hasConflict(answers("unknown", "unknown", "dirty"), noWait), true);
  assert.equal(await hasConflict(answers("unknown", "clean"), noWait), false);
  assert.equal(await hasConflict(answers("unknown"), noWait), null);
  const out = buildDigest({
    repo: "o/r",
    now: new Date("2026-12-31T00:00:00Z"),
    active: [pr(1, { conflict: null }), pr(2, { conflict: false })],
    stale: [],
    issues: [],
    merged: [],
  });
  assert.match(out, /#1 .*conflicts not known yet/);
  assert.doesNotMatch(out, /#2 .*conflicts/);
});

function fakeRepo({ issues = [], raceOnLabel = false, dropLabel = false } = {}) {
  const state = { labels: new Set(), issues: [...issues], labelPosts: 0 };
  const api = async (path, ...args) => {
    const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
    const field = (name) =>
      args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? undefined;
    if (path === "repos/o/r/labels/repo-digest") {
      if (!state.labels.has("repo-digest")) throw new Error("HTTP 404");
      return { name: "repo-digest" };
    }
    if (path === "repos/o/r/labels") {
      state.labelPosts += 1;
      state.labels.add("repo-digest");
      if (raceOnLabel) throw new Error("HTTP 422 already_exists");
      return null;
    }
    if (path.startsWith("repos/o/r/issues?"))
      return state.issues.filter((i) => i.state !== "closed" && i.labels.includes("repo-digest"));
    if (path === "repos/o/r/issues") {
      const issue = { number: 50, author: "github-actions[bot]", isPr: false, body: field("body") };
      issue.labels = dropLabel ? [] : [field("labels[]")];
      state.issues.push(issue);
      return issue;
    }
    assert.equal(method, "PATCH");
    const issue = state.issues.find((i) => path === `repos/o/r/issues/${i.number}`);
    if (field("body")) issue.body = field("body");
    if (field("state")) issue.state = field("state");
    return issue;
  };
  return { state, api };
}

test("first digest run creates the label and issue, and later runs reuse them", async () => {
  for (const raceOnLabel of [false, true]) {
    const { state, api } = fakeRepo({ raceOnLabel });
    assert.equal(await publish("o/r", "one", api), 50);
    assert.equal(await publish("o/r", "two", api), 50);
    assert.equal(state.labelPosts, 1);
    assert.equal(state.issues.length, 1);
    assert.equal(state.issues[0].body, "two");
  }
});

test("digest never overwrites a pull request or someone else's issue", async () => {
  const labels = ["repo-digest"];
  const { state, api } = fakeRepo({
    issues: [
      { number: 1, author: "someone", isPr: false, labels, body: "theirs" },
      { number: 2, author: "github-actions[bot]", isPr: true, labels, body: "pr" },
    ],
  });
  assert.equal(await publish("o/r", "new", api), 50);
  assert.deepEqual(
    state.issues.map((i) => i.body),
    ["theirs", "pr", "new"],
  );
});

test("digest fails loudly and leaves no open duplicate if the label is lost", async () => {
  const { state, api } = fakeRepo({ dropLabel: true });
  await assert.rejects(publish("o/r", "one", api), /did not keep its label/);
  assert.equal(state.issues[0].state, "closed");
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
