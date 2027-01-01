import assert from "node:assert/strict";
import test from "node:test";
import { previewEdit, validateManifest } from "../src/section.mjs";
import { ORIGINAL_THEME } from "../public/section-theme.mjs";
const fixture = () => ({
  id: "rev-a",
  sectionContractVersion: 1,
  // The stored theme shape since #68.
  theme: { ...ORIGINAL_THEME },
  liveRevision: "rev-old",
  sections: [
    { id: "hero", kind: "hero", fields: { title: "Old", ctaTarget: "contact" }, asset: "photo-a" },
    { id: "contact", kind: "contact", fields: { title: "Contact" }, asset: "photo-b" },
  ],
});
const scope = { revisionId: "rev-a", sectionId: "hero" };
const patch = (changes) => ({ ...scope, changes });
test("changes only selected fields and preserves other section, theme, assets and live pointer", () => {
  const base = fixture();
  const original = structuredClone(base);
  const candidate = previewEdit(base, scope, patch({ title: "New" }));
  assert.equal(candidate.sections[0].fields.title, "New");
  assert.equal(candidate.sections[0].asset, "photo-a");
  assert.equal(candidate.sections[1], base.sections[1]);
  assert.equal(candidate.theme, base.theme);
  assert.equal(candidate.liveRevision, base.liveRevision);
  assert.deepEqual(base, original);
});
test("rejects stale base and wrong selected section", () => {
  assert.throws(
    () => previewEdit({ ...fixture(), id: "rev-b" }, scope, patch({ title: "New" })),
    /Stale/,
  );
  assert.throws(
    () => previewEdit(fixture(), scope, { ...patch({ title: "New" }), sectionId: "contact" }),
    /scope/,
  );
});
test("rejects duplicate and nested IDs", () => {
  const base = fixture();
  assert.throws(
    () => validateManifest({ ...base, sections: [...base.sections, base.sections[0]] }),
    /manifest/,
  );
  base.sections[0].children = [base.sections[1]];
  assert.throws(() => validateManifest(base), /manifest/);
});
test("rejects legacy and unknown kinds", () => {
  assert.throws(() => validateManifest({ id: "legacy", html: "<main>Old</main>" }), /Unsupported/);
  const base = fixture();
  base.sections[0].kind = "custom";
  assert.throws(() => validateManifest(base), /manifest/);
});
test("rejects invalid text and unexpected patch keys", () => {
  for (const changes of [
    { title: "<img src=x>" },
    { css: "body{color:red}" },
    { asset: "other" },
    { title: "x".repeat(161) },
    { title: String.fromCharCode(0) },
    {},
    { ["__proto__"]: "bad" },
  ])
    assert.throws(() => previewEdit(fixture(), scope, patch(changes)));
  assert.throws(
    () => previewEdit(fixture(), scope, { ...patch({ title: "New" }), html: "<main>" }),
    /Invalid patch/,
  );
});
test("CTA targets are existing section IDs only", () => {
  for (const ctaTarget of [
    "javascript:alert(1)",
    "https://example.invalid",
    "missing",
    "contact\n",
  ])
    assert.throws(() => previewEdit(fixture(), scope, patch({ ctaTarget })), /CTA/);
  assert.equal(
    previewEdit(fixture(), scope, patch({ ctaTarget: "contact" })).sections[0].fields.ctaTarget,
    "contact",
  );
});
test("rejects accessors without evaluating them", () => {
  assert.throws(
    () =>
      previewEdit(
        fixture(),
        scope,
        patch({
          get title() {
            throw Error("getter called");
          },
        }),
      ),
    /Invalid record/,
  );
  const base = fixture();
  Object.defineProperty(base, "sections", {
    get() {
      throw Error("getter called");
    },
  });
  assert.throws(() => validateManifest(base), /Invalid record/);
});
test("preview and cancellation are pure and deterministic", () => {
  const base = fixture();
  const prior = structuredClone(base);
  const edit = patch({ title: "New", body: "Description" });
  assert.deepEqual(previewEdit(base, scope, edit), previewEdit(base, scope, edit));
  assert.deepEqual(base, prior);
});
