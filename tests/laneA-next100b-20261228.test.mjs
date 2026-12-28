import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAccountQuotaPresentation } from "../public/join/kevin-account-quota-presentation.mjs";
import { fe4Quota } from "../public/r92-fe4.mjs";
import { LW_STARTERS, starterMatchesSearch } from "../public/lw-landing-data.mjs";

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
    resetAtUtc: "2026-12-29T00:00:00.000Z",
  };
  return { p, known };
}

test("Dot 8148354933: signed-out session_changed stays hidden; genuine change after known shows", () => {
  const { p, known } = fixture();
  p.render(null, { status: "session_changed" });
  assert.equal(p.element.hidden, true, "initial signed-out: no stranded notice");
  p.render(known);
  assert.equal(p.element.hidden, false);
  p.render(known, { status: "session_changed" });
  assert.equal(p.element.hidden, false, "genuine change surfaces");
  p.render(null, { status: "sign_in_required" });
  assert.equal(p.element.hidden, true);
  p.render(null, { status: "session_changed" });
  assert.equal(p.element.hidden, true, "return signed-out stays hidden");
});

test("fe4 reset copy: exact local, never raw timestamp, invalid claims nothing", () => {
  const base = { known: true, personalRemaining: 1, sharedRemaining: 5 };
  const ok = fe4Quota({ ...base, resetAtUtc: "2026-12-29T00:00:00.000Z" });
  assert.match(
    ok.resetCopy,
    /^Resets \w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M \w+ \(midnight UTC\)\.$/,
  );
  assert.ok(!ok.resetCopy.includes("2026-12-29"));
  assert.equal(fe4Quota({ ...base, resetAtUtc: "not-a-date" }).resetCopy, null);
  assert.equal(fe4Quota({ ...base, resetAtUtc: null }).resetCopy, null);
});

test("meta/OG honesty, 44px targets, inspiration/publishing-off copy", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const landing = readFileSync(new URL("../public/lw-landing.mjs", import.meta.url), "utf8");
  assert.match(html, /name="theme-color" content="#214d41"/);
  assert.match(html, /name="twitter:card" content="summary"/);
  assert.ok(!/og:description"[^>]*publish/i.test(html), "OG must not claim publishing");
  assert.match(css, /\.reference-features label \{[^}]*min-height: 44px/);
  assert.match(css, /#lw-landing-clear-search \{[^}]*min-height: 44px/);
  assert.ok(html.includes("Publishing isn't available yet"));
  assert.ok(landing.includes("Inspiration isn't available yet"));
});

test("template search accent-insensitive (Job 8147884842) incl. empty state source", () => {
  const cafe = LW_STARTERS.find((t) => /caf/i.test(t.type + t.example + t.note));
  assert.ok(cafe, "a café starter exists");
  assert.equal(starterMatchesSearch(cafe, "cafe"), true);
  assert.equal(starterMatchesSearch(cafe, "  CAFÉ "), true);
  assert.equal(starterMatchesSearch(cafe, ""), true);
  assert.equal(starterMatchesSearch(cafe, "zzzz-no-match"), false);
});

test("d430 reconcile preserves inspiration reference selection", async () => {
  const landing = readFileSync(new URL("../public/lw-landing.mjs", import.meta.url), "utf8");
  // Restored references keep their authorization (serving #251
  // behaviour) while evidence state resets to pending.
  assert.match(
    landing,
    /authorized: r\.authorized === true,\s*\n\s*\/\/ Evidence is never persisted/,
  );
  const { loadInspirationFlag, loadLandingFlag } = await import(
    "../public/studio-landing-config-client.mjs"
  );
  const ok = (body) => async (path) => {
    assert.equal(path, "/api/studio/inspiration-config");
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  };
  assert.equal(await loadInspirationFlag({ fetchFn: ok('{"inspirationEnabled":true}') }), true);
  assert.equal(await loadInspirationFlag({ fetchFn: ok('{"r92LandingEnabled":true}') }), false);
  assert.equal(typeof loadLandingFlag, "function");
});
