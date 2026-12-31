// #281 unified V8 inspector (Kevin): stacked Page sections / Colour
// palette / Photos / Refine with AI; the #300 full-width toolbar stays
// visible in both modes (workspace-on it opens/focuses a group).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("inspector regions in V8 order, no tabpanels, headings labelled", () => {
  const html = read("public/index.html");
  const order = ["sectionsPanel", "designPanel", "photosPanel", "refinePanel"].map((id) =>
    html.indexOf(`id="${id}"`),
  );
  assert.ok(order.every((v) => v > 0));
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.doesNotMatch(html, /role="tabpanel" aria-labelledby="tab/);
  for (const h of ["Page sections", "Colour palette", "Photos", "Refine with AI"])
    assert.match(html, new RegExp(`>${h}<`));
  assert.match(html, /id="editorTabs"[^>]*role="tablist"/s);
});

test("import/sample/Export in More overflow, Export not atop inspector", () => {
  const html = read("public/index.html");
  const overflow = html.slice(html.indexOf('class="editor-overflow"'));
  assert.ok(overflow.indexOf('id="import"') < overflow.indexOf("</details>"));
  assert.ok(overflow.indexOf('id="sample"') < overflow.indexOf("</details>"));
  assert.ok(overflow.indexOf('id="download"') < overflow.indexOf("</details>"));
});

test("syncEditorPanels stacks workspace-on, restores legacy tab off", () => {
  const app = read("public/app.js");
  assert.match(app, /function syncEditorPanels\(\)/);
  assert.match(app, /workspaceMount === "on"/);
  assert.match(app, /tabs\.hidden = false/);
  assert.doesNotMatch(app, /tabs\.hidden = on/);
  assert.match(app, /hidden = on \? false : tabName !== last/);
  assert.match(app, /if \(name === "editor"\) syncEditorPanels\(\)/);
  const css = read("public/style.css");
  assert.doesNotMatch(css, /#editorTabs \{\s*display: none/);
  assert.match(css, /\[role="region"\]/);
});

test("inspector children do not flex-shrink in capped mobile sheet (#281)", () => {
  const css = read("public/style.css");
  assert.match(css, /#editor \.editor-panel > \* \{\s*flex: 0 0 auto;/);
});

test("sync resyncs on workspace flip, toolbar opens matching group, valid roles", () => {
  const app = read("public/app.js");
  assert.match(app, /MutationObserver/);
  assert.match(app, /data-workspace-mount/);
  // Founder regression 2026-12-31: toolbar must not hide workspace-on;
  // each control opens/focuses its disclosure group (Photos -> Components).
  assert.match(app, /Photos: "components"/);
  assert.match(app, /group\.dataset\.userOpen = "1"/);
  assert.match(app, /group\.querySelector\?\.\("summary"\)\?\.focus\?\.\(\)/);
  assert.match(app, /on \? "region" : "tabpanel"/);
  const css = read("public/style.css");
  assert.doesNotMatch(css, /\[role="region"\]:first-of-type/);
  assert.match(css, /> #sectionsPanel/);
});

test("V8 hierarchy: disclosure groups, Components, Add section, Export in More", () => {
  const html = read("public/index.html");
  for (const g of ["sections", "design", "components", "refine"])
    assert.match(html, new RegExp(`data-inspector-group="${g}"`));
  assert.match(html, /<summary>Components<\/summary>/);
  assert.match(html, /id="addSection"[^>]*>Add section</);
  assert.doesNotMatch(read("public/style.css"), /> #download \{\s*order: -1;/);
  const app = read("public/app.js");
  assert.match(app, /inspector-group/);
  assert.match(app, /Adding new sections isn't available yet/);
});

test("disclosure choice is user-only: no toggle listener, closed stays closed", () => {
  const app = read("public/app.js");
  // Programmatic open changes fire toggle; recording choice there would
  // mark every group touched and the next sync would reopen them all.
  assert.doesNotMatch(app, /addEventListener\?\.\("toggle"/);
  assert.match(app, /dataset\.userOpen = group\.open \? "0" : "1"/);
  assert.match(app, /group\.open = group\.dataset\.userOpen === "1"/);
  assert.match(app, /group\.dataset\?\.inspectorGroup === "sections"/);
});

test("Dot #295: focus visible summary, honest whole-site refine placeholder", () => {
  const html = read("public/index.html");
  assert.match(html, /id="sectionsSummary"[^>]*>Page sections</);
  assert.match(html, /placeholder="Describe a change to the whole website/);
  assert.doesNotMatch(html, /selected section or the whole website/);
  const app = read("public/app.js");
  // Toolbar stays visible workspace-on, so no focus rescue is needed.
  assert.doesNotMatch(app, /focusInTabs/);
  assert.doesNotMatch(app, /heading && !heading\.hidden \? heading/);
  const fixture = read("scripts/browser-feature-picker.mjs");
  assert.match(fixture, /data-inspector-group="refine".*summary/);
  assert.match(fixture, /summaryBox\.height >= 44/);
  // Dot #303: fixture is mode-aware; legacy tab only when summary hidden.
  assert.match(fixture, /refineSummary\.isVisible\(\)/);
  assert.match(fixture, /tab\.click\("#tabRefine"\)/);
  assert.doesNotMatch(html, /id="sectionsSummary" tabindex="-1"/);
});

test("phone photo sheet is modal only on explicit intent in the inspector (#305)", () => {
  const photo = read("public/lw-photo-editor.mjs");
  // Starts closed workspace-on, open only for the legacy Photos tab.
  assert.match(photo, /let sheetOpen = !workspaceOn\(\)/);
  assert.match(photo, /sheetIntent = true/);
  // Closed disclosure ancestors are ineligible, like hidden ancestors.
  assert.match(photo, /details:not\(\[open\]\)/);
  // The observer watches open as well as hidden, plus the async
  // workspace-mount flip, so collapsing Components or switching stage
  // releases backdrop, scroll lock and inert siblings.
  assert.match(photo, /attributeFilter: \["hidden", "open"\]/);
  assert.match(photo, /attributeFilter: \["data-workspace-mount"\]/);
  assert.match(photo, /!sheetIntent \|\| !sheetEligible\(\)/);
});
