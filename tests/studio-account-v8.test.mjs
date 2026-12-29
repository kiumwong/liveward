import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("V8 account card retains the actual provider controls and fixed return destinations", () => {
  const html = read("public/sign-in.html");
  assert.match(html, /Welcome to Liveward/);
  assert.match(
    html,
    /Sign in or create an account to save your work and pick up where you left off\./,
  );
  assert.match(
    html,
    /id="beginSignIn" type="button" hidden>[\s\S]*?<span>Continue with Google<\/span>/,
  );
  for (const id of ["accountStatus", "botChallenge", "googleContinue", "cancelSignIn"])
    assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /id="returnStudio" href="\/"/);
  assert.match(html, /<svg\s+aria-hidden="true"/);
  assert.match(html, /id="returnProjects" href="\/#my-websites" hidden/);
  assert.match(html, /href="\/privacy.html">Privacy and support/);
  assert.doesNotMatch(html, /Demo verification|Sign-in preview|Prototype settings/);
});

test("account card styling is scoped and its real browser fixture serves the additional asset", () => {
  const css = read("public/studio-account-v8.css");
  assert.match(css, /body\.studio-account-v8/);
  assert.match(css, /max-width: 470px/);
  assert.match(css, /padding: 32px/);
  assert.match(css, /font-size: 28px/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /min-height: 44px/);
  assert.match(read("public/sign-in.html"), /href="\/studio-account-v8.css"/);
  assert.match(read("scripts/browser-public-auth.mjs"), /"studio-account-v8.css"/);
});
