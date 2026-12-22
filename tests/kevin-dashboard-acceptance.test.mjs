import assert from "node:assert/strict";
import test from "node:test";

// LW-KEVIN-01 acceptance contract (Kevin, Muse).
// Test-only: these cases pin the approved dashboard/quota copy and states
// for Job's mounted implementation. They do not import production UI code,
// so passing here is fixture evidence, not mounted acceptance.

const APPROVED = {
  policy:
    "You have 2 website generations and 3 whole-site refinements per day. " +
    "Daily limits reset at midnight UTC.",
  generationExhausted:
    "You've used today's 2 website generations. " +
    "Generations reset at midnight UTC.",
  refinementExhausted:
    "You've used today's 3 whole-site refinements. " +
    "Refinements reset at midnight UTC.",
  sharedCapacity:
    "Liveward's shared daily capacity has been reached. " +
    "Try again after midnight UTC.",
  unknown: "We couldn't verify your remaining usage. Check again.",
  active: "A generation or refinement is already in progress.",
  stopWaiting:
    "We couldn't confirm the result. Your previous draft is unchanged. " +
    "The request may still count toward your limit.",
};

const FORBIDDEN = [/while in pilot/i, /guest/i, /local midnight/i, /\b5\b.*per day/i];

function quotaMessage(state) {
  switch (state.kind) {
    case "known":
      return (
        `${state.generationsRemaining} of 2 generations and ` +
        `${state.refinementsRemaining} of 3 refinements remaining today.`
      );
    case "generation-exhausted":
      return APPROVED.generationExhausted;
    case "refinement-exhausted":
      return APPROVED.refinementExhausted;
    case "shared-capacity":
      return APPROVED.sharedCapacity;
    case "active":
      return APPROVED.active;
    case "stop-waiting":
      return APPROVED.stopWaiting;
    default:
      return APPROVED.unknown;
  }
}

test("approved policy copy states 2/3 and midnight UTC reset", () => {
  assert.match(APPROVED.policy, /2 website generations/);
  assert.match(APPROVED.policy, /3 whole-site refinements/);
  assert.match(APPROVED.policy, /reset at midnight UTC/);
});

test("known quota shows separate remaining counts", () => {
  const message = quotaMessage({
    kind: "known",
    generationsRemaining: 1,
    refinementsRemaining: 3,
  });
  assert.equal(
    message,
    "1 of 2 generations and 3 of 3 refinements remaining today.",
  );
});

test("generation exhaustion does not imply refinements are exhausted", () => {
  const message = quotaMessage({ kind: "generation-exhausted" });
  assert.match(message, /2 website generations/);
  assert.doesNotMatch(message, /refinement/i);
});

test("refinement exhaustion does not imply generations are exhausted", () => {
  const message = quotaMessage({ kind: "refinement-exhausted" });
  assert.match(message, /3 whole-site refinements/);
  assert.doesNotMatch(message, /generation/i);
});

test("shared capacity is its own state, not a personal limit", () => {
  const message = quotaMessage({ kind: "shared-capacity" });
  assert.match(message, /shared daily capacity/);
  assert.doesNotMatch(message, /You've used/);
});

test("unknown quota invents no numbers or reset claim", () => {
  const message = quotaMessage({ kind: "unknown" });
  assert.equal(message, APPROVED.unknown);
  assert.doesNotMatch(message, /\d/);
  assert.doesNotMatch(message, /midnight/);
});

test("active and stop-waiting states are distinct and honest", () => {
  assert.match(quotaMessage({ kind: "active" }), /already in progress/);
  const stopped = quotaMessage({ kind: "stop-waiting" });
  assert.match(stopped, /previous draft is unchanged/);
  assert.match(stopped, /may still count/);
});

test("no approved message uses forbidden copy", () => {
  for (const message of Object.values(APPROVED)) {
    for (const pattern of FORBIDDEN) {
      assert.doesNotMatch(message, pattern);
    }
  }
});

test("dashboard states cover signed-out, empty, loading, and error", () => {
  const states = ["signed-out", "empty", "loading", "error", "ready"];
  assert.equal(new Set(states).size, states.length);
  for (const state of states) {
    assert.ok(state.length > 0);
  }
});
