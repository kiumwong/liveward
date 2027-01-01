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
  assert.match(
    css,
    /@media \(min-width: 761px\) and \(max-width: 900px\)[\s\S]*248px minmax\(0, 1fr\)/,
  );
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
  assert.match(css, /#designPanel:has\(#paletteStudio:not\(\[hidden\]\)\) #paletteList/);
});

test("no-saved-site guidance names Save, My websites, Preview, Apply", () => {
  const html = read("public/index.html");
  assert.match(html, /editor-open-saved-hint/);
  assert.match(html, /save your website with Save above\. The colour panel then opens/);
  assert.doesNotMatch(html, /then open it from My websites/);
  const hint = html.split('id="sectionsPanel"')[1].split("</p>")[1].replace(/\s+/g, " ");
  assert.match(
    hint,
    /Choose Save before editing a new website, or open a saved site from My websites/,
  );
  assert.match(
    hint,
    /Select an available section, make your changes, then choose Preview and Apply/,
  );
  assert.doesNotMatch(hint, /then open it|reopen/i);
});

test("header Save from #280 stays styled beside Review and publish", () => {
  const css = read("public/style.css");
  assert.match(css, /#editorSaveButton:not\(\[hidden\]\)/);
  assert.match(css, /#reviewButton:not\(:disabled\)/);
});

test("Dot/ChatGPT correction: mobile grid wins at 390/760, medium only 761-900", () => {
  const css = read("public/style.css");
  assert.match(css, /@media \(min-width: 761px\) and \(max-width: 900px\)/);
  assert.doesNotMatch(
    css,
    /@media \(max-width: 900px\) \{\s*html\[data-workspace-mount="on"\] #editor \.split/,
  );
  // Cascade simulation: last matching .split column rule wins per width.
  const rules = [];
  let media = "";
  for (const m of css.matchAll(
    /@media ([^{]+)\{|html\[data-workspace-mount="on"\] #editor \.split \{\s*grid-template-columns: ([^;]+);/g,
  )) {
    if (m[1]) media = m[1];
    else if (media) rules.push({ q: media, cols: m[2].trim() });
  }
  const wins = (w) =>
    rules
      .filter(
        (r) =>
          (!/min-width: (\d+)px/.test(r.q) || w >= +r.q.match(/min-width: (\d+)px/)[1]) &&
          (!/max-width: (\d+)px/.test(r.q) || w <= +r.q.match(/max-width: (\d+)px/)[1]),
      )
      .at(-1)?.cols;
  assert.equal(wins(390), "minmax(0, 1fr)");
  assert.equal(wins(760), "minmax(0, 1fr)");
  assert.equal(wins(800), "248px minmax(0, 1fr)");
  assert.equal(wins(900), "248px minmax(0, 1fr)");
});

test("Dot/ChatGPT correction: single gutter, V8 heading, eligibility-aware hints", () => {
  const css = read("public/style.css");
  const html = read("public/index.html");
  assert.match(css, /#editor \{[^}]*padding: 0;/);
  assert.doesNotMatch(css, /#editor \{[^}]*padding: 0 clamp/);
  assert.match(
    css,
    /#editorHeading \{[^}]*clamp\(28px, 3vw, 36px\)[^}]*font-weight: 650[^}]*letter-spacing: -1\.3px/,
  );
  assert.match(css, /#sectionsPanel:has\(\.section-editor-host\)/);
  assert.match(css, /#designPanel:has\(#paletteStudio:not\(\[hidden\]\)\)/);
  assert.doesNotMatch(html, /Section editing isn't available yet/);
  assert.doesNotMatch(html, /Theme editing isn't available yet/);
});
