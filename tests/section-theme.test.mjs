// Theme contract for structured sites (#68): storage shape, rendering and the
// agreement with the V8 palette panel. No network, no inference.
import assert from "node:assert/strict";
import test from "node:test";
import { ORIGINAL_THEME, THEME_TOKENS, exactTheme, themeOf } from "../public/section-theme.mjs";
import {
  PALETTE_PRESETS,
  PALETTE_TOKENS,
  contrastWarnings,
  parsePalette,
  previewPalette,
} from "../public/join/palette-studio.mjs";
import { applySlotEdit, listPhotoSlots } from "../public/lw-photo-slots.mjs";
import { CONTENT_CSP } from "../public/content-csp.js";
import { storedRevision, validateManifest } from "../src/section.mjs";
import { PHOTO_ASSETS, renderRevision, tryRenderRevision } from "../src/section-render.mjs";
import { liftSectionPhotos } from "../src/section-photo-lift.mjs";
import { addSection, editSection, editTheme } from "../src/workspace/section-edit.mjs";

const asset = PHOTO_ASSETS[0];
const base = () => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    { id: "top", kind: "header", fields: { title: "Cafe" } },
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
      photos: [
        {
          attrs: [
            ["class", "lw-photo"],
            ["src", "data:image/webp;base64," + "QUJD".repeat(50)],
            ["alt", asset.title],
            ["data-liveward-asset", asset.id],
            ["data-slot", asset.slot],
          ],
        },
      ],
    },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
    { id: "foot", kind: "footer", fields: { title: "Cafe", body: "Open daily" } },
  ],
});
const preset = (name) => ({ ...PALETTE_PRESETS.find((p) => p.name === name).palette });
const themed = (name = "Ocean") => editTheme(base(), preset(name)).revision;

test("the tokens are the V8 panel's, and the original colours describe the original page", () => {
  assert.deepEqual(THEME_TOKENS, PALETTE_TOKENS);
  assert.deepEqual(themeOf(base()), ORIGINAL_THEME);
  assert.deepEqual(themeOf(themed()), preset("Ocean"));
  assert.deepEqual(contrastWarnings(ORIGINAL_THEME), []);
  const { html } = renderRevision(base());
  assert.match(html, new RegExp(`--lw-alt: ${ORIGINAL_THEME["--surface"]};`));
  assert.match(html, new RegExp(`--lw-primary: ${ORIGINAL_THEME["--ink"]};`));
  assert.match(html, new RegExp(`--lw-accent: ${ORIGINAL_THEME["--accent"]};`));
  assert.doesNotMatch(html, /:root|var\(--bg\)/, "a site with no theme renders as before");
});

test("only seven lowercase opaque hex colours are a theme", () => {
  const ok = preset("Ocean");
  const missing = { ...ok };
  delete missing["--line"];
  let read = false;
  const accessor = { ...missing };
  Object.defineProperty(accessor, "--line", {
    enumerable: true,
    get() {
      read = true;
      return "#000000";
    },
  });
  for (const bad of [
    null,
    [],
    "#ffffff",
    missing,
    accessor,
    { ...ok, "--font": "#000000" },
    { ...ok, [Symbol("x")]: "#000000" },
    ...["#FFFFFF", "#fff", "#ffffff80", "red", "#ffffff\n", "#fff;}x{", "var(--ink)", 0, null].map(
      (color) => ({ ...ok, "--bg": color }),
    ),
  ]) {
    assert.equal(exactTheme(bad), null);
    assert.deepEqual(editTheme(base(), bad), { ok: false, code: "invalid_theme" });
    assert.throws(() => validateManifest({ ...base(), theme: bad }), /Invalid theme/);
    assert.equal(tryRenderRevision({ ...base(), theme: bad }).code, "invalid_theme");
  }
  assert.equal(read, false, "an accessor is refused without running");
});

test("a theme changes colours only, whatever order the tokens arrive in", () => {
  const before = base();
  const result = editTheme(before, preset("Ocean"));
  assert.equal(result.ok, true);
  assert.deepEqual(before, base(), "the base is not mutated");
  assert.deepEqual(result.revision, { ...base(), theme: preset("Ocean") });
  const reversed = Object.fromEntries(Object.entries(preset("Ocean")).reverse());
  assert.equal(
    JSON.stringify(editTheme(before, reversed).revision),
    JSON.stringify(result.revision),
  );
  // Outside the stylesheet the page is byte-identical.
  const body = (html) => html.replace(/<style>[\s\S]*?<\/style>/, "");
  assert.equal(body(result.html), body(renderRevision(before).html));
});

test("Reset to the original colours gives back the original page exactly", () => {
  const reset = editTheme(themed(), { ...ORIGINAL_THEME });
  assert.deepEqual(reset.revision, base());
  assert.equal(reset.html, renderRevision(base()).html);
  assert.equal(reset.changed, true);
  assert.equal(editTheme(base(), { ...ORIGINAL_THEME }).changed, false);
  assert.equal(editTheme(themed(), preset("Ocean")).changed, false);
});

test("the panel reads a themed page and its local preview equals the server's page", () => {
  const { html } = renderRevision(themed("Ocean"));
  assert.deepEqual(parsePalette(html), { status: "ok", palette: preset("Ocean") });
  assert.equal(
    previewPalette(html, preset("Midnight")).html,
    renderRevision(themed("Midnight")).html,
  );
});

test("Reset previews from the server's page; a local token rewrite is not the original page", () => {
  const themedHtml = renderRevision(themed()).html;
  const original = renderRevision(base()).html;
  // The server preview and Apply both use editTheme, so their pages agree.
  const reset = editTheme(themed(), { ...ORIGINAL_THEME });
  assert.equal(reset.html, original);
  assert.equal(renderRevision(reset.revision).html, original);
  const local = previewPalette(themedHtml, { ...ORIGINAL_THEME });
  assert.equal(local.status, "previewing");
  assert.notEqual(local.html, original);
  // The original page has no tokens; a server preview starts local ones again.
  assert.equal(previewPalette(original, preset("Ocean")).status, "unsupported");
  const again = editTheme(reset.revision, preset("Ocean")).html;
  assert.equal(
    previewPalette(again, preset("Midnight")).html,
    renderRevision(themed("Midnight")).html,
  );
});

test("low contrast is the panel's warning, not a refusal", () => {
  const faint = { ...preset("Ocean"), "--ink": "#dddddd" };
  assert.ok(contrastWarnings(faint).length);
  assert.equal(editTheme(base(), faint).ok, true);
});

test("text, added-section and photo edits keep the theme", () => {
  const revision = themed();
  assert.deepEqual(editSection(revision, "hero", { title: "New" }).revision.theme, revision.theme);
  assert.deepEqual(addSection(revision, "about").revision.theme, revision.theme);
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">`;
  const page = renderRevision(revision).html.replace(meta, "");
  const html = applySlotEdit(page, listPhotoSlots(page)[0].id, { alt: "Lattes" }).html;
  const lifted = liftSectionPhotos(revision, html);
  assert.ok(lifted, "kept as sections");
  assert.deepEqual(lifted.theme, revision.theme);
  assert.equal(renderRevision(lifted).html.replace(meta, ""), html);
});

test("a site with no theme is stored exactly as before", () => {
  assert.deepEqual(Object.keys(storedRevision(base())), ["sectionContractVersion", "sections"]);
});
