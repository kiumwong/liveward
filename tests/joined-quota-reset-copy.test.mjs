import assert from "node:assert/strict";
import test from "node:test";
import { createAccountQuotaPresentation } from "../public/join/kevin-account-quota-presentation.mjs";
import { createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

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
function fixture() {
  const doc = { createElement: (t) => new El(t), activeElement: null };
  const root = new El("div");
  root.ownerDocument = doc;
  const p = createAccountQuotaPresentation({
    root,
    onCheckAgain: async () => {},
    onStopWaiting: async () => true,
  });
  const allText = () => {
    const out = [];
    const walk = (e) => {
      out.push(e.textContent || "");
      e.children.forEach(walk);
    };
    walk(p.element);
    return out.join(" ");
  };
  const known = {
    status: "known",
    known: true,
    generateCap: 2,
    generateRemaining: 1,
    refineCap: 3,
    refineRemaining: 2,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: 20,
    sharedComputeExhausted: false,
    inFlight: false,
    guestGenerationEnabled: false,
    resetAtUtc: "2026-12-23T00:00:00.000Z",
    observedAtMs: Date.parse("2026-12-22T23:59:00Z"),
  };

  const reset = p.element.children.find((e) => e.className === "lw-visually-hidden");
  assert.ok(reset);
  return { p, known, allText, reset };
}
test("Kevin quota presentation: compact copy, accessible UTC explanation, stale reset cleared", () => {
  const { p, known, allText, reset } = fixture();
  p.render(known);
  assert.equal(reset.hidden, false);

  assert.ok(!allText().includes("2026-12-23"), "raw ISO must not render");
  assert.ok(!allText().includes("Next verified reset"), "reset detail label must not render");
  assert.ok(allText().includes("Resets daily."), "frozen visible copy present");
  assert.ok(
    allText().includes("Daily limits reset at midnight UTC."),
    "accessible human detail present",
  );
  assert.ok(allText().includes("1 of 2 generations"), "counts still render");
  p.render(known, { status: "session_changed" });
  assert.ok(
    !allText().includes("2026-12-23") &&
      !allText().includes("1 of 2") &&
      !allText().includes("midnight UTC"),
    "session change clears counts+reset",
  );
  p.render(null);
  assert.ok(allText().includes("couldn't verify"), "unknown copy");
  assert.ok(!allText().includes("midnight UTC"), "unknown presents no reset claim");
  assert.equal(reset.hidden, true);
  assert.equal(reset.textContent, "");
});

test("actual joined adapter never repaints old counts or reset after a failed refresh and identity switch", async () => {
  const { p, known, allText, reset } = fixture();
  let resolveRefresh;
  let view = known;
  const client = {
    readView: () => view,
    refresh: async () => ({ status: "updated" }),
    clear: () => {
      view = null;
    },
  };
  const adapter = createQuotaFetchAdapter({ quotaClient: client, presentation: p });
  assert.equal((await adapter.refresh()).known, true);
  assert.match(allText(), /Daily limits reset at midnight UTC/);
  assert.doesNotMatch(allText(), /2026-12-23|Next verified reset/);
  client.refresh = async () => ({ status: "unknown" });
  assert.equal((await adapter.refresh()).known, false);
  assert.equal(reset.hidden, true);
  assert.doesNotMatch(allText(), /1 of 2 generations|midnight UTC/);
  client.refresh = async () => ({ status: "updated" });
  assert.equal((await adapter.refresh()).known, true);
  client.refresh = () =>
    new Promise((resolve) => {
      resolveRefresh = resolve;
    });
  const pending = adapter.refresh();
  assert.equal(reset.hidden, true);
  assert.equal(reset.textContent, "");
  assert.doesNotMatch(allText(), /1 of 2 generations|midnight UTC/);
  adapter.identitySwitch();
  view = known;
  resolveRefresh({ status: "updated" });
  assert.equal((await pending).stale, true);
  assert.equal(reset.hidden, true);
  assert.doesNotMatch(allText(), /1 of 2 generations|midnight UTC/);
});

test("quota presentation rejects non-midnight reset and announces shared exhaustion once", () => {
  const { p, known, allText, reset } = fixture();
  p.render({ ...known, sharedAttemptsRemaining: 0, sharedComputeExhausted: true });
  assert.equal(allText().split("Liveward's shared daily capacity has been reached.").length - 1, 1);
  p.render({ ...known, sharedComputeExhausted: true });
  assert.equal(allText().split("Liveward's shared daily capacity has been reached.").length - 1, 1);
  p.render({ ...known, resetAtUtc: "2026-12-23T00:01:00.000Z" });
  assert.equal(reset.hidden, true);
  assert.doesNotMatch(allText(), /midnight UTC|1 of 2 generations/);
});
