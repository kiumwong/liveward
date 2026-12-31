/* global document, DOMParser */
// Layout-only regression using the real Studio markup and stylesheet.
// No script bootstrap, API calls, account data or generated website content.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const markup = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  headless: true,
});
try {
  for (const mount of ["on", "off"]) {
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
        },
        { source: markup, mount },
      );
      for (const id of ["Photos", "Refine", "Sections", "Design"]) {
        const result = await page.evaluate((active) => {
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
            scrollable: panel.scrollHeight > panel.clientHeight,
            panelWidth: panel.clientWidth,
            contentWidth: panel.scrollWidth,
            uploadHidden: document.querySelector("#photosPanel").hidden,
          };
        }, id);
        assert.ok(result.safe, `${width}x${height} ${id}: ${JSON.stringify(result)}`);
        assert.ok(
          result.spansPanes,
          `${mount} ${width}x${height}: toolbar does not span both panes`,
        );
        assert.equal(result.rows, width <= 360 ? 2 : 1);
        if (mount === "on") {
          assert.ok(
            result.contentWidth <= result.panelWidth + 1,
            `${width}x${height} panel overflows`,
          );
        }
        // A realistic pointer action must be possible, not merely a nonzero box.
        await page.locator("#tab" + id).click({ trial: true });
        if (id === "Photos") {
          assert.equal(result.uploadHidden, false);
          assert.ok(await page.locator("#imageUpload").isVisible());
        }
        if (id === "Refine") {
          // Even on short screens, the bottom utility remains reachable.
          await page.locator("#download").scrollIntoViewIfNeeded();
          assert.ok(await page.locator("#download").isVisible());
        }
        console.log(
          `Editor layout ${mount} ${width}x${height} ${id}: ${result.rows} row(s), ${result.rowHeight}px toolbar`,
        );
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
