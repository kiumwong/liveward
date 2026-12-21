import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  compareHoldouts,
  predictHoldout,
  scoreHoldout,
  sha256,
} from "../scripts/photo-intent-holdout.mjs";
import { runPairedHoldoutCli } from "../scripts/audit-photo-holdout-compare.mjs";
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

test("paired holdout reports changes by subgroup without dropping IDs", () => {
  const f = fixture();
  const legacy = fixture("legacy");
  const base = fixtureResult(legacy);
  for (const row of base.predictions)
    row.actual = f.labels.cases.find((x) => x.id === row.id).expected;
  base.predictions[0].actual = null;
  base.predictions[4].actual = industries[1];
  base.predictions[72].actual = industries[0];
  const next = { ...fixtureResult(f), predictions: structuredClone(base.predictions) };
  next.predictions[0].actual = industries[0];
  next.predictions[1].actual = null;
  next.predictions[4].actual = industries[2];
  next.predictions[72].actual = null;
  const pack = (p, source = f) => ({
    lockBytes: source.base().lockBytes,
    predictionsBytes: bytes(p),
    committedPredictionsSha256: sha256(bytes(p)),
  });
  const args = {
    ...f.base(),
    labelsBytes: bytes(f.labels),
    baseline: pack(base, legacy),
    candidate: pack(next),
  };
  assert.throws(
    () => compareHoldouts({ ...args, baseline: args.candidate }),
    /legacy baseline and expanded candidate/,
  );
  assert.throws(
    () => compareHoldouts({ ...args, baseline: args.candidate, candidate: args.baseline }),
    /legacy baseline and expanded candidate/,
  );
  for (const key of ["detectorSha256", "catalogSha256"]) {
    const lockBytes = bytes({ ...JSON.parse(args.candidate.lockBytes), [key]: "0".repeat(64) });
    const predictionsBytes = bytes({ ...next, lockSha256: sha256(lockBytes) });
    assert.throws(
      () =>
        compareHoldouts({
          ...args,
          candidate: {
            lockBytes,
            predictionsBytes,
            committedPredictionsSha256: sha256(predictionsBytes),
          },
        }),
      /same detector and catalog/,
    );
  }
  const r = compareHoldouts(args);
  assert.equal(r.baselineDetectorMode, "legacy");
  assert.equal(r.candidateDetectorMode, "expanded");
  assert.equal(r.baselineLockSha256, sha256(args.baseline.lockBytes));
  assert.equal(r.candidateLockSha256, sha256(args.candidate.lockBytes));
  assert.notEqual(r.baselineLockSha256, r.candidateLockSha256);
  assert.equal(r.detectorSha256, sha256(f.detectorBytes));
  assert.equal(r.catalogSha256, sha256(f.catalogBytes));
  assert.deepEqual(r.total, { total: 96, wins: 2, losses: 1, unchanged: 93, changedPrediction: 4 });
  assert.deepEqual(r.byGroup.business, {
    total: 48,
    wins: 1,
    losses: 1,
    unchanged: 46,
    changedPrediction: 2,
  });
  assert.deepEqual(r.byGroup.multilingual, {
    total: 24,
    wins: 0,
    losses: 0,
    unchanged: 24,
    changedPrediction: 1,
  });
  assert.deepEqual(r.byGroup.unsupported, {
    total: 24,
    wins: 1,
    losses: 0,
    unchanged: 23,
    changedPrediction: 1,
  });
  assert.deepEqual(r.byIndustry[industries[0]], {
    total: 6,
    wins: 1,
    losses: 1,
    unchanged: 4,
    changedPrediction: 3,
  });
  assert.equal(
    Object.values(r.byIndustry).reduce((n, row) => n + row.total, 0),
    72,
  );
  const broken = structuredClone(next);
  broken.predictions[1].id = broken.predictions[0].id;
  assert.throws(() => compareHoldouts({ ...args, candidate: pack(broken) }), /prediction/);
  assert.throws(
    () =>
      compareHoldouts({
        ...args,
        candidate: {
          ...args.candidate,
          committedPredictionsSha256: args.baseline.committedPredictionsSha256,
        },
      }),
    /hash mismatch/,
  );
});

test("identical paired totals cannot conceal absolute false matches", () => {
  const legacy = fixture("legacy");
  const expanded = fixture();
  const labels = new Map(expanded.labels.cases.map(({ id, expected }) => [id, expected]));
  const pack = (f, unsupportedChoice) => {
    const predictions = fixtureResult(f);
    for (const row of predictions.predictions) row.actual = labels.get(row.id) ?? unsupportedChoice;
    const predictionsBytes = bytes(predictions);
    return {
      lockBytes: f.base().lockBytes,
      predictionsBytes,
      committedPredictionsSha256: sha256(predictionsBytes),
    };
  };
  const compare = (choice) =>
    compareHoldouts({
      ...expanded.base(),
      labelsBytes: bytes(expanded.labels),
      baseline: pack(legacy, choice),
      candidate: pack(expanded, choice),
    });
  const abstained = compare(null);
  const mismatched = compare(industries[0]);
  for (const key of ["total", "byGroup", "byIndustry"])
    assert.deepEqual(abstained[key], mismatched[key]);
  for (const side of ["baselineAbsolute", "candidateAbsolute"]) {
    assert.deepEqual(abstained[side], {
      supported: { correct: 72, total: 72 },
      business: { correct: 48, total: 48 },
      multilingual: { correct: 24, total: 24 },
      unsupported: { falseMatches: 0, correctAbstentions: 24, total: 24 },
    });
    assert.deepEqual(mismatched[side].unsupported, {
      falseMatches: 24,
      correctAbstentions: 0,
      total: 24,
    });
  }
  assert.doesNotMatch(JSON.stringify(mismatched), /h-001|Protocol fixture/);
});

test("optional private map reports only unsupported-language aggregates", () => {
  const a = fixture("legacy");
  const b = fixture();
  const pack = (f, offsets) => {
    const data = fixtureResult(f);
    for (const i of offsets) data.predictions[i].actual = industries[0];
    const predictionsBytes = bytes(data);
    return {
      lockBytes: f.base().lockBytes,
      predictionsBytes,
      committedPredictionsSha256: sha256(predictionsBytes),
    };
  };
  const args = {
    ...b.base(),
    labelsBytes: bytes(b.labels),
    baseline: pack(a, [72, 86]),
    candidate: pack(b, [73, 74]),
  };
  const map = () => ({
    protocol: "liveward-photo-unsupported-language-v1",
    setId,
    cases: b.labels.cases.slice(72).map(({ id }, i) => ({
      id,
      language: i < 14 ? "english" : "other",
    })),
  });
  const compare = (value, digest) => {
    const mapBytes = bytes(value);
    return compareHoldouts({
      ...args,
      unsupportedLanguages: { mapBytes, committedMapSha256: digest ?? sha256(mapBytes) },
    });
  };
  assert.ok(!Object.hasOwn(compareHoldouts(args), "unsupportedByLanguage"));
  const result = compare(map());
  assert.deepEqual(result.unsupportedByLanguage, {
    english: { total: 14, baselineFalseMatches: 1, candidateFalseMatches: 2 },
    other: { total: 10, baselineFalseMatches: 1, candidateFalseMatches: 0 },
  });
  assert.doesNotMatch(JSON.stringify(result), /h-\d{3}|Protocol fixture/);
  assert.throws(() => compare(map(), "0".repeat(64)), /hash mismatch/);
  for (const mutate of [
    (m) => m.cases.pop(),
    (m) => (m.cases[0].id = "h-001"),
    (m) => (m.cases[0].id = m.cases[1].id),
    (m) => (m.cases[0].language = "unknown"),
    (m) => (m.cases[0].extra = true),
    (m) => (m.setId = "wrong-set"),
  ]) {
    const m = map();
    mutate(m);
    assert.throws(() => compare(m), /unsupported language/);
  }
});

test("aggregate-only CLI validates both commitments and keeps success and errors private", async () => {
  const a = fixture("legacy");
  const b = fixture();
  const mapBytes = bytes({
    protocol: "liveward-photo-unsupported-language-v1",
    setId,
    cases: b.labels.cases.slice(72).map(({ id }, i) => ({
      id,
      language: i < 14 ? "english" : "other",
    })),
  });
  const first = bytes(fixtureResult(a));
  const second = bytes(fixtureResult(b));
  const files = new Map([
    ["briefs", b.base().briefsBytes],
    ["labels", bytes(b.labels)],
    ["first-lock", a.base().lockBytes],
    ["first", first],
    ["second-lock", b.base().lockBytes],
    ["second", second],
    ["private-map", mapBytes],
  ]);
  const args = [
    "briefs",
    "labels",
    "first-lock",
    "first",
    sha256(first),
    "second-lock",
    "second",
    sha256(second),
    "private-map",
    sha256(mapBytes),
  ];
  const run = async (argv, input = files) => {
    const stdout = [],
      stderr = [];
    const code = await runPairedHoldoutCli(argv, {
      readBytes: async (path) => {
        if (path instanceof URL) return developmentBytes;
        if (!input.has(path)) throw Error("File h-001: Protocol fixture private-map");
        return input.get(path);
      },
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });
    return { code, stdout: stdout.join(""), stderr: stderr.join("") };
  };
  const ok = await run(args);
  assert.equal(ok.code, 0);
  assert.equal(ok.stderr, "");
  const paired = JSON.parse(ok.stdout);
  assert.equal(paired.unsupportedLanguageMapSha256, sha256(mapBytes));
  assert.deepEqual(paired.unsupportedByLanguage, {
    english: { total: 14, baselineFalseMatches: 0, candidateFalseMatches: 0 },
    other: { total: 10, baselineFalseMatches: 0, candidateFalseMatches: 0 },
  });
  assert.doesNotMatch(ok.stdout, /h-\d{3}|Protocol fixture|private-map|setId|failures/);
  const unsplit = await run(args.slice(0, 8));
  assert.equal(unsplit.code, 0);
  const unsplitReport = JSON.parse(unsplit.stdout);
  assert.ok(!Object.hasOwn(unsplitReport, "unsupportedByLanguage"));
  assert.ok(!Object.hasOwn(unsplitReport, "unsupportedLanguageMapSha256"));

  for (const argv of [
    args.slice(0, 9),
    args.with(4, "0".repeat(64)),
    args.with(7, "0".repeat(64)),
    args.with(9, "0".repeat(64)),
    args.with(2, "second-lock").with(3, "second").with(4, sha256(second)),
    args.with(1, "missing-h-001-Protocol fixture"),
  ]) {
    const result = await run(argv);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr);
    assert.doesNotMatch(result.stderr, /h-\d{3}|Protocol fixture|private-map|Error:|stack/);
  }
  const malformed = new Map(files);
  malformed.set("labels", Buffer.from('{"h-001": "Protocol fixture"'));
  assert.deepEqual(await run(args, malformed), {
    code: 1,
    stdout: "",
    stderr: "Paired report failed: check inputs and independent commitments privately.\n",
  });
});
