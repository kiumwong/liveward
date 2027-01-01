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
  // each control opens/focuses its disclosure group (Photos -> Photos).
  assert.match(app, /Photos: "components"/);
  assert.match(app, /group\.dataset\.userOpen = "1"/);
  assert.match(app, /group\.querySelector\?\.\("summary"\)\?\.focus\?\.\(\)/);
  assert.match(app, /on \? "region" : "tabpanel"/);
  const css = read("public/style.css");
  assert.doesNotMatch(css, /\[role="region"\]:first-of-type/);
  assert.match(css, /> #sectionsPanel/);
});

test("V8 hierarchy: disclosure groups, Photos, Add section, Export in More", () => {
  const html = read("public/index.html");
  for (const g of ["sections", "design", "components", "refine"])
    assert.match(html, new RegExp(`data-inspector-group="${g}"`));
  // V8 overview: Photos is its own disclosure beside Components, never
  // buried under a Components label (Kiu, Dec 31 photo parity).
  assert.match(html, /<summary>Photos<\/summary>/);
  assert.doesNotMatch(html, /<summary>Components<\/summary>/);
  // Legacy artwork no longer sits above the photo editor: it is a
  // collapsed disclosure below the editor mount, capability preserved.
  assert.ok(
    html.indexOf('id="lwPhotoEditorMount"') < html.indexOf('id="artwork"'),
    "artwork below the photo editor",
  );
  assert.match(html, /<details class="photo-artwork">\s*<summary>Free original artwork<\/summary>/);
  assert.match(html, /id="addSection"[^>]*>Add section</);
  assert.doesNotMatch(read("public/style.css"), /> #download \{\s*order: -1;/);
  const app = read("public/app.js");
  assert.match(app, /inspector-group/);
  assert.match(app, /Adding sections works on websites made with Create once they are saved/);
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
  // workspace-mount flip, so collapsing the Photos group or switching stage
  // releases backdrop, scroll lock and inert siblings.
  assert.match(photo, /attributeFilter: \["hidden", "open"\]/);
  assert.match(photo, /attributeFilter: \["data-workspace-mount"\]/);
  assert.match(photo, /!sheetIntent \|\| !sheetEligible\(\)/);
});

test("photo sheet is the V8 54dvh foldable sheet; library lookup cannot hit the wrong photo", () => {
  const photo = read("public/lw-photo-editor.mjs");
  // V8 inspector phone sheet: 54dvh, folds to a 64px head, canvas usable.
  assert.match(photo, /max-height:54dvh/);
  assert.doesNotMatch(photo, /max-height:82dvh/);
  assert.match(photo, /data-folded=true\]\{max-height:64px/);
  assert.match(photo, /id: "lwPhotoSheetFold"/);
  assert.match(photo, /sheetOpen && !sheetFolded && sheetEligible/);
  // V8 geometry: 4/3 preview figure, two-column library grid.
  assert.match(photo, /#lwPhotoPreview\{[^}]*aspect-ratio:4\/3/);
  assert.match(photo, /#lwPhotoLibraryThumbs\{[^}]*repeat\(2,/);
  // Wrong-photo regression: the curated-only list is never indexed by a
  // slot position (which counts every image); entries match by document
  // position and swaps use the curated position.
  assert.doesNotMatch(photo, /listCurated\(getHtml\(\)\)\[s/);
  assert.doesNotMatch(photo, /swapCurated\((?:html|getHtml\(\))[^)]*s\.position/);
  assert.match(photo, /c\.documentPosition === slot\.position/);
  assert.match(photo, /swapCurated\(html, entry\.position, d\.libraryId\)/);
});

test("photo editor groups framing and Replace/Upload into V8 dialog columns", () => {
  const photo = read("public/lw-photo-editor.mjs");
  // Two columns only when the editor itself is wide (the 860px V8 dialog);
  // the narrow rail and the phone sheet stay single-column.
  assert.match(photo, /#lwPhotoEditor\{container-type:inline-size\}/);
  assert.match(
    photo,
    /@container \(min-width:640px\)\{\.lwPhotoColumns\{grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)\}\}/,
  );
  // Framing column precedes Replace/Upload, matching the V8 dialog order.
  assert.match(photo, /frameCol\.append\(previewWrap, previewNote, vpRow/);
  assert.match(photo, /replaceCol\.append\(\s*libLabel,/);
  assert.match(photo, /columns\.append\(frameCol, replaceCol\)/);
});

test("photo editor opens in the V8 native dialog on desktop, Cancel discards", () => {
  const photo = read("public/lw-photo-editor.mjs");
  assert.match(photo, /#lwPhotoDialog\{width:min\(860px,96vw\);max-height:95dvh/);
  assert.match(photo, /#lwPhotoDialog::backdrop\{background:#10261fc2\}/);
  // Explicit open only; editor node moves in and back, focus returns.
  assert.match(photo, /dialogOpenBtn\.onclick = openDialog/);
  assert.match(photo, /dialog\.append\(wrap\)/);
  assert.match(
    photo,
    /root\.insertBefore\(wrap, dialog\);\s+if \(!transferringBreakpoint\) dialogOpenBtn\.focus\(\)/,
  );
  // Escape/Close run the existing Cancel (writes nothing) before closing.
  assert.match(photo, /dialog\.addEventListener\("cancel"/);
  assert.doesNotMatch(photo, /cancel\.addEventListener\("click"/);
});

test("photo editor transfers across the breakpoint and inerts the folded body", () => {
  const photo = read("public/lw-photo-editor.mjs");
  // Desktop dialog open crossing to phone: dialog closes without Cancel
  // (draft preserved, no Apply) and the operable sheet opens instead.
  assert.match(photo, /phoneMq\.addEventListener\("change", onBreakpointChange\)/);
  assert.match(photo, /if \(phoneMq\.matches && dialog\.open\)/);
  assert.match(photo, /transferringBreakpoint = true;\s+dialog\.close\(\);/);
  // Explicitly opened phone sheet crossing to desktop reopens the dialog;
  // a legacy auto-opened sheet (no intent) never resurrects.
  assert.match(photo, /if \(!phoneMq\.matches && sheetOpen && sheetIntent\)/);
  // Folded sheet: every clipped body child is inert, only the visible
  // head stays reachable; Expand restores exactly what folding inerted.
  assert.match(photo, /child !== head && child !== style && child !== handle/);
  assert.match(photo, /foldedInerted\.push\(child\)/);
  assert.match(photo, /for \(const child of foldedInerted\) child\.inert = false/);
});
