import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAccountQuotaPresentation } from "../public/join/kevin-account-quota-presentation.mjs";
import { createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

// Dot 8119826445 supporting UX correction: same-identity quota
// checking flicker, signed-out quota notice, landing Privacy footer.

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
  focus() {
    this.focused = true;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    this.blurred = true;
  }
  remove() {}
}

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
  resetAtUtc: "2026-12-28T00:00:00.000Z",
  observedAtMs: Date.parse("2026-12-27T23:59:00Z"),
};
const identity = (ref) => ({
  verified: true,
  accountRef: "w1_" + ref.repeat(43),
  expiresAt: Date.now() + 3600_000,
});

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
  return { p, allText, root, doc };
}

test("same-identity refresh keeps known quota copy; failure still replaces it", async () => {
  const { p, allText } = fixture();
  let resolveRefresh;
  let view = known;
  const client = {
    readView: () => view,
    refresh: async () => ({ status: "updated" }),
    clear: () => {
      view = null;
    },
  };
  const adapter = createQuotaFetchAdapter({
    quotaClient: client,
    presentation: p,
    getIdentity: () => identity("a"),
  });
  assert.equal((await adapter.refresh()).known, true);
  assert.match(allText(), /1 generation left/);
  client.refresh = () =>
    new Promise((resolve) => {
      resolveRefresh = resolve;
    });
  const pending = adapter.refresh();
  // No checking flicker while the same identity revalidates.
  assert.match(allText(), /1 generation left/);
  assert.doesNotMatch(allText(), /Checking your remaining usage/);
  resolveRefresh({ status: "unknown" });
  assert.equal((await pending).known, false);
  // Genuine failure is not masked by the kept copy.
  assert.match(allText(), /couldn't verify/);
  assert.doesNotMatch(allText(), /1 generation left/);
});

test("identity change mid-refresh clears the previous account's counts", async () => {
  const { p, allText } = fixture();
  let current = identity("a");
  let resolveRefresh;
  let view = known;
  const client = {
    readView: () => view,
    refresh: async () => ({ status: "updated" }),
    clear: () => {
      view = null;
    },
  };
  const adapter = createQuotaFetchAdapter({
    quotaClient: client,
    presentation: p,
    getIdentity: () => current,
  });
  await adapter.refresh();
  assert.match(allText(), /1 generation left/);
  client.refresh = () =>
    new Promise((resolve) => {
      resolveRefresh = resolve;
    });
  const pending = adapter.refresh();
  current = identity("b");
  resolveRefresh({ status: "updated" });
  const result = await pending;
  assert.equal(result.stale, true);
  assert.equal(result.reason, "identity");
  assert.doesNotMatch(allText(), /1 generation left/);
});

test("signed-out quota notice hides and is not announced; known view unhides", async () => {
  const { p, allText } = fixture();
  const announcements = [];
  let outcome = { status: "sign_in_required" };
  const adapter = createQuotaFetchAdapter({
    quotaClient: { readView: () => null, refresh: async () => outcome, clear: () => {} },
    presentation: p,
    announce: (m) => announcements.push(m),
    getIdentity: () => null,
  });
  await adapter.refresh();
  assert.equal(p.element.hidden, true);
  assert.equal(announcements.length, 0);
  outcome = { status: "updated" };
  const adapter2 = createQuotaFetchAdapter({
    quotaClient: { readView: () => known, refresh: async () => outcome, clear: () => {} },
    presentation: p,
    getIdentity: () => identity("a"),
  });
  await adapter2.refresh();
  assert.equal(p.element.hidden, false);
  assert.match(allText(), /1 generation left/);
});

test("shared footer carries the existing Explore and Privacy links, no placeholder terms", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const footer = html.match(/<footer class="lw-studio-footer"[\s\S]*?<\/footer>/)?.[0];
  assert.ok(footer);
  assert.match(
    footer,
    /<nav[^>]*aria-label="Explore"[^>]*>\s*<h2>Explore<\/h2>\s*<button[^>]*>Templates<\/button>\s*<button[^>]*>Inspiration<\/button>\s*<button[^>]*>Feature library<\/button>\s*<\/nav>/,
  );
  assert.match(footer, /href="\/privacy\.html">Privacy<\/a>/);
  assert.doesNotMatch(html.slice(html.indexOf('id="lw-landing-root"')), /Terms of (service|use)/i);
  const css = readFileSync(new URL("../public/lw-shell-footer.css", import.meta.url), "utf8");
  assert.match(css, /\.lw-studio-footer button,\s*\.lw-studio-footer a \{[^}]*min-height: 44px;/);
});

test("initial mount starts hidden; no-identity paths render sign_in_required", async () => {
  const { p, allText } = fixture();
  // Before any render: no empty notice, no stray buttons.
  assert.equal(p.element.hidden, true);
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => null,
      refresh: async () => ({ status: "unknown" }),
      clear: () => {},
    },
    presentation: p,
    getIdentity: () => null,
  });
  // The actual signed-out transition in studio-join.
  adapter.renderOutcome({ status: "sign_in_required" });
  assert.equal(p.element.hidden, true);
  // Sign-in unhides with the known view.
  const adapter2 = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => known,
      refresh: async () => ({ status: "updated" }),
      clear: () => {},
    },
    presentation: p,
    getIdentity: () => identity("a"),
  });
  await adapter2.refresh();
  assert.equal(p.element.hidden, false);
  assert.match(allText(), /1 generation left/);
  // Regression pin (Dot 8122706818): both no-verified-identity paths
  // in studio-join must present sign_in_required, never unknown.
  const join = readFileSync(new URL("../public/join/studio-join.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(join, /renderOutcome\(\{ status: "unknown" \}\)/);
  assert.equal(join.match(/renderOutcome\(\{ status: "sign_in_required" \}\)/g)?.length, 2);
});

test("signed-out hide rescues focus from quota controls to the root", () => {
  const { p, root, doc } = fixture();
  p.render(null, { status: "unknown" });
  assert.equal(p.element.hidden, false);
  const checkButton = p.element.children.find((el) => el.textContent === "Check again");
  assert.ok(checkButton, "the actual Check again control exists");
  doc.activeElement = checkButton;
  p.render(null, { status: "sign_in_required" });
  assert.equal(p.element.hidden, true);
  // Focus is not stranded inside the hidden section or on <body>:
  // it lands on the root container at the notice's tab position.
  assert.equal(root.focused, true);
  assert.equal(root.attrs.tabindex, "-1");
  assert.equal(doc.activeElement, root);
  // Focus elsewhere is never stolen by a signed-out render.
  const { p: p2, root: root2, doc: doc2 } = fixture();
  p2.render(null, { status: "unknown" });
  doc2.activeElement = { tagName: "input" };
  p2.render(null, { status: "sign_in_required" });
  assert.equal(root2.focused, undefined);
});

test("signed-out render clears stale quota announcement; sign-in re-announces", async () => {
  const { p } = fixture();
  const announcements = [];
  let clears = 0;
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => known,
      refresh: async () => ({ status: "updated" }),
      clear: () => {},
    },
    presentation: p,
    announce: (m) => announcements.push(m),
    clearAnnouncement: () => {
      clears += 1;
      return true;
    },
    getIdentity: () => identity("a"),
  });
  await adapter.refresh();
  assert.equal(announcements.length, 1);
  const clearsBefore = clears;
  adapter.renderOutcome({ status: "sign_in_required" });
  // No new announcement signed out, and the stale quota copy is
  // cleared from the live region instead of lingering.
  assert.equal(announcements.length, 1);
  assert.equal(clears, clearsBefore + 1);
  assert.equal(p.element.hidden, true);
  // Dedupe was reset: the same known view announces again on return.
  await adapter.refresh();
  assert.equal(announcements.length, 2);
  assert.equal(p.element.hidden, false);
});
