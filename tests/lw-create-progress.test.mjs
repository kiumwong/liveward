// #245 joined integration: progress screen carries the actual failure
// reason from the create-controller result; unknown blocks retry.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createProgress,
  deriveView,
  dispatch,
  mapCreateOutcome,
  renderCreateProgress,
} from "../public/lw-create-progress.mjs";
import { formatQuotaReset, landingCreateMessage } from "../public/lw-landing-create.mjs";

const read = (f) => readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
function pending() {
  const r = dispatch(createProgress(), {
    type: "SUBMIT",
    attemptId: "a1",
    at: 0,
    briefFingerprint: "fp",
    briefRecap: "Bakery site",
    starterName: "Bakery",
  });
  assert.equal(r.accepted, true);
  return r.state;
}
function outcome(result) {
  const mapped = mapCreateOutcome(result, { attemptId: "a1" });
  const r = dispatch(pending(), mapped.event);
  assert.equal(r.accepted, true);
  return { mapped, view: deriveView(r.state, { width: 390 }) };
}

test("limit carries reason + local reset, wait disabled, one return", () => {
  const { view } = outcome({
    status: "limit",
    reason: "personal_generate",
    resetAtUtc: "2026-12-28T00:00:00.000Z",
  });
  assert.equal(view.failureReason, "limit");
  assert.match(view.body, /You've used today's free generations/);
  // Exact local date/time reset, identical to the controller's copy.
  assert.ok(view.body.includes(formatQuotaReset("2026-12-28T00:00:00.000Z")));
  assert.doesNotMatch(view.body, /2026-12-28T/);
  assert.deepEqual(
    view.actions.map((a) => a.id),
    ["wait", "back"],
  );
  assert.equal(view.actions[0].enabled, false);
});
test("sign-in / busy / charged-unsaved / counted / not-counted reasons", () => {
  assert.equal(outcome({ status: "sign_in_required" }).view.failureReason, "sign-in");
  assert.deepEqual(
    outcome({ status: "sign_in_required" }).view.actions.map((a) => a.id),
    ["sign-in", "back"],
  );
  assert.equal(outcome({ status: "local_busy" }).view.failureReason, "busy");
  // Dot QA 8120379339 #1: failed_counted did NOT generate.
  const counted = outcome({ status: "failed_counted" }).view;
  assert.equal(counted.failureReason, "counted");
  assert.equal(counted.heading, "That didn't generate");
  assert.match(counted.body, /counted against your allowance/);
  assert.match(counted.body, /Trying again uses another generation/);
  assert.doesNotMatch(counted.body, /generated, but/);
  const charged = outcome({ status: "handoff_declined" }).view;
  assert.equal(charged.failureReason, "charged-unsaved");
  assert.equal(charged.heading, "Your draft generated but wasn't saved");
  assert.match(charged.body, /couldn’t be saved/);
  assert.equal(outcome({ status: "invalid_input" }).view.failureReason, "edit-brief");
});
test("unknown outcome retry-blocked even after back/edit", () => {
  const { view } = outcome({ status: "unknown" });
  assert.equal(view.failureReason, "unconfirmed");
  assert.equal(view.retryBlockedUnreconciled, true);
  // Dot #3: reachable check path, still no retry.
  assert.deepEqual(
    view.actions.map((a) => a.id),
    ["check-usage", "my-websites", "back"],
  );
});
test("completed only with real draft id; no-draft is unconfirmed", () => {
  assert.equal(
    outcome({ status: "completed", handedOff: true, handoff: { projectId: "p1" } }).view.status,
    "completed",
  );
  assert.equal(
    outcome({ status: "completed", handedOff: true, handoff: { projectId: null } }).view
      .failureReason,
    "unconfirmed",
  );
});
test("pending view: indeterminate, no percent/steps, recap, slow copy", () => {
  let st = pending();
  let v = deriveView(st, { width: 1440 });
  assert.equal(v.indicator.kind, "indeterminate");
  assert.equal(v.indicator.percent, null);
  assert.deepEqual(v.indicator.steps, []);
  assert.equal(v.recap.brief, "Bakery site");
  st = dispatch(st, { type: "TICK", at: 20_000 }).state;
  assert.match(deriveView(st).body, /taking a little longer/);
  st = dispatch(st, { type: "TICK", at: 90_000 }).state;
  assert.match(deriveView(st).body, /still waiting/);
});
test("renderer writes heading/status/actions, no aria-valuenow", () => {
  const els = {};
  const mk = (id) =>
    (els[id] = {
      id,
      dataset: {},
      style: {},
      children: [],
      setAttribute() {},
      removeAttribute() {},
      appendChild(c) {
        this.children.push(c);
      },
    });
  [
    "lw-landing-progress",
    "lw-landing-progress-heading",
    "lw-landing-progress-recap",
    "lw-landing-progress-status",
    "lw-landing-progress-indicator",
    "lw-landing-progress-actions",
  ].forEach(mk);
  const doc = { getElementById: (id) => els[id], createElement: () => ({ dataset: {} }) };
  const { view } = outcome({ status: "limit", resetAtUtc: null });
  assert.equal(
    renderCreateProgress(doc, view, () => {}),
    true,
  );
  assert.equal(els["lw-landing-progress"].hidden, false);
  assert.equal(els["lw-landing-progress"].dataset.failureReason, "limit");
  assert.match(els["lw-landing-progress-status"].textContent, /free generations are used up/);
  assert.equal(els["lw-landing-progress-actions"].children.length, 2);
});
test("joined wiring: landing maps controller result, index + keep-list", () => {
  const landing = read("lw-landing.mjs");
  assert.match(landing, /mapCreateOutcome\(r, \{ attemptId \}\)/);
  assert.match(landing, /showProgress\(\)/);
  assert.match(landing, /REJECT_UNCONFIRMED/);
  assert.match(landing, /pendingRetry \? "RETRY" : "SUBMIT"/);
  const html = read("index.html");
  assert.match(html, /id="lw-landing-progress"/);
  assert.match(html, /id="lw-landing-progress-status"[^>]*role="status"/s);
  assert.match(read("join/studio-join.mjs"), /"lw-landing-progress-status"/);
  assert.match(read("style.css"), /lw-landing-progress-indicator/);
});

// --- Dot QA 8120379339 successor coverage ---
test("charged-unsaved only for accepted generation with lost handoff", () => {
  for (const status of [
    "handoff_declined",
    "editor_changed_after_generation",
    "account_changed_after_generation",
  ]) {
    const { view, mapped } = outcome({ status });
    assert.equal(view.failureReason, "charged-unsaved", status);
    assert.equal(mapped.counted, true, status);
    assert.equal(view.heading, "Your draft generated but wasn't saved", status);
  }
  const stale = outcome({ status: "stale", reason: "editor_changed" }).view;
  assert.equal(stale.failureReason, "charged-unsaved");
});

test("personal vs shared limit scope; unknown scope never claims personal", () => {
  const personal = outcome({ status: "limit", reason: "personal_generate", resetAtUtc: null });
  assert.equal(personal.mapped.limitScope, "personal");
  assert.match(personal.view.body, /^You've used today's free generations\./);
  for (const reason of ["shared_attempts", "shared_compute"]) {
    const shared = outcome({
      status: "limit",
      reason,
      resetAtUtc: "2026-12-28T00:00:00.000Z",
    });
    assert.equal(shared.mapped.limitScope, "shared", reason);
    assert.match(shared.view.body, /^Today's shared free allowance is used up\./, reason);
    assert.doesNotMatch(shared.view.body, /You've used/, reason);
    assert.ok(shared.view.body.includes(formatQuotaReset("2026-12-28T00:00:00.000Z")), reason);
    // Same truth as the released controller copy for the same result.
    assert.ok(
      landingCreateMessage({
        status: "limit",
        reason,
        resetAtUtc: "2026-12-28T00:00:00.000Z",
      }).startsWith("Today's shared free allowance is used up."),
    );
  }
  const unknown = outcome({ status: "limit", resetAtUtc: null });
  assert.equal(unknown.mapped.limitScope, null);
  assert.match(unknown.view.body, /^Today's free generations are used up\./);
  assert.doesNotMatch(unknown.view.body, /You've used|shared/);
  assert.deepEqual(
    unknown.view.actions.map((a) => a.id),
    ["wait", "back"],
  );
});

test("editor refusal after success: truthful recovery, no new generation", () => {
  const mapped = mapCreateOutcome(
    { status: "completed", handedOff: true, handoff: { projectId: "p1" } },
    { attemptId: "a1" },
  );
  let st = dispatch(pending(), mapped.event).state;
  let view = deriveView(st);
  assert.equal(view.status, "completed");
  assert.match(view.body, /Opening it in the editor/);
  assert.deepEqual(
    view.actions.map((a) => a.id),
    ["open-editor", "back"],
  );
  const failed = dispatch(st, { type: "HANDOFF_FAILED" });
  assert.equal(failed.accepted, true);
  st = failed.state;
  view = deriveView(st);
  assert.equal(view.heading, "Your draft is ready, but the editor didn't open");
  assert.match(view.body, /won't use another generation/);
  assert.equal(view.focusTarget, "progress-heading");
  assert.deepEqual(
    view.actions.map((a) => a.id),
    ["open-editor", "back"],
  );
  // Recovery never re-dispatches generation: retry/submit refused.
  assert.equal(dispatch(st, { type: "RETRY", attemptId: "a2", at: 1 }).accepted, false);
  assert.equal(
    dispatch(st, { type: "SUBMIT", attemptId: "a2", at: 1, briefFingerprint: "fp" }).accepted,
    false,
  );
  // Back returns to the idea with the created fingerprint preserved.
  const back = dispatch(st, { type: "BACK" });
  assert.equal(back.accepted, true);
  assert.equal(back.state.createdFingerprint, "fp");
});

test("delayed success resolves once; late ticks/duplicate submits rejected", () => {
  let st = pending();
  assert.equal(dispatch(st, { type: "SUBMIT", attemptId: "a2", at: 1 }).accepted, false);
  st = dispatch(st, { type: "TICK", at: 95_000 }).state;
  assert.match(deriveView(st).body, /still waiting/);
  const done = dispatch(st, { type: "RESOLVE_COMPLETED", attemptId: "a1", draftId: "p1" });
  assert.equal(done.accepted, true);
  assert.equal(dispatch(done.state, { type: "TICK", at: 200_000 }).accepted, false);
  assert.equal(
    dispatch(done.state, { type: "RESOLVE_COMPLETED", attemptId: "a1", draftId: "p1" }).accepted,
    false,
  );
  assert.equal(done.state.createdFingerprint, "fp");
});

test("unknown outcome: usage check recorded, retry stays blocked until reconciled", () => {
  const mapped = mapCreateOutcome({ status: "unknown" }, { attemptId: "a1" });
  let st = dispatch(pending(), mapped.event).state;
  const checked = dispatch(st, {
    type: "USAGE_CHECKED",
    note: "Checked just now: Free allowance: 1 of 2 generations left today.",
  });
  assert.equal(checked.accepted, true);
  st = checked.state;
  const view = deriveView(st);
  assert.match(view.body, /Checked just now/);
  assert.equal(view.retryBlockedUnreconciled, true);
  assert.equal(dispatch(st, { type: "RETRY", attemptId: "a2", at: 1 }).accepted, false);
  const back = dispatch(st, { type: "BACK" }).state;
  assert.equal(back.unreconciled, true);
  assert.equal(
    dispatch(back, { type: "SUBMIT", attemptId: "a2", at: 1, briefFingerprint: "fp2" }).accepted,
    false,
  );
  // Only authoritative reconciliation unblocks.
  const reconciled = dispatch(back, { type: "RECONCILED" });
  assert.equal(reconciled.accepted, true);
  assert.equal(reconciled.state.unreconciled, false);
});

test("host wiring: Dot recovery actions + dispatched fingerprint", () => {
  const landing = read("lw-landing.mjs");
  assert.match(landing, /HANDOFF_FAILED/);
  assert.match(landing, /USAGE_CHECKED/);
  assert.match(landing, /id === "open-editor"/);
  assert.match(landing, /id === "check-usage"/);
  assert.match(landing, /id === "my-websites"/);
  assert.doesNotMatch(landing, /createdFingerprint = briefFingerprint\(\)/);
  assert.match(landing, /createController\?\.quota/);
  // Behavioral binding (Dot 8258959681), not a text snapshot: the
  // dispatched fingerprint is captured before the request, the
  // accepted outcome records exactly that fingerprint as created,
  // and late/duplicate/stale resolutions are rejected so they
  // cannot consume a newer home draft. Consumption itself is
  // decided by decideAssociationConsumption (persistence tests):
  // association clears the composer only for its own brief, so
  // createdFingerprint resets there instead of staying set.
  assert.match(landing, /const dispatchedFingerprint = briefFingerprint\(\);/);
  assert.match(landing, /briefFingerprint: dispatchedFingerprint/);
  assert.match(landing, /decideAssociationConsumption\(\{/);
  // Late-result fence (Dot 8260472171): association side effects
  // (progress screen, continuation clear, editor handoff) run only
  // for an accepted result under the dispatched identity; the
  // mounted proof is in scripts/browser-lw-library.mjs.
  assert.match(
    landing,
    /if \(!progressResult\.accepted \|\| !sameIdentity\(identityKeyNow\(\), dispatchedIdentityKey\)\)/,
  );
  // Consent retry (Dot 8261012201): identity comparison is by
  // account ref, not epoch — a same-account pageshow recheck
  // (new epoch) must not clear the retained brief as if the
  // account had switched; mounted proof in browser-lw-library.
  assert.match(landing, /function sameIdentity\(a, b\)/);
  assert.match(landing, /\(!v \|\| !sameIdentity\(displayedKey, nextKey\)\)/);
  const done = dispatch(pending(), {
    type: "RESOLVE_COMPLETED",
    attemptId: "a1",
    draftId: "p1",
  });
  assert.equal(done.accepted, true);
  assert.equal(done.state.createdFingerprint, "fp");
  assert.equal(
    dispatch(done.state, { type: "RESOLVE_COMPLETED", attemptId: "a1", draftId: "p1" }).accepted,
    false,
  );
  assert.equal(
    dispatch(pending(), { type: "RESOLVE_COMPLETED", attemptId: "stale", draftId: "p9" }).accepted,
    false,
  );
  // Unchanged dispatched brief cannot be created twice; a changed
  // brief is a new idea and may be submitted.
  assert.equal(
    dispatch(done.state, { type: "SUBMIT", attemptId: "a2", at: 1, briefFingerprint: "fp" })
      .accepted,
    false,
  );
  assert.equal(
    dispatch(done.state, { type: "SUBMIT", attemptId: "a2", at: 1, briefFingerprint: "fp-new" })
      .accepted,
    true,
  );
});
