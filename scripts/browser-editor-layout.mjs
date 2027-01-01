/* global document, DOMParser */
// Layout-only regression using the real Studio markup and stylesheet.
// No script bootstrap, API calls, account data or generated website content.
//
// Two editor surfaces share this markup (#281):
// - workspace-off: the Sections/Design/Refine/Media tab row is
//   visible and must keep its one-row, 44px, non-squished geometry.
// - workspace-on: the same full-width row stays visible above the
//   Direct V8 contextual inspector (one tool group open); assert
//   its geometry too, plus disclosure summaries visible, at least 44px,
//   and actually expanding to their controls.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { Script } from "node:vm";

const markup = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
// ChatGPT #312 preflight: click the real toolbar controls, not only
// geometry. Extract the shipped syncEditorPanels/selectTab/keyboard
// wiring verbatim from app.js (only $ and renderSectionsOutline are
// stubbed; no APIs, account data or draft persistence involved).
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
function sliceBetween(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `app.js slice missing: ${start}`);
  return source.slice(from, to);
}
const toolbarHarness = [
  "const $ = (id) => document.getElementById(id);",
  "const renderSectionsOutline = () => {};",
  sliceBetween(appSource, "function syncEditorPanels()", "// Workspace mount flips"),
  // Slice from the unique marker: the bare loop text also occurs
  // inside syncEditorPanels(), and slicing from there produced an
  // unparseable harness, leaving toolbar clicks inert (#331 CI).
  sliceBetween(appSource, "// Inspector summary handlers (#281):", '$("addSection") &&'),
  sliceBetween(appSource, "function selectTab(name)", "// --- Session projects"),
  sliceBetween(
    appSource,
    'for (const tabName of ["Sections", "Design", "Refine", "Photos"]) {\n  $("tab" + tabName).addEventListener("keydown"',
    '$("profilePanel")',
  ),
  '$("tabDesign").onclick = () => selectTab("Design");',
  '$("tabSections").onclick = () => selectTab("Sections");',
  '$("tabRefine").onclick = () => selectTab("Refine");',
  '$("tabPhotos").onclick = () => selectTab("Photos");',
].join("\n");
// Fail loudly if app.js slicing ever drifts into unparseable code,
// instead of silently mounting no handlers in the page.
new Script(toolbarHarness);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  headless: true,
});

async function openEditor(width, height, mount) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent('<main id="studioMain"></main>');
  await page.addStyleTag({ content: css });
  await page.evaluate(
    ({ source, mount }) => {
      const doc = new DOMParser().parseFromString(source, "text/html");
      const editor = doc.querySelector("#editor");
      document.documentElement.dataset.workspaceMount = mount;
      document.querySelector("main").append(editor);
      editor.hidden = false;
      if (mount === "off") {
        // Mirror syncEditorPanels() workspace-off: groups forced open so
        // the legacy tabs alone control panel visibility.
        for (const group of editor.querySelectorAll(".inspector-group")) group.open = true;
      }
    },
    { source: markup, mount },
  );
  return page;
}

try {
  for (const [width, height] of [
    [1440, 900],
    [1440, 480],
    [1024, 600],
    [800, 600],
    [760, 600],
    [390, 844],
    [390, 600],
    [361, 600],
    [360, 600],
    [320, 600],
  ]) {
    // Workspace-off: legacy tab row geometry (the #297 squished-controls
    // regression) must stay covered where customers can actually see it.
    const legacy = await openEditor(width, height, "off");
    for (const id of ["Photos", "Refine", "Sections", "Design"]) {
      const result = await legacy.evaluate((active) => {
        const panel = document.querySelector("#editor .editor-panel");
        const tabs = document.querySelector("#editor > #editorTabs");
        const split = panel.parentElement;
        const hint = tabs.previousElementSibling;
        const buttons = [...tabs.querySelectorAll("button")];
        // Reproduce the existing tab-selection DOM state without invoking APIs.
        for (const button of buttons) {
          const selected = button.id === "tab" + active;
          button.setAttribute("aria-selected", String(selected));
          document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
        }
        panel.scrollTop = 0;
        const row = tabs.getBoundingClientRect();
        const bounds = split.getBoundingClientRect();
        const rows = new Set(
          buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
        ).size;
        // #300: workspace-off keeps the full-width toolbar above both panes.
        const spansPanes =
          tabs.nextElementSibling === split &&
          hint.matches("p.hint") &&
          hint.textContent.includes("Private website saving requires") &&
          Math.abs(row.left - bounds.left) <= 1 &&
          Math.abs(row.right - bounds.right) <= 1 &&
          row.bottom <= bounds.top &&
          hint.getBoundingClientRect().bottom <= row.top;
        const safe = buttons.every((button) => {
          const r = button.getBoundingClientRect();
          const textRange = document.createRange();
          textRange.selectNodeContents(button);
          const label = textRange.getBoundingClientRect();
          return (
            label.left >= r.left &&
            label.right <= r.right + 1 &&
            r.height >= 44 &&
            r.top >= row.top &&
            r.bottom <= row.bottom + 1 &&
            r.left >= row.left &&
            r.right <= row.right + 1
          );
        });
        return {
          safe,
          spansPanes,
          rows,
          rowHeight: Math.round(row.height),
          panelWidth: panel.clientWidth,
          contentWidth: panel.scrollWidth,
          uploadHidden: document.querySelector("#photosPanel").hidden,
        };
      }, id);
      assert.ok(result.safe, `off ${width}x${height} ${id}: ${JSON.stringify(result)}`);
      assert.ok(result.spansPanes, `off ${width}x${height}: toolbar does not span both panes`);
      assert.equal(result.rows, width <= 360 ? 2 : 1);
      assert.ok(
        result.contentWidth <= result.panelWidth + 1,
        `off ${width}x${height} panel overflows`,
      );
      // A realistic pointer action must be possible, not merely a nonzero box.
      await legacy.locator("#tab" + id).click({ trial: true });
      if (id === "Photos") {
        assert.equal(result.uploadHidden, false);
        assert.ok(await legacy.locator("#imageUpload").isVisible());
      }
      console.log(`Editor layout off ${width}x${height} ${id}: ${result.rowHeight}px tabs`);
    }
    await legacy.close();

    // Workspace-on: the #300 toolbar row must stay visible and keep its
    // one-row (two-row at <=360px), 44px geometry; the disclosure
    // summaries below it must expand to real, actionable content.
    const page = await openEditor(width, height, "on");
    if (width >= 1024) {
      const aligned = await page.evaluate(() => {
        const title = document.querySelector("#editorTitle");
        title.textContent = "A long website name ".repeat(12);
        const review = document.querySelector("#reviewButton");
        const history = document.createElement("button");
        history.textContent = "History";
        document.querySelector("#undoButton").before(history);
        const save = document.createElement("button");
        save.textContent = "Save";
        review.before(save);
        const buttons = [...document.querySelectorAll(".editor-head button:not([hidden])")];
        const rows = new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)));
        const fits = review.getBoundingClientRect().right <= globalThis.innerWidth;
        history.remove();
        save.remove();
        return rows.size === 1 && fits && title.scrollWidth > title.clientWidth;
      });
      assert.ok(aligned, "Long titles must leave room for the desktop actions");
    }
    if (width <= 760) {
      const preview = await page.locator("#editor .split > div:not(.editor-panel)").boundingBox();
      const inspector = await page.locator("#editor .editor-panel").boundingBox();
      assert.ok(preview.y + preview.height <= inspector.y + 1, "Preview precedes inspector");
    }
    assert.equal(
      await page.locator("#editorTabs").isVisible(),
      true,
      `on ${width}x${height}: #300 toolbar must stay visible workspace-on`,
    );
    const toolbar = await page.evaluate(() => {
      const tabs = document.querySelector("#editor > #editorTabs");
      const buttons = [...tabs.querySelectorAll("button")];
      return {
        rows: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size,
        minHeight: Math.min(...buttons.map((b) => b.getBoundingClientRect().height)),
        labels: buttons.map((b) => b.textContent.trim()),
        spansPanes: (() => {
          const split = document.querySelector("#editor .editor-panel").parentElement;
          const hint = tabs.previousElementSibling;
          const row = tabs.getBoundingClientRect();
          const bounds = split.getBoundingClientRect();
          return (
            tabs.nextElementSibling === split &&
            hint.matches("p.hint") &&
            hint.textContent.includes("Private website saving requires") &&
            Math.abs(row.left - bounds.left) <= 1 &&
            Math.abs(row.right - bounds.right) <= 1 &&
            row.bottom <= bounds.top &&
            hint.getBoundingClientRect().bottom <= row.top
          );
        })(),
      };
    });
    assert.deepEqual(toolbar.labels, ["Sections", "Design", "Refine", "Media"]);
    assert.equal(toolbar.rows, width <= 360 ? 2 : 1, `on ${width}x${height}: toolbar rows`);
    assert.ok(toolbar.minHeight >= 44, `on ${width}x${height}: toolbar under 44px`);
    assert.equal(
      toolbar.spansPanes,
      true,
      `on ${width}x${height}: toolbar does not span editor + preview`,
    );
    if ([1440, 390, 360].includes(width)) {
      // Real clicks on all four controls with the shipped handler: each
      // opens/focuses only its group (Media -> components host), keeps
      // panels mounted, and retains draft text and the editor route.
      await page.addScriptTag({ content: toolbarHarness });
      await page.locator("#tabRefine").click();
      assert.equal(
        await page.locator('[data-inspector-group="refine"]').evaluate((el) => el.open),
        true,
      );
      assert.equal(
        await page
          .locator('[data-inspector-group="refine"] > summary')
          .evaluate((el) => el === document.activeElement),
        true,
      );
      await page.locator("#refineInput").fill("draft text stays");
      for (const [tab, group] of [
        ["Sections", "sections"],
        ["Design", "design"],
        ["Refine", "refine"],
        ["Photos", "components"],
      ]) {
        await page.locator("#tab" + tab).click();
        const state = await page.evaluate((groupName) => {
          const group = document.querySelector(`[data-inspector-group="${groupName}"]`);
          return {
            open: group.open,
            focused: document.activeElement === group.querySelector("summary"),
            selected: document.querySelector('[aria-selected="true"]')?.id,
            panelsVisible: ["design", "sections", "refine", "photos"].every(
              (name) => !document.getElementById(name + "Panel").hidden,
            ),
            openGroups: [...document.querySelectorAll(".inspector-group")]
              .filter((el) => el.open)
              .map((el) => el.dataset.inspectorGroup),
            draft: document.getElementById("refineInput").value,
            editorVisible: !document.getElementById("editor").hidden,
          };
        }, group);
        assert.deepEqual(
          state,
          {
            open: true,
            focused: true,
            selected: "tab" + tab,
            panelsVisible: true,
            openGroups: [group],
            draft: "draft text stays",
            editorVisible: true,
          },
          `on ${width}x${height}: toolbar ${tab} click ${JSON.stringify(state)}`,
        );
      }
      // Keyboard: ArrowRight from Sections selects Design and moves focus.
      await page.locator("#tabSections").focus();
      await page.keyboard.press("ArrowRight");
      const keyboard = await page.evaluate(() => ({
        active: document.activeElement?.id,
        designOpen: document.querySelector('[data-inspector-group="design"]').open,
        openCount: [...document.querySelectorAll(".inspector-group")].filter((el) => el.open)
          .length,
      }));
      assert.deepEqual(keyboard, { active: "tabDesign", designOpen: true, openCount: 1 });
      // Restore default group state for the summary assertions below.
      await page.evaluate(() => {
        for (const group of document.querySelectorAll(".inspector-group")) {
          delete group.dataset.userOpen;
          group.open = group.dataset.inspectorGroup === "sections";
        }
      });
    }
    const summaries = page.locator("#editor .inspector-group > summary");
    assert.equal(await summaries.count(), 4, `on ${width}x${height}: four inspector groups`);
    for (let index = 0; index < 4; index += 1) {
      const summary = summaries.nth(index);
      const box = await summary.boundingBox();
      assert.ok(box, `on ${width}x${height}: summary ${index} has no box`);
      assert.ok(
        box.height >= 44,
        `on ${width}x${height}: summary ${index} is ${Math.round(box.height)}px, under 44px`,
      );
      await summary.click({ trial: true });
    }
    // All four summaries in normal Tab order (no tabindex=-1). On harness
    // widths the shipped handler keeps the active contextual tool open;
    // other widths use native disclosure toggling in this layout fixture.
    const tabIndexes = await summaries.evaluateAll((els) => els.map((el) => el.tabIndex));
    assert.deepEqual(tabIndexes, [0, 0, 0, 0], `on ${width}x${height}: summary tabIndex`);
    const sections = page.locator("#sectionsSummary");
    await sections.focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.locator('[data-inspector-group="sections"]').evaluate((el) => el.open),
      [1440, 390, 360].includes(width) ? true : false,
      `on ${width}x${height}: Enter on Sections summary`,
    );
    await page.keyboard.press("Space");
    assert.equal(
      await page.locator('[data-inspector-group="sections"]').evaluate((el) => el.open),
      true,
      `on ${width}x${height}: Space must keep/reopen Sections`,
    );
    // Components expands to the photo upload; Refine expands to its input.
    await page.locator('[data-inspector-group="components"] > summary').click();
    assert.ok(
      await page.locator("#imageUpload").isVisible(),
      `on ${width}x${height}: photo upload not visible after expanding Media`,
    );
    await page.locator('[data-inspector-group="refine"] > summary').click();
    assert.ok(
      await page.locator("#refineInput").isVisible(),
      `on ${width}x${height}: refine input not visible after expanding Refine`,
    );
    // Export lives in More and must stay reachable, including short screens.
    await page.locator("#editor .editor-overflow > summary").click();
    await page.locator("#download").scrollIntoViewIfNeeded();
    assert.ok(
      await page.locator("#download").isVisible(),
      `on ${width}x${height}: Export HTML not reachable from More`,
    );
    const overflow = await page.evaluate(() => {
      const panel = document.querySelector("#editor .editor-panel");
      return { panelWidth: panel.clientWidth, contentWidth: panel.scrollWidth };
    });
    assert.ok(
      overflow.contentWidth <= overflow.panelWidth + 1,
      `on ${width}x${height} panel overflows: ${JSON.stringify(overflow)}`,
    );
    console.log(
      `Editor layout on ${width}x${height}: inspector summaries expand, Export reachable`,
    );
    await page.close();
  }
} finally {
  await browser.close();
}
