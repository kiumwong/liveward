import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { predictHoldout, scoreHoldout, sha256 } from "../scripts/photo-intent-holdout.mjs";
import { validateCorpus } from "../scripts/photo-intent-corpus.mjs";

const developmentBytes = await readFile(
  new URL("../fixtures/photo-intent-benchmark.json", import.meta.url),
);
const dev = JSON.parse(developmentBytes);
const industries = [...validateCorpus(dev).industries];
const protocol = "liveward-photo-holdout-v1";
const setId = "synthetic-protocol-test";
const bytes = (x) => Buffer.from(JSON.stringify(x));
const fixture = (detectorMode = "expanded") => {
  const briefs = { protocol, setId, cases: [] };
  const labels = { protocol, setId, cases: [] };
  const add = (expected, group) => {
    const id = "h-" + String(briefs.cases.length + 1).padStart(3, "0");
    // Synthetic harness test data only, not actual unseen holdout cases.
    briefs.cases.push({ id, brief: "Protocol fixture " + id });
    labels.cases.push({ id, expected, group });
  };
  for (const industry of industries) {
    for (let i = 0; i < 4; i++) add(industry, "business");
    for (let i = 0; i < 2; i++) add(industry, "multilingual");
  }
  for (let i = 0; i < 24; i++) add(null, "unsupported");
  const detectorBytes = Buffer.from("synthetic local detector");
  const catalogBytes = Buffer.from("synthetic catalog manifest");
  const lock = () =>
    bytes({
      protocol,
      setId,
      developmentSha256: sha256(developmentBytes),
      briefsSha256: sha256(bytes(briefs)),
      labelsSha256: sha256(bytes(labels)),
      detectorSha256: sha256(detectorBytes),
      catalogSha256: sha256(catalogBytes),
      detectorMode,
    });
  const base = () => ({ lockBytes: lock(), developmentBytes, briefsBytes: bytes(briefs) });
  return {
    briefs,
    labels,
    base,
    detectorBytes,
    catalogBytes,
    predict: (extra = {}) =>
      predictHoldout({
        ...base(),
        detectorBytes,
        catalogBytes,
        loadDetector: async () => () => null,
        ...extra,
      }),
    score: (predictions, extra = {}) =>
      scoreHoldout({
        ...base(),
        labelsBytes: bytes(labels),
        predictionsBytes: bytes(predictions),
        committedPredictionsSha256: sha256(bytes(predictions)),
        ...extra,
      }),
  };
};

test("predict runs exactly once per brief without labels; score reports explicit denominators", async () => {
  const f = fixture();
  let calls = 0;
  const result = await f.predict({
    loadDetector: async () => (_brief, options) => {
      calls++;
      assert.deepEqual(options, { expanded: true });
      return null;
    },
  });
  assert.equal(calls, 96);
  assert.ok(result.predictions.every((row) => Object.keys(row).join(",") === "id,actual"));
  const score = f.score(result);
  assert.deepEqual(
    [
      score.total,
      score.supported,
      score.unsupported,
      score.missedPositive,
      score.correctAbstention,
    ],
    [96, 72, 24, 72, 24],
  );
  assert.equal(score.precision, null);
  assert.deepEqual(
    Object.values(score.byGroup).map((x) => x.total),
    [48, 24, 24],
  );
  assert.ok(Object.values(score.byIndustry).every((x) => x.total === 6));
});

test("hash mismatches stop execution before loading detector", async () => {
  for (const key of ["detectorBytes", "catalogBytes", "briefsBytes", "developmentBytes"]) {
    const f = fixture();
    await assert.rejects(
      f.predict({ [key]: Buffer.from("mutated"), loadDetector: async () => assert.fail("loaded") }),
      /hash mismatch/,
    );
  }
});

test("duplicate, non-blind or overlapping briefs are rejected even if committed", async () => {
  for (const mutate of [
    (f) => {
      f.briefs.cases[1].id = f.briefs.cases[0].id;
    },
    (f) => {
      f.briefs.cases[0].brief = "  " + dev.cases[0].brief.toUpperCase() + "  ";
    },
    (f) => {
      f.briefs.cases[0].expected = "dessert-cafe";
    },
    (f) => {
      f.briefs.cases[1].brief = f.briefs.cases[0].brief;
    },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.predict(), /holdout brief/);
  }
});

test("score requires independently recorded prediction commitment and original labels", async () => {
  const f = fixture(),
    result = await f.predict();
  assert.throws(
    () => f.score(result, { committedPredictionsSha256: "0".repeat(64) }),
    /Predictions hash mismatch/,
  );
  assert.throws(() => f.score(result, { labelsBytes: bytes({}) }), /Holdout labels hash mismatch/);
  const changed = structuredClone(result);
  changed.predictions[0].actual = "dessert-cafe";
  assert.throws(
    () => f.score(changed, { committedPredictionsSha256: sha256(bytes(result)) }),
    /Predictions hash mismatch/,
  );
  changed.lockSha256 = "0".repeat(64);
  assert.throws(() => f.score(changed), /predictions envelope/);
});

test("invalid prediction and label joins fail before scoring", async () => {
  for (const change of [
    (p) => {
      p.predictions[1].id = p.predictions[0].id;
    },
    (p) => {
      p.predictions.pop();
    },
    (p) => {
      p.predictions[0].actual = "unknown";
    },
  ]) {
    const f = fixture(),
      result = await f.predict();
    change(result);
    assert.throws(() => f.score(result), /prediction/);
  }
  const f = fixture();
  f.labels.cases[1].id = f.labels.cases[0].id;
  assert.throws(() => f.score(fixtureResult(f)), /label/);
});
function fixtureResult(f) {
  return {
    protocol,
    setId,
    lockSha256: sha256(f.base().lockBytes),
    predictions: f.briefs.cases.map(({ id }) => ({ id, actual: null })),
  };
}

test("balanced aggregate counts cannot conceal per-industry label imbalance", async () => {
  const f = fixture();
  const a = f.labels.cases.find((x) => x.expected === industries[0] && x.group === "business");
  const b = f.labels.cases.find((x) => x.expected === industries[1] && x.group === "multilingual");
  [a.group, b.group] = [b.group, a.group];
  const predictions = await f.predict();
  assert.throws(() => f.score(predictions), /industry balance/);
});

test("mixed intent outcomes distinguish wrong industry, unsupported positives and misses", async () => {
  const f = fixture();
  const result = fixtureResult(f);
  for (const row of result.predictions)
    row.actual = f.labels.cases.find((x) => x.id === row.id).expected;
  result.predictions[0].actual = industries[1];
  result.predictions[1].actual = null;
  result.predictions[72].actual = industries[0];
  const score = f.score(result);
  assert.deepEqual(
    [
      score.correctPositive,
      score.wrongIndustry,
      score.missedPositive,
      score.falsePositive,
      score.correctAbstention,
    ],
    [70, 1, 1, 1, 23],
  );
  assert.equal(score.precision, 70 / 72);
  assert.equal(score.coverage, 70 / 72);
  assert.equal(score.unsupportedFalsePositiveRate, 1 / 24);
  assert.equal(score.failures.length, 3);
  await assert.rejects(
    f.predict({ loadDetector: async () => () => undefined }),
    /Invalid detector result/,
  );
});

test("locked legacy and expanded modes invoke the exact requested detector option", async () => {
  for (const detectorMode of ["legacy", "expanded"]) {
    const f = fixture(detectorMode);
    let calls = 0;
    const result = await f.predict({
      loadDetector: async () => (_brief, options) => {
        calls++;
        assert.deepEqual(options, { expanded: detectorMode === "expanded" });
        return null;
      },
    });
    assert.equal(calls, 96);
    assert.equal(f.score(result).detectorMode, detectorMode);
    const opposite = detectorMode === "legacy" ? "expanded" : "legacy";
    const differentLock = JSON.parse(f.base().lockBytes);
    differentLock.detectorMode = opposite;
    assert.throws(
      () => f.score(result, { lockBytes: bytes(differentLock) }),
      /predictions envelope/,
    );
  }
});

test("missing, ambiguous or invalid mode fails before detector loading and scoring", async () => {
  const f = fixture();
  const result = await f.predict();
  for (const invalid of [undefined, null, true, "auto", "Expanded", ""]) {
    const lock = JSON.parse(f.base().lockBytes);
    lock.detectorMode = invalid;
    const lockBytes = bytes(lock);
    await assert.rejects(
      f.predict({ lockBytes, loadDetector: async () => assert.fail("loaded") }),
      /Invalid holdout lock/,
    );
    assert.throws(() => f.score(result, { lockBytes }), /Invalid holdout lock/);
  }
});
