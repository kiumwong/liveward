import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { validateCorpus } from "../scripts/photo-intent-corpus.mjs";
const corpus = JSON.parse(
  await readFile(new URL("../fixtures/photo-intent-benchmark.json", import.meta.url), "utf8"),
);
const mutate = (fn) => {
  const copy = structuredClone(corpus);
  fn(copy);
  return copy;
};

test("frozen v1 corpus has the expected groups and all twelve industries", () => {
  const result = validateCorpus(corpus);
  assert.equal(result.cases.length, 120);
  assert.equal(result.industries.size, 12);
  assert.equal(result.groups.size, 3);
});
test("relabeling every multilingual brief cannot hide multilingual coverage", () => {
  assert.throws(
    () =>
      validateCorpus(
        mutate((c) => {
          for (const row of c.cases) if (row.group === "multilingual") row.group = "business";
        }),
      ),
    /group balance/,
  );
});
test("group totals alone cannot hide individual industry imbalance", () => {
  assert.throws(
    () =>
      validateCorpus(
        mutate((c) => {
          const a = c.cases.find(
            (x) => x.expected === "dessert-cafe" && x.group === "multilingual",
          );
          const b = c.cases.find((x) => x.expected === "florist" && x.group === "business");
          [a.group, b.group] = [b.group, a.group];
        }),
      ),
    /industry balance/,
  );
});
test("reject unexpected taxonomy, invalid shape, duplicate IDs and mismatched labels", () => {
  for (const f of [
    (c) => {
      c.version = 2;
    },
    (c) => {
      c.cases.pop();
    },
    (c) => {
      c.cases[1].id = c.cases[0].id;
    },
    (c) => {
      c.cases[0].expected = "other";
    },
    (c) => {
      c.cases[0].expected = null;
    },
    (c) => {
      c.cases[0] = null;
    },
  ])
    assert.throws(() => validateCorpus(mutate(f)), /benchmark/);
});
