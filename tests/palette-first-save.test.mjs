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
  // Exactly three canonical-saved listeners: Sections
  // (unconditional), generation-protection clearing (verified
  // confirmed first Save only), and palette (mounted-guarded). No
  // unconditional palette sync.
  const listeners = join.match(/liveward:canonical-saved/g) ?? [];
  assert.equal(listeners.length, 3);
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

import { confirmedFirstSaveClearsDraftProtection } from "../public/join/studio-join.mjs";

test("generation protection clears only on verified confirmed first Save (Dot second HOLD)", () => {
  const detail = {
    confirmed: true,
    firstSave: true,
    projectId: "project-a",
    revisionId: "rev-1",
    draftVersion: 1,
    accountRef: "account-a",
  };
  const base = {
    detail,
    unsavedDraftProject: "project-a",
    currentProjectId: "project-a",
    accountRef: "account-a",
    head: {
      projectId: "project-a",
      revisionId: "rev-1",
      draftVersion: 1,
      accountRef: "account-a",
    },
  };
  assert.equal(confirmedFirstSaveClearsDraftProtection(base), true);
  // Detail-less, unknown/error-shaped, and non-first-Save events
  // never clear protection.
  assert.equal(confirmedFirstSaveClearsDraftProtection({ ...base, detail: undefined }), false);
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({ ...base, detail: { ...detail, confirmed: false } }),
    false,
  );
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({ ...base, detail: { ...detail, firstSave: false } }),
    false,
  );
  // Same-account project switch, account switch, and head move all
  // keep protection.
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({ ...base, currentProjectId: "project-b" }),
    false,
  );
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({ ...base, accountRef: "account-b" }),
    false,
  );
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({
      ...base,
      head: { ...base.head, revisionId: "rev-2", draftVersion: 2 },
    }),
    false,
  );
  assert.equal(
    confirmedFirstSaveClearsDraftProtection({ ...base, unsavedDraftProject: "project-b" }),
    false,
  );
  assert.equal(confirmedFirstSaveClearsDraftProtection({ ...base, head: null }), false);
});

test("lost-acknowledgement Check emits the same verified settlement once", () => {
  const mount = read("public/workspace-mount.mjs");
  // One shared emitter, called from direct Save and from the
  // read-only Check promotion; unknown/not_saved never emit.
  assert.match(mount, /function emitCanonicalSaved\(savedHead, \{ firstSave, accountRef \}\)/);
  assert.equal((mount.match(/emitCanonicalSaved\(savedHead/g) ?? []).length, 2); // definition + direct Save call
  assert.equal((mount.match(/emitCanonicalSaved\(canonicalHead/g) ?? []).length, 1);
  assert.match(mount, /savePaletteCandidate/);
  assert.match(mount, /checkPaletteCandidate/);
  const join = read("public/join/studio-join.mjs");
  assert.match(join, /saveCandidate:/);
  assert.match(join, /mount\.savePaletteCandidate/);
  assert.match(join, /mount\.checkPaletteCandidate/);
});
