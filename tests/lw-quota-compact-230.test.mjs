// #230 compact quota line (Kevin, 2026-12-29): one truthful shared
// line for the two distinct server-confirmed buckets, never summed
// into "credits"; reset detail secondary while generations remain,
// in-line when generation is exhausted; checking/unavailable show no
// counts or reset claim.
import test from "node:test";
import assert from "node:assert/strict";
import { quotaViewModel } from "../public/lw-landing-create.mjs";

const resetAtUtc = "2026-12-30T00:00:00.000Z";
const known = (over = {}) => ({
  known: true,
  generateRemaining: 1,
  refineRemaining: 3,
  resetAtUtc,
  ...over,
});

test("known positive: compact distinct buckets, no reset in primary line", () => {
  const v = quotaViewModel(known());
  assert.equal(v.copy, "1 generation left · 3 refinements left");
  assert.equal(v.canGenerate, true);
  assert.match(v.resetCopy, /^Resets /); // secondary detail retained
  assert.doesNotMatch(v.copy, /credits|of 2|of 3|Resets/);
});

test("pluralization and zero refinement bucket", () => {
  assert.equal(
    quotaViewModel(known({ generateRemaining: 2, refineRemaining: 1 })).copy,
    "2 generations left · 1 refinement left",
  );
  assert.equal(
    quotaViewModel(known({ refineRemaining: 0 })).copy,
    "1 generation left · No refinements left",
  );
});

test("generation exhausted: names blocked operation, reset, idea kept", () => {
  const v = quotaViewModel(known({ generateRemaining: 0, refineRemaining: 2 }));
  assert.match(v.copy, /^No generations left · 2 refinements left\./);
  assert.match(v.copy, /Creating is unavailable until the reset\./);
  assert.match(v.copy, /Resets /);
  assert.match(v.copy, /Your idea is kept\.$/);
  assert.equal(v.canGenerate, false);
});

test("shared allowance out: creating unavailable even with personal counts", () => {
  const v = quotaViewModel(known({ sharedAttemptsRemaining: 0 }));
  assert.match(v.copy, /Creating is unavailable — today's shared allowance is used up\./);
  assert.match(v.copy, /Resets /);
  assert.equal(v.canGenerate, false);
});

test("checking and unavailable: neutral, no counts, no reset claim", () => {
  const checking = quotaViewModel(null);
  assert.equal(checking.copy, "Checking your remaining allowance…");
  assert.equal(checking.resetCopy, "");
  const unavailable = quotaViewModel(null, { state: "unavailable" });
  assert.doesNotMatch(unavailable.copy, /\d|Resets/);
  assert.equal(unavailable.resetCopy, "");
});

test("malformed known view degrades to unavailable, never rendered", () => {
  for (const bad of [
    known({ generateRemaining: 5 }),
    known({ refineRemaining: -1 }),
    known({ generateRemaining: 1.5 }),
  ]) {
    const v = quotaViewModel(bad);
    assert.equal(v.known, false);
    assert.equal(v.state, "unavailable");
    assert.doesNotMatch(v.copy, /\d/);
  }
});

// Dot 8192370228 gap 2: the actual signed-in Create presenter
// (#joinQuota) must use the same buckets + reset, and clear both
// on unknown / identity switch.
import { createAccountQuotaPresentation } from "../public/join/kevin-account-quota-presentation.mjs";
class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attrs = {};
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.className = "";
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
  addEventListener() {}
  focus() {}
  remove() {}
}
test("mounted presenter: buckets + reset; refine=0; unknown/switch clear", () => {
  const doc = { createElement: (t) => new El(t), activeElement: null };
  const root = new El("div");
  root.ownerDocument = doc;
  const p = createAccountQuotaPresentation({
    root,
    onCheckAgain: async () => {},
    onStopWaiting: async () => true,
  });
  const text = () => {
    const out = [];
    const walk = (e) => {
      out.push(e.textContent || "");
      e.children.forEach(walk);
    };
    walk(p.element);
    return out.join(" ");
  };
  const view = {
    status: "known",
    known: true,
    generateCap: 2,
    generateRemaining: 1,
    refineCap: 3,
    refineRemaining: 0,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: 20,
    sharedComputeExhausted: false,
    inFlight: false,
    guestGenerationEnabled: false,
    resetAtUtc: "2026-12-30T00:00:00.000Z",
    observedAtMs: Date.parse("2026-12-29T23:59:00Z"),
  };
  p.render(view);
  assert.match(text(), /1 generation left · No refinements left\./);
  assert.match(text(), /Resets .*\(midnight UTC\)\./);
  assert.doesNotMatch(
    text(),
    /of 2 generations|of 3 refinements|credits|2 generations \+ 3 refinements/,
  );
  assert.equal(text().split("(midnight UTC).").length - 1, 1);
  p.render(view, { status: "session_changed" });
  assert.doesNotMatch(text(), /generation left|midnight UTC/);
  p.render(null);
  assert.match(text(), /couldn't verify/);
  assert.doesNotMatch(text(), /generation left|midnight UTC/);
});
