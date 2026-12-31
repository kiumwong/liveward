// #281 Studio V8 editor shell alignment (Kevin, 2026-12-30).
// Founder: enabled editor looked nothing like ChatGPT's V8 design, no
// Apply button, Publish greyed. Source-contract regressions; founder
// visual review at 1440/390 gates merge/release.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("V8 inspector-left grid, rail and tokens are workspace-scoped", () => {
  const css = read("public/style.css");
  assert.match(css, /#281 Editor — Studio V8 alignment/);
  assert.match(css, /html\[data-workspace-mount="on"\] #editor \{[^}]*max-width: 1216px/);
  assert.match(css, /grid-template-columns: 296px minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*248px minmax\(0, 1fr\)/);
  assert.match(css, /--editor-ink: #1c352c/);
  assert.match(css, /--editor-green: #194f40/);
});

test("mobile canvas first with 54dvh inspector sheet", () => {
  const css = read("public/style.css");
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*max-height: 54dvh/);
  assert.match(css, /border-radius: 20px 20px 0 0/);
});

test("Apply is sticky and legacy palette hides when real palette mounts", () => {
  const css = read("public/style.css");
  assert.match(css, /\.section-actions \{[^}]*position: sticky/);
  assert.match(css, /#designPanel:has\(#paletteStudio:not\(\[hidden\]\)\)\s+#paletteList/);
});

test("no-saved-site guidance names Save, My websites, Preview, Apply", () => {
  const html = read("public/index.html");
  assert.match(html, /editor-open-saved-hint/);
  assert.match(html, /save your website with Save above, then open it from My websites/);
  assert.match(html, /Preview and Apply and save/);
});

test("header Save from #280 stays styled beside Review and publish", () => {
  const css = read("public/style.css");
  assert.match(css, /#editorSaveButton:not\(\[hidden\]\)/);
  assert.match(css, /#reviewButton:not\(:disabled\)/);
});
