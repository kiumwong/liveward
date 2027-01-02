// #68 palette first-Save mount regression (Kevin, 2027-01-01).
// Founder report: colour palette broken. Root cause: Sections binds
// on liveward:canonical-saved after the first in-editor Save, but the
// palette only synced on stage changes, so Design stayed read-only
// swatches until the site was reopened from My websites.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("palette mounts on first in-editor Save without a reopen", () => {
  const join = read("public/join/studio-join.mjs");
  const paletteBlock = join.split("#68 palette host wiring")[1];
  assert.match(
    paletteBlock,
    /addEventListener\?\.\("liveward:canonical-saved", \(\) => \{[\s\S]*?if \(paletteStudioHost\.mounted\) paletteStudioHost\.refreshDirty\(\);\s*else paletteStudioHost\.sync\(\)\.catch\(\(\) => \{\}\);\s*\}\);/,
  );
});

test("mounted palette is not reopened on later saves (wrong_editor guardrail)", () => {
  const join = read("public/join/studio-join.mjs");
  // Exactly two canonical-saved listeners: Sections (unconditional)
  // and palette (mounted-guarded). No unconditional palette sync.
  const listeners = join.match(/liveward:canonical-saved/g) ?? [];
  assert.equal(listeners.length, 2);
  assert.doesNotMatch(join, /canonical-saved", \(\) => \{\s*paletteStudioHost\.sync/);
  // Mounted palette only refreshes its dirty banner on a later Save;
  // it is never reopened there.
  assert.match(join, /if \(paletteStudioHost\.mounted\) paletteStudioHost\.refreshDirty\(\);/);
});

test("Design hint is truthful about in-editor colour editing", () => {
  const html = read("public/index.html");
  assert.match(
    html,
    /The colour panel then opens\s+here; changes preview first, then Apply and save\./,
  );
  assert.doesNotMatch(html, /then open it from My websites/);
});
