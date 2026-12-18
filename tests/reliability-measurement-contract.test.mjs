import assert from "node:assert/strict";
import test from "node:test";

// #63 offline reliability contract; do not import this fixture into a collector.
const lanes = new Map([
  ["save", { pending: "unconfirmed", outcomes: ["confirmed", "conflict"] }],
  ["publish", { pending: "unconfirmed", outcomes: ["serving", "failed"] }],
  ["generation", { pending: "dispatched", outcomes: ["denied", "failed-after-dispatch"] }],
]);

function report({ consent, coverage, events }) {
  // No closed seven-day signup cohort is supplied by these operation fixtures.
  const unavailable = (coverage) => ({ coverage, counts: null, firstPublishConversion: null });
  if (consent !== true || coverage === "unavailable") return unavailable("unavailable");
  if (coverage !== "complete" || !Array.isArray(events)) return unavailable("partial");

  const operations = new Map();
  for (const event of events) {
    if (
      event === null ||
      typeof event !== "object" ||
      Array.isArray(event) ||
      Object.keys(event).length !== 3 ||
      !["kind", "state", "operation"].every((name) => Object.hasOwn(event, name))
    )
      return unavailable("partial");
    const { kind, state, operation } = event;
    const lane = lanes.get(kind);
    if (
      !lane ||
      typeof operation !== "string" ||
      operation.trim().length === 0 ||
      (state !== lane.pending && !lane.outcomes.includes(state))
    )
      return unavailable("partial");

    const key = JSON.stringify([kind, operation]);
    const previous = operations.get(key)?.state;
    const denialConflict = kind === "generation" && (previous === "denied" || state === "denied");
    if (denialConflict && previous && previous !== state) return unavailable("partial"); // Denied before dispatch can't also be dispatched.
    if (previous && previous !== lane.pending && state !== lane.pending && previous !== state)
      return unavailable("partial"); // Contradictory terminal evidence is not a count.
    if (!previous || previous === lane.pending) operations.set(key, { kind, state });
  }

  const counts = {
    savesConfirmed: 0,
    saveConflicts: 0,
    publicationsUnconfirmed: 0,
    publicationsServing: 0,
    publicationsFailed: 0,
    generationDeniedBeforeDispatch: 0,
    generationAttempts: 0,
    generationFailedAfterDispatch: 0,
  };
  for (const { kind, state } of operations.values()) {
    if (kind === "save") {
      if (state === "confirmed") counts.savesConfirmed++;
      if (state === "conflict") counts.saveConflicts++;
    } else if (kind === "publish") {
      if (state === "unconfirmed") counts.publicationsUnconfirmed++;
      if (state === "serving") counts.publicationsServing++;
      if (state === "failed") counts.publicationsFailed++;
    } else if (state === "denied") counts.generationDeniedBeforeDispatch++;
    else {
      counts.generationAttempts++;
      if (state === "failed-after-dispatch") counts.generationFailedAfterDispatch++;
    }
  }
  return { coverage: "complete", counts, firstPublishConversion: null };
}

const event = (kind, state, operation = "synthetic-a") => ({ kind, state, operation });
const complete = (...events) => report({ consent: true, coverage: "complete", events });

test("lost save acknowledgment and repeated checks confirm only one operation", () => {
  const pending = event("save", "unconfirmed");
  const confirmed = event("save", "confirmed");
  const result = complete(pending, confirmed, confirmed, pending);
  assert.equal(result.counts.savesConfirmed, 1);
  assert.equal(result.counts.saveConflicts, 0);
  assert.equal(JSON.stringify(result).includes("synthetic-a"), false);
});

test("an explicit reconciled save and its prior conflict count separately", () => {
  const result = complete(event("save", "conflict"), event("save", "confirmed", "synthetic-b"));
  assert.equal(result.counts.saveConflicts, 1);
  assert.equal(result.counts.savesConfirmed, 1);
});

test("unconfirmed publication counts as neither serving nor definitive failure", () => {
  const pending = event("publish", "unconfirmed");
  const result = complete(pending, pending);
  assert.equal(result.counts.publicationsUnconfirmed, 1);
  assert.equal(result.counts.publicationsServing, 0);
  assert.equal(result.counts.publicationsFailed, 0);
  assert.equal(result.firstPublishConversion, null);
  assert.equal(complete(event("publish", "serving")).firstPublishConversion, null);
});

test("only a failed dispatched generation uses an attempt, even with repeated reports", () => {
  const denial = event("generation", "denied");
  const dispatch = event("generation", "dispatched", "synthetic-b");
  const failure = event("generation", "failed-after-dispatch", "synthetic-b");
  const { counts } = complete(denial, failure, dispatch, denial, failure);
  assert.equal(counts.generationDeniedBeforeDispatch, 1);
  assert.equal(counts.generationAttempts, 1);
  assert.equal(counts.generationFailedAfterDispatch, 1);
});

test("missing consent or unknown coverage cannot appear as an observed zero", () => {
  assert.deepEqual(report({ consent: false, coverage: "complete", events: [] }), {
    coverage: "unavailable",
    counts: null,
    firstPublishConversion: null,
  });
  assert.deepEqual(report({ consent: true, coverage: "unknown", events: [] }), {
    coverage: "partial",
    counts: null,
    firstPublishConversion: null,
  });
  assert.equal(complete().counts.savesConfirmed, 0); // Explicit, observed empty interval.
  assert.equal(
    complete(event("generation", "denied"), event("generation", "dispatched")).counts,
    null,
  );
});

test("contradictory terminal save and publish outcomes with one operation suppress counts", () => {
  for (const [kind, a, b] of [
    ["save", "confirmed", "conflict"],
    ["publish", "serving", "failed"],
  ]) {
    for (const [first, second] of [
      [a, b],
      [b, a],
    ]) {
      assert.deepEqual(
        complete(event(kind, first), event(kind, "unconfirmed"), event(kind, second)),
        {
          coverage: "partial",
          counts: null,
          firstPublishConversion: null,
        },
      );
    }
  }
});

test("malformed events do not silently become zero or leak into the result", () => {
  for (const malformed of [
    null,
    { kind: "other", state: "confirmed", operation: "synthetic-b" },
    event("save", "serving", "synthetic-b"),
    event("save", "confirmed", "  "),
    event("save", "confirmed", 123),
    { ...event("save", "confirmed", "synthetic-b"), unexpected: "synthetic-extra" },
  ]) {
    const result = complete(event("save", "confirmed"), malformed);
    assert.deepEqual(result, { coverage: "partial", counts: null, firstPublishConversion: null });
    assert.equal(JSON.stringify(result).includes("synthetic"), false);
  }
});

test("a complete slice does not make an incompletely observed pooled interval complete", () => {
  const observed = [event("publish", "serving")];
  const incomplete = [];
  const slice = report({ consent: true, coverage: "complete", events: observed });
  assert.equal(slice.counts.publicationsServing, 1);
  assert.equal(slice.firstPublishConversion, null);
  const pooled = report({
    consent: true,
    coverage: "partial",
    events: [...observed, ...incomplete],
  });
  assert.deepEqual(pooled, { coverage: "partial", counts: null, firstPublishConversion: null });
});
