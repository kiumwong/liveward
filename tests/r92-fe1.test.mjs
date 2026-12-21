import test from "node:test";
import assert from "node:assert/strict";
import {
  fe1Enabled,
  fe1Surface,
  fe1Next,
  fe1BriefModal,
  fe1LandingCopy,
  fe1Announce,
  fe1PublishGate,
} from "../public/r92-fe1.mjs";
const ON = { R92_FE1_ENABLED: "true" };
test("flag default/unknown off, legacy untouched", () => {
  for (const e of [{}, { R92_FE1_ENABLED: "1" }, { R92_FE1_ENABLED: "TRUE" }, null]) {
    assert.equal(fe1Enabled(e ?? {}), false);
    assert.equal(fe1Surface(e ?? {}, { step: "preview" }).surface, "legacy_studio");
  }
});
test("flag on preview truthful, publish blocked", () => {
  const s = fe1Surface(ON, { step: "preview" });
  assert.equal(s.banner, "Preview — not saved yet");
  assert.equal(s.publishAllowed, false);
});
test("publish only workspace saved+clean", () => {
  assert.equal(fe1Surface(ON, { step: "workspace", saved: true }).publishAllowed, false);
  assert.equal(
    fe1Surface(ON, { step: "workspace", saved: true, dirty: true }).publishAllowed,
    false,
  );
  assert.equal(fe1Surface(ON, { step: "workspace" }).banner, "Not saved yet");
});
test("happy path landing to workspace claimed", () => {
  let s = { step: "landing" };
  s = fe1Next(s, { type: "submit_prompt", prompt: "a bakery in queens" });
  assert.equal(s.step, "brief");
  s = fe1Next({ ...s, signedIn: true }, { type: "confirm_brief" });
  s = fe1Next(s, { type: "generation_done" });
  assert.equal(s.copy, "Preview — not saved yet");
  s = fe1Next(s, { type: "request_save" });
  assert.equal(s.step, "signin_save");
  s = fe1Next(s, { type: "signed_in" });
  assert.equal(s.claimed, false);
  assert.equal(s.claimState, "pending");
});
test("publish denied before save, signin cancel returns preview", () => {
  assert.equal(fe1Next({ step: "preview" }, { type: "request_publish" }).allowed, false);
  assert.equal(fe1Next({ step: "signin_save" }, { type: "signin_cancelled" }).step, "preview");
});
test("generation failure keeps brief", () => {
  assert.equal(fe1Next({ step: "generating" }, { type: "generation_failed" }).step, "brief");
});
test("#164 dismiss keeps goal discards type; add applies both", () => {
  const m = fe1BriefModal({ stagedType: "cafe", goalText: "bookings" });
  assert.deepEqual(m.onDismiss, { stagedType: null, goalText: "bookings" });
  assert.deepEqual(m.onAddToBrief, { type: "cafe", goalText: "bookings" });
});
test("#171 Sunday Studio placeholder only", () => {
  const m = fe1BriefModal({});
  assert.equal(m.businessNameValue, "");
  assert.equal(m.businessNamePlaceholder, "Sunday Studio");
});
test("landing copy guest truthful", () => {
  assert.match(
    fe1LandingCopy({ guestAdmission: "confirmed", guestRemaining: 0 }).guestNote,
    /full today/,
  );
  assert.equal(fe1LandingCopy({ guestRemaining: 0 }).guestNote, null);
  assert.equal(fe1LandingCopy({}).guestNote, null);
});
test("single live region, safe dialog focus", () => {
  const a = fe1Announce("preview");
  assert.equal(a.liveRegions, 1);
  assert.equal(a.messages.length, 1);
  assert.equal(a.dialogInitialFocus, "keep_working");
});

// Dot #207 exact-head review cases (b714f91f)
const PUB = {
  step: "workspace",
  release: "v0.6.0",
  publishCapable: true,
  publishEligible: true,
  saved: true,
  savedRevision: "r1",
  currentRevision: "r1",
  dirty: false,
};
test("Dot: v0.5.9 saved clean never publish, release copy", () => {
  const st = { ...PUB, release: "v0.5.9" };
  assert.equal(fe1Surface(ON, st).publishAllowed, false);
  assert.match(fe1Surface(ON, st).publishCopy, /isn't available yet/);
  assert.equal(fe1Next(st, { type: "request_publish" }).allowed, false);
});
test("Dot: unknown eligibility/revision/dirty denied, eligible v0.6 allowed", () => {
  assert.equal(fe1PublishGate({ ...PUB, publishEligible: undefined }).allowed, false);
  assert.equal(fe1PublishGate({ ...PUB, currentRevision: "r2" }).allowed, false);
  assert.equal(fe1PublishGate({ ...PUB, dirty: undefined }).allowed, false);
  assert.equal(fe1PublishGate(PUB).allowed, true);
  assert.equal(fe1Next(PUB, { type: "request_publish" }).allowed, true);
});
test("Dot: sign-in pending, confirmed only with bound revision", () => {
  let s = fe1Next({ step: "signin_save" }, { type: "signed_in" });
  assert.equal(s.preservePreview, true);
  assert.equal(
    fe1Next({ step: "workspace", claimState: "pending" }, { type: "claim_confirmed" }).allowed,
    false,
  );
  const pend = {
    step: "workspace",
    claimState: "pending",
    claimOperationId: "op1",
    claimAccountRef: "acct1",
    claimPreviewId: "prevA",
    claimRevision: "r1",
  };
  const c = fe1Next(pend, {
    type: "claim_confirmed",
    accountBound: true,
    claimOperationId: "op1",
    accountRef: "acct1",
    previewId: "prevA",
    revision: "r1",
  });
  assert.equal(c.claimed, true);
});
test("Dot: claim unknown/failed preserve preview", () => {
  const id = {
    claimOperationId: "op1",
    claimAccountRef: "acct1",
    claimPreviewId: "prevA",
    claimRevision: "r1",
  };
  const ev = { claimOperationId: "op1", accountRef: "acct1", previewId: "prevA", revision: "r1" };
  assert.equal(
    fe1Next({ step: "workspace", claimState: "pending", ...id }, { type: "claim_unknown", ...ev })
      .preservePreview,
    true,
  );
  const f = fe1Next(
    { step: "workspace", claimState: "unknown", ...id },
    { type: "claim_failed", ...ev },
  );
  assert.equal(f.step, "preview");
  assert.equal(f.preservePreview, true);
});
test("Dot: guest promise only when admission confirmed", () => {
  assert.doesNotMatch(fe1LandingCopy({}).sub, /No account needed/);
  assert.match(
    fe1LandingCopy({ guestAdmission: "confirmed", guestRemaining: 2 }).sub,
    /No account needed/,
  );
  assert.match(fe1LandingCopy({ guestAdmission: "unavailable" }).guestNote, /aren't available/);
  assert.match(fe1LandingCopy({ guestAdmission: "exhausted" }).guestNote, /full today/);
});
test("Dot: announce transition-only, repeat silent", () => {
  assert.equal(fe1Announce("preview", "landing").messages.length, 1);
  assert.equal(fe1Announce("preview", "preview").messages.length, 0);
});

// Dot #207 second review (65e4258d) claim-recovery cases
const PEND = {
  step: "workspace",
  claimState: "pending",
  claimOperationId: "op1",
  claimAccountRef: "acct1",
  claimPreviewId: "prevA",
  claimRevision: "r1",
};
const MATCH = {
  accountBound: true,
  claimOperationId: "op1",
  accountRef: "acct1",
  previewId: "prevA",
  revision: "r1",
};
test("Dot2: delayed receipt must match operation/account/preview/revision", () => {
  for (const bad of [
    { claimOperationId: "op0" },
    { accountRef: "acct2" },
    { previewId: "prevB" },
    { revision: "r2" },
  ])
    assert.equal(fe1Next(PEND, { type: "claim_confirmed", ...MATCH, ...bad }).allowed, false);
  assert.equal(fe1Next(PEND, { type: "claim_confirmed", ...MATCH }).claimed, true);
});
test("Dot2: signed_in captures exact pending identity", () => {
  const s = fe1Next(
    { step: "signin_save", previewId: "prevA", expectedRevision: "r1" },
    { type: "signed_in", claimOperationId: "op1", accountRef: "acct1" },
  );
  assert.equal(s.claimOperationId, "op1");
  assert.equal(s.claimPreviewId, "prevA");
  assert.equal(s.claimRevision, "r1");
});
test("Dot2: claim_unknown read-only check confirms, no new attempt", () => {
  const u = { ...PEND, claimState: "unknown" };
  const chk = fe1Next(u, { type: "claim_check", ...MATCH });
  assert.equal(chk.allowed, true);
  assert.equal(chk.readOnly, true);
  assert.equal(chk.newAttempt, false);
  assert.equal(fe1Next(u, { type: "claim_confirmed", ...MATCH }).allowed, false);
  const c = fe1Next(u, { type: "claim_confirmed", ...MATCH, readOnly: true });
  assert.equal(c.claimed, true);
  assert.equal(c.newAttempt, false);
});
test("Dot2: unavailable guest beats stale zero, no generating without admission", () => {
  assert.match(
    fe1LandingCopy({ guestAdmission: "unavailable", guestRemaining: 0 }).guestNote,
    /aren't available/,
  );
  assert.equal(
    fe1Next(
      { step: "brief", guestAdmission: "unavailable", guestRemaining: 0 },
      { type: "confirm_brief" },
    ).allowed,
    false,
  );
  assert.equal(fe1Next({ step: "brief" }, { type: "confirm_brief" }).allowed, false);
  assert.equal(
    fe1Next(
      { step: "brief", guestAdmission: "confirmed", guestRemaining: 1 },
      { type: "confirm_brief" },
    ).step,
    "generating",
  );
  assert.equal(
    fe1Next({ step: "brief", signedIn: true }, { type: "confirm_brief" }).step,
    "generating",
  );
});

// Dot #207 follow-up (7be013ff): stale outcomes + one guest predicate
test("Dot3: stale claim_failed/unknown cannot overwrite newer claim", () => {
  for (const type of ["claim_failed", "claim_unknown"]) {
    const r = fe1Next(PEND, { type, ...MATCH, claimOperationId: "op0" });
    assert.equal(r.allowed, false, type);
    assert.equal(r.step, "workspace", type);
    assert.equal(r.reason, "stale_claim_outcome", type);
  }
  assert.equal(fe1Next(PEND, { type: "claim_unknown", ...MATCH }).claimState, "unknown");
  assert.equal(
    fe1Next({ ...PEND, claimState: "unknown" }, { type: "claim_failed", ...MATCH }).step,
    "preview",
  );
});
test("Dot3: one guest predicate, string/float/null counts rejected both places", () => {
  for (const rem of ["3", 1.5, null, 0, -1, NaN]) {
    assert.equal(
      fe1Next(
        { step: "brief", guestAdmission: "confirmed", guestRemaining: rem },
        { type: "confirm_brief" },
      ).allowed,
      false,
      String(rem),
    );
    assert.doesNotMatch(
      fe1LandingCopy({ guestAdmission: "confirmed", guestRemaining: rem }).sub,
      /No account needed/,
      String(rem),
    );
  }
  assert.equal(
    fe1Next(
      { step: "brief", guestAdmission: "confirmed", guestRemaining: 3 },
      { type: "confirm_brief" },
    ).step,
    "generating",
  );
});

// Admission responses belong to verified state, not the click payload.
// The names deliberately describe the release-critical conflict direction.
const click = (extra = {}) => ({ type: "confirm_brief", ...extra });
const brief = (extra = {}) => ({ step: "brief", ...extra });
const guest = { guestAdmission: "confirmed", guestRemaining: 2 };
const eventGuest = { guestAdmission: "confirmed", guestRemaining: 2, signedIn: true };
for (const [name, state] of [
  ["unverified state", {}],
  ["explicitly unavailable state", { guestAdmission: "unavailable", guestRemaining: 0 }],
  ["exhausted state", { guestAdmission: "exhausted", guestRemaining: 5 }],
  ["confirmed zero state", { guestAdmission: "confirmed", guestRemaining: 0 }],
  ["unverified signed-in hint", { signedIn: false }],
  ["truthy nonboolean sign-in", { signedIn: "true" }],
  ["numeric nonboolean sign-in", { signedIn: 1 }],
  ["unknown remaining allowance", { guestAdmission: "confirmed", guestRemaining: null }],
]) {
  test("stale permissive click cannot override " + name, () => {
    const displayed = brief(state);
    const result = fe1Next(displayed, click(eventGuest));
    assert.equal(result.allowed, false);
    assert.equal(result.step, "brief");
    assert.doesNotMatch(fe1LandingCopy(displayed).sub, /No account needed/);
  });
}
for (const [name, stale] of [
  ["unavailable event", { guestAdmission: "unavailable" }],
  ["zero-count event", { guestRemaining: 0 }],
  ["negative-count event", { guestRemaining: -1 }],
  ["exhausted event", { guestAdmission: "exhausted", guestRemaining: 0 }],
  ["false-signin event", { signedIn: false, guestAdmission: "unavailable" }],
]) {
  test("verified available guest is not denied or reclassified by " + name, () => {
    const displayed = brief(guest);
    const result = fe1Next(displayed, click(stale));
    assert.deepEqual(result, { step: "generating", allowed: true, guestAdmission: "confirmed" });
    assert.match(fe1LandingCopy(displayed).sub, /No account needed/);
  });
}
test("verified signed-in state can continue even when guest admission is unavailable", () => {
  const result = fe1Next(
    brief({ signedIn: true, guestAdmission: "unavailable", guestRemaining: 0 }),
    click({ signedIn: false }),
  );
  assert.deepEqual(result, { step: "generating", allowed: true });
});
test("unsafe integer allowance cannot be considered verified in action or copy", () => {
  const displayed = brief({
    guestAdmission: "confirmed",
    guestRemaining: Number.MAX_SAFE_INTEGER + 1,
  });
  assert.equal(fe1Next(displayed, click()).allowed, false);
  assert.doesNotMatch(fe1LandingCopy(displayed).sub, /No account needed/);
});
test("unavailable status has same actionable copy in landing and confirmation", () => {
  const displayed = brief({ guestAdmission: "unavailable", guestRemaining: 0 });
  const action = fe1Next(displayed, click());
  assert.equal(action.reason, "guest_unavailable");
  assert.equal(action.copy, fe1LandingCopy(displayed).guestNote);
});
test("exhausted status has same actionable copy in landing and confirmation", () => {
  const displayed = brief({ guestAdmission: "exhausted", guestRemaining: 0 });
  const action = fe1Next(displayed, click());
  assert.equal(action.reason, "guest_exhausted");
  assert.equal(action.copy, fe1LandingCopy(displayed).guestNote);
});
test("confirmed zero allowance has same exhausted copy in landing and confirmation", () => {
  const displayed = brief({ guestAdmission: "confirmed", guestRemaining: 0 });
  const action = fe1Next(displayed, click());
  assert.equal(action.reason, "guest_exhausted");
  assert.equal(action.copy, fe1LandingCopy(displayed).guestNote);
});
for (const [name, guestAdmission] of [
  ["absent", undefined],
  ["null", null],
  ["unknown", "unknown"],
  ["pending", "pending"],
  ["malformed", true],
]) {
  test("unverified " + name + " admission cannot label a stale zero exhausted", () => {
    const displayed = brief({ guestAdmission, guestRemaining: 0 });
    const landing = fe1LandingCopy(displayed);
    assert.equal(landing.guestNote, null);
    assert.doesNotMatch(landing.sub, /No account needed|full today/);
    const action = fe1Next(displayed, click({ guestAdmission: "exhausted", guestRemaining: 0 }));
    assert.equal(action.allowed, false);
    assert.equal(action.reason, "guest_admission_unverified");
    assert.match(action.copy, /couldn't confirm/);
    assert.doesNotMatch(action.copy, /full today/);
  });
}
test("nonboolean sign-in cannot skip sign-in-to-save even when event asserts it", () => {
  for (const signedIn of ["true", 1, {}, false, null]) {
    assert.equal(
      fe1Next({ step: "preview", signedIn }, { type: "request_save", signedIn: true }).step,
      "signin_save",
    );
  }
  assert.equal(
    fe1Next({ step: "preview", signedIn: true }, { type: "request_save" }).step,
    "workspace",
  );
});
test("click never reads admission fields and cannot mutate displayed state", () => {
  const displayed = Object.freeze(brief(guest));
  const event = Object.freeze({
    type: "confirm_brief",
    get guestAdmission() {
      throw Error("click must not be read");
    },
    get guestRemaining() {
      throw Error("click must not be read");
    },
    get signedIn() {
      throw Error("click must not be read");
    },
  });
  assert.equal(fe1Next(displayed, event).allowed, true);
  assert.deepEqual(displayed, brief(guest));
});
