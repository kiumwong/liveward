// Slice Q regressions (ChatGPT + Kevin review, PR #234): dashboard
// routes through the showStage single owner, template focus uses a
// stable data index in the search-filtered gallery, status messages
// announce through the one live region, and a same-account token
// refresh does not false-fence Create.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { landingIdentityKey } from "../public/lw-landing-create.mjs";

const read = (f) => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");

test("identity key is accountRef+epoch only (token refresh safe)", () => {
  const a = {
    accountRef: "acct-1",
    epoch: 3,
    expiresAt: "2026-12-24T00:00:00Z",
    verified: true,
    status: "active",
  };
  const refreshed = { ...a, expiresAt: "2027-01-24T00:00:00Z", status: "refreshed" };
  assert.equal(landingIdentityKey(a), landingIdentityKey(refreshed));
  assert.notEqual(landingIdentityKey(a), landingIdentityKey({ ...a, accountRef: "acct-2" }));
  assert.notEqual(landingIdentityKey(a), landingIdentityKey({ ...a, epoch: 4 }));
  assert.equal(landingIdentityKey(null), null);
  assert.equal(landingIdentityKey({ epoch: 1 }), null);
});

test("dashboard port routes through seam showStage, never hides stages", () => {
  const entry = read("lw-landing-entry.mjs");
  assert.match(entry, /seam\?\.showStage\?\.\("projects"\)/);
  assert.doesNotMatch(
    entry,
    /getElementById\("(lw-landing-root|landing|editor|reviewStage|projectsView)"\)/,
  );
  const app = read("app.js");
  assert.match(app, /showStage: \(name\) => \{/);
});

test("template focus uses stable data index, not filtered NodeList position", () => {
  const landing = read("lw-landing.mjs");
  assert.match(landing, /dataset\.templateIndex = String\(i\)/);
  assert.match(landing, /\[data-template-index="\$\{i\}"\]/);
  assert.match(landing, /\[data-template-index="\$\{selectedTemplate\}"\]/);
  assert.doesNotMatch(landing, /querySelectorAll\("\.lw-landing-template"\)\[/);
});

test("status messages announce via the single live region", () => {
  const landing = read("lw-landing.mjs");
  const writes = landing.match(/status\.textContent =/g) ?? [];
  // Only the announce() fallback itself may write the sr-only node.
  assert.equal(writes.length, 1);
  assert.match(landing, /announce\(\s*"Template selection cleared\./);
});
