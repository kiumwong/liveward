// #226 Create status-visibility regression (Kevin, 2026-12-26):
// founder reported "no next screen" after Create on live v116.
// The pending/error state must be prominent, the Create label must
// show progress and survive re-sync, inspiration checking must
// announce + disable, and failures must carry error state — all
// through the single existing live region.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (f) => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
const landing = read("lw-landing.mjs");
const html = read("index.html");
const css = read("style.css");

test("announce carries a visual state on the single live region", () => {
  assert.match(landing, /const announce = \(msg, state = ""\) => \{/);
  assert.match(landing, /createStatus\.dataset\.state = state;/);
  const writes = landing.match(/status\.textContent =/g) ?? [];
  assert.equal(writes.length, 1); // sr-only fallback only
  assert.match(html, /class="lw-landing-minor lw-landing-create-status"/);
  assert.match(html, /id="lw-landing-create-status"[^>]*role="status"/s);
});

test("Create label shows progress and survives sync() during creation", () => {
  assert.match(landing, /start\.textContent = creating\s+\? "Creating your website…"/);
  const pending = landing.match(/announce\(\s+"Creating your website… this can take/g) ?? [];
  assert.equal(pending.length, 1); // generation fallback; joined path uses #245 screen
  const scrolls = landing.match(/createStatus\?\.scrollIntoView/g) ?? [];
  assert.equal(scrolls.length, 1); // generation fallback only
});

test("inspiration check announces, disables Create, then restores", () => {
  const check = landing.slice(landing.indexOf("async function checkInspiration"));
  const body = check.slice(0, check.indexOf("start.onclick"));
  assert.match(body, /start\.disabled = true;/);
  assert.match(body, /announce\("Checking your inspiration websites\\u2026", "pending"\)/);
  assert.match(body, /start\.removeAttribute\("aria-busy"\);\s+sync\(\);/);
  assert.match(body, /"error",\s+\);/);
});

test("generation failures get error state, success stays neutral", () => {
  // Joined path: failure reason/state render on #245 progress screen.
  assert.match(landing, /mapCreateOutcome\(r, \{ attemptId \}\)/);
  assert.match(landing, /r\?\.ok \? "" : "error"/);
});

test("pending/error status is prominent, not a 12px footnote", () => {
  assert.match(css, /\.lw-landing-create-status\[data-state="pending"\]/);
  assert.match(css, /\.lw-landing-create-status\[data-state="error"\]/);
  const block = css.slice(css.indexOf('.lw-landing-create-status[data-state="pending"]'));
  assert.match(block.slice(0, 400), /font-size: 15px;/);
  assert.match(block.slice(0, 400), /font-weight: 600;/);
});

test("signed-in note hides once Create starts, returns on brief edit", () => {
  // Job 8108215199: "Nothing is created until you choose Create
  // website." contradicted the pending/error status during the
  // wait and after a counted failure.
  assert.match(landing, /let createAttempted = false;/);
  assert.match(landing, /note\.hidden = createAttempted;/);
  const starts = landing.match(/createAttempted = true;\s+syncMinorNote\(\);/g) ?? [];
  // consent path + generation path + an attempt resumed after a reload (#245)
  assert.equal(starts.length, 3);
  assert.match(
    landing,
    /brief\.addEventListener\("input", \(\) => \{\s+if \(!creating\) \{\s+createAttempted = false;/,
  );
  // refreshRetentionNote() re-applies suppression via syncMinorNote();
  // setSignedIn re-applies suppression so an account re-check
  // cannot resurrect the contradictory line mid-attempt.
  const signed = landing.slice(landing.indexOf("function setSignedIn"));
  assert.match(signed.slice(0, signed.indexOf("// Wiring")), /refreshRetentionNote\(\);\s+\}/);
});
