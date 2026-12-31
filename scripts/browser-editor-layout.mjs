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
  for (const [width, height] of [
    [1440, 900],
    [1440, 480],
    [1024, 600],
    [800, 600],
    [760, 600],
    [390, 844],
    [390, 600],
    [320, 600],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent('<main id="studioMain"></main>');
    await page.addStyleTag({ content: css });
    await page.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, "text/html");
      const editor = doc.querySelector("#editor");
      document.documentElement.dataset.workspaceMount = "on";
      document.querySelector("main").append(editor);
      editor.hidden = false;
    }, markup);
    for (const id of ["Photos", "Refine", "Sections", "Design"]) {
      const result = await page.evaluate((active) => {
        const panel = document.querySelector("#editor .editor-panel");
        const tabs = panel.querySelector(".tabs");
        const buttons = [...tabs.querySelectorAll("button")];
        // Reproduce the existing tab-selection DOM state without invoking APIs.
        for (const button of buttons) {
          const selected = button.id === "tab" + active;
          button.setAttribute("aria-selected", String(selected));
          document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
        }
        panel.scrollTop = 0;
        const row = tabs.getBoundingClientRect();
        const firstTop = buttons[0].getBoundingClientRect().top;
        const safe = buttons.every((button) => {
          const r = button.getBoundingClientRect();
          const textRange = document.createRange();
          textRange.selectNodeContents(button);
          const label = textRange.getBoundingClientRect();
          return (
            Math.abs(r.top - firstTop) <= 1 &&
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
          rowHeight: Math.round(row.height),
          scrollable: panel.scrollHeight > panel.clientHeight,
          panelWidth: panel.clientWidth,
          contentWidth: panel.scrollWidth,
          uploadHidden: document.querySelector("#photosPanel").hidden,
        };
      }, id);
      assert.ok(result.safe, `${width}x${height} ${id}: ${JSON.stringify(result)}`);
      assert.ok(result.contentWidth <= result.panelWidth + 1, `${width}x${height} panel overflows`);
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
      console.log(`Editor layout ${width}x${height} ${id}: ${result.rowHeight}px tabs`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
