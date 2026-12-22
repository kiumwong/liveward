import assert from "node:assert/strict";
import test from "node:test";

import {
  createAccountQuotaPresentation,
  isCanonicalQuotaView,
} from "../public/account-quota-presentation.mjs";

// LW-KEVIN-02 component tests (Kevin, Muse). These exercise the actual
// presentation module with canonical createAccountQuotaClient.readView()
// snapshots and typed account-generation outcomes, not test-local copy.

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
    this.parentNode = null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((item) => item !== child);
    child.parentNode = null;
    return child;
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  click() {
    if (this.disabled || this.hidden) return;
    for (const listener of this.listeners.get("click") ?? []) listener();
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  findAll(tagName) {
    const found = [];
    for (const child of this.children) {
      if (child.tagName === tagName) found.push(child);
      found.push(...child.findAll(tagName));
    }
    return found;
  }
}

function makeRoot() {
  const doc = {
    activeElement: null,
    createElement(tagName) {
      return new FakeElement(tagName, doc);
    },
  };
  return new FakeElement("div", doc);
}

const knownView = (overrides = {}) => ({
  status: "known",
  known: true,
  observedAtMs: 1_767_225_600_000,
  resetAtUtc: "2026-12-22T00:00:00.000Z",
  generateCap: 2,
  generateRemaining: 1,
  refineCap: 3,
  refineRemaining: 3,
  sharedAttemptCap: 25,
  sharedAttemptsRemaining: 20,
  sharedComputeExhausted: false,
  inFlight: false,
  guestGenerationEnabled: false,
  ...overrides,
});

function setup(ports = {}) {
  const root = makeRoot();
  const calls = { check: 0, stop: 0 };
  const presentation = createAccountQuotaPresentation({
    root,
    onCheckAgain: ports.onCheckAgain ?? (() => (calls.check += 1)),
    onStopWaiting: ports.onStopWaiting ?? (() => (calls.stop += 1)),
  });
  const [message] = presentation.element.findAll("P");
  const [checkButton, stopButton] = presentation.element.findAll("BUTTON");
  return { root, calls, presentation, message, checkButton, stopButton };
}

test("known view shows separate counts and exact midnight UTC policy", () => {
  const { presentation, message, checkButton, stopButton } = setup();
  presentation.render(knownView());
  assert.match(message.textContent, /1 of 2 generations/);
  assert.match(message.textContent, /3 of 3 refinements remaining today/);
  assert.match(
    message.textContent,
    /You have 2 website generations and 3 whole-site refinements per day\./,
  );
  assert.match(message.textContent, /Daily limits reset at midnight UTC\./);
  assert.equal(checkButton.hidden, true);
  assert.equal(stopButton.hidden, true);
  assert.equal(message.getAttribute("role"), "status");
  assert.equal(message.getAttribute("aria-live"), "polite");
});

test("generation and refinement exhaustion stay independent", () => {
  const { presentation, message } = setup();
  presentation.render(knownView({ generateRemaining: 0 }));
  assert.match(message.textContent, /used today's 2 website generations/);
  assert.match(message.textContent, /3 of 3 refinements remaining/);
  presentation.render(knownView({ refineRemaining: 0 }));
  assert.match(message.textContent, /used today's 3 whole-site refinements/);
  assert.match(message.textContent, /1 of 2 generations/);
});

test("shared attempts and compute are shared capacity, not personal limits", () => {
  const { presentation, message } = setup();
  presentation.render(knownView({ sharedAttemptsRemaining: 0 }));
  assert.match(message.textContent, /shared daily capacity has been reached/);
  presentation.render(knownView({ sharedComputeExhausted: true }));
  assert.match(message.textContent, /shared daily capacity has been reached/);
  assert.match(message.textContent, /Try again after midnight UTC/);
});

test("unknown view invents no numbers or reset claim and offers check again", () => {
  const { presentation, message, checkButton, calls } = setup();
  presentation.render({ status: "unknown", known: false });
  assert.equal(
    message.textContent,
    "We couldn't verify your remaining usage. Check again.",
  );
  assert.doesNotMatch(message.textContent, /\d/);
  assert.doesNotMatch(message.textContent, /midnight/);
  assert.equal(checkButton.hidden, false);
  checkButton.focus();
  checkButton.click();
  assert.equal(calls.check, 1);
});

test("non-canonical views are rejected as unknown", () => {
  assert.equal(isCanonicalQuotaView(knownView()), true);
  assert.equal(isCanonicalQuotaView(knownView({ generateCap: 5 })), false);
  assert.equal(
    isCanonicalQuotaView(knownView({ guestGenerationEnabled: true })),
    false,
  );
  assert.equal(
    isCanonicalQuotaView(knownView({ generateRemaining: 9 })),
    false,
  );
  assert.equal(isCanonicalQuotaView(null), false);
  const { presentation, message } = setup();
  presentation.render(knownView({ generateCap: 5, generateRemaining: 5 }));
  assert.doesNotMatch(message.textContent, /5 of/);
});

test("typed limit outcomes map to honest independent copy", () => {
  const { presentation, message } = setup();
  presentation.render(knownView(), {
    status: "limit",
    reason: "personal_generate",
  });
  assert.match(message.textContent, /used today's 2 website generations/);
  presentation.render(knownView(), {
    status: "limit",
    reason: "personal_refine",
  });
  assert.match(message.textContent, /used today's 3 whole-site refinements/);
  presentation.render(knownView(), {
    status: "limit",
    reason: "shared_compute",
  });
  assert.match(message.textContent, /shared daily capacity/);
});

test("active state offers stop waiting once and preserves draft wording", () => {
  const { presentation, message, stopButton, calls } = setup();
  presentation.render(knownView({ inFlight: true }));
  assert.match(message.textContent, /already in progress/);
  assert.equal(stopButton.hidden, false);
  stopButton.focus();
  stopButton.click();
  stopButton.click();
  assert.equal(calls.stop, 1);
  assert.match(message.textContent, /previous draft is unchanged/);
  assert.match(message.textContent, /may still count toward your limit/);
});

test("stopped-waiting unknown outcome keeps preserved-draft copy", () => {
  const { presentation, message } = setup();
  presentation.render(
    { status: "unknown", known: false },
    { status: "unknown" },
    { stoppedWaiting: true },
  );
  assert.match(message.textContent, /couldn't confirm the result/);
  assert.match(message.textContent, /previous draft is unchanged/);
});

test("check again cannot duplicate while a request is pending", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let checks = 0;
  const { presentation, checkButton } = setup({
    onCheckAgain: () => {
      checks += 1;
      return pending;
    },
  });
  presentation.render({ status: "unknown", known: false });
  checkButton.click();
  checkButton.click();
  assert.equal(checks, 1);
  assert.equal(checkButton.disabled, true);
  release();
  await pending;
  await Promise.resolve();
  assert.equal(checkButton.disabled, false);
});

test("stale check completion does not revive an invalidated view", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const { presentation, message, checkButton } = setup({
    onCheckAgain: () => pending,
  });
  presentation.render({ status: "unknown", known: false });
  checkButton.click();
  presentation.render(knownView());
  const current = message.textContent;
  release();
  await pending;
  await Promise.resolve();
  assert.equal(message.textContent, current);
  assert.match(message.textContent, /1 of 2 generations/);
});

test("responsive and focus styles cover narrow and wide layouts", () => {
  const { presentation } = setup();
  const [style] = presentation.element.findAll("STYLE");
  assert.match(style.textContent, /max-width:100%/);
  assert.match(style.textContent, /@media \(max-width:480px\)/);
  assert.match(style.textContent, /min-height:44px/);
  assert.match(style.textContent, /:focus-visible/);
  assert.equal(presentation.element.getAttribute("aria-label"), "Daily usage");
});

test("no rendered copy uses forbidden token, guest, pilot, or stale caps", () => {
  const { presentation, message } = setup();
  const renders = [
    () => presentation.render(knownView()),
    () => presentation.render(knownView({ generateRemaining: 0 })),
    () => presentation.render({ status: "unknown", known: false }),
    () =>
      presentation.render(knownView(), {
        status: "limit",
        reason: "shared_attempts",
      }),
  ];
  for (const render of renders) {
    render();
    assert.doesNotMatch(message.textContent, /guest|pilot|token/i);
    assert.doesNotMatch(message.textContent, /local midnight/i);
    assert.doesNotMatch(message.textContent, /\b5\b.*per day/i);
  }
});

test("explicit root and callback ports are required", () => {
  assert.throws(() => createAccountQuotaPresentation({}), /ports required/);
  assert.throws(
    () =>
      createAccountQuotaPresentation({
        root: makeRoot(),
        onCheckAgain: () => {},
      }),
    /ports required/,
  );
});

test("check completion after a newer render re-enables the current control", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const { presentation, message, checkButton } = setup({
    onCheckAgain: () => pending,
  });
  presentation.render({ status: "unknown", known: false });
  checkButton.click();
  presentation.render(
    { status: "unknown", known: false },
    { status: "unknown" },
  );
  assert.equal(checkButton.disabled, true);
  release();
  await pending;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(checkButton.hidden, false);
  assert.equal(checkButton.disabled, false);
  assert.match(message.textContent, /couldn't verify/);
});

test("rejected check-again callback is handled and control recovers", async () => {
  const { presentation, checkButton } = setup({
    onCheckAgain: () => Promise.reject(new Error("offline")),
  });
  presentation.render({ status: "unknown", known: false });
  checkButton.click();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(checkButton.disabled, false);
});

test("identity invalidation suppresses previously known account numbers", () => {
  const { presentation, message, checkButton } = setup();
  presentation.render(knownView());
  assert.match(message.textContent, /1 of 2 generations/);
  presentation.render(knownView(), { status: "session_changed" });
  assert.doesNotMatch(message.textContent, /1 of 2|3 of 3|midnight/);
  assert.match(message.textContent, /session changed/i);
  assert.equal(checkButton.hidden, false);
  presentation.render(knownView(), { status: "sign_in_required" });
  assert.doesNotMatch(message.textContent, /1 of 2|3 of 3|midnight/);
  assert.match(message.textContent, /Sign in/);
});

test("stop waiting is idempotent per active operation across re-renders", () => {
  const { presentation, message, stopButton, calls } = setup();
  presentation.render(knownView({ inFlight: true }));
  stopButton.click();
  assert.equal(calls.stop, 1);
  presentation.render(knownView({ inFlight: true }));
  assert.equal(stopButton.hidden, true);
  stopButton.hidden = false;
  stopButton.disabled = false;
  stopButton.click();
  assert.equal(calls.stop, 1);
  assert.match(message.textContent, /previous draft is unchanged/);
  presentation.render(knownView({ inFlight: false }));
  presentation.render(knownView({ inFlight: true }));
  assert.equal(stopButton.hidden, false);
  stopButton.click();
  assert.equal(calls.stop, 2);
});

test("focus moves to status when the focused button hides", () => {
  const { root, presentation, message, checkButton, stopButton } = setup();
  presentation.render({ status: "unknown", known: false });
  checkButton.focus();
  presentation.render(knownView());
  assert.equal(checkButton.hidden, true);
  assert.equal(root.ownerDocument.activeElement, message);
  assert.equal(message.getAttribute("tabindex"), "-1");
  presentation.render(knownView({ inFlight: true }));
  stopButton.focus();
  stopButton.click();
  assert.equal(stopButton.hidden, true);
  assert.equal(root.ownerDocument.activeElement, message);
});
