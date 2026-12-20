/* global document, Image */
// Test-only harness for the #210 artifact builder, not mounted Studio.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { makeDefaultSiteFavicon } from "../src/site-favicon.mjs";

const revisions = [
  { revisionId: "rev-7", siteName: "Garden Books", accent: "#27443a", mode: "default" },
  { revisionId: "rev-9", siteName: "Café Orchard without icon", mode: "none" },
  { revisionId: "rev-8", siteName: "Café Orchard", accent: "#6d3a52", mode: "default" },
  { revisionId: "rev-6", siteName: "Legacy Café Orchard" },
].map(({ revisionId, siteName, accent, mode }) => ({
  siteName,
  expectedFavicon: mode === "default" ? "embedded" : mode === "none" ? "disabled" : "legacy",
  revisionId,
  html:
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' +
    siteName +
    '</title></head><body><main data-revision="' +
    revisionId +
    '">' +
    siteName +
    "</main></body></html>",
  ...(mode ? { faviconIntent: { revisionId, mode, siteName, accent } } : {}),
}));
const href = (revision) =>
  revision.expectedFavicon === "embedded"
    ? makeDefaultSiteFavicon(revision.faviconIntent).href
    : null;
const [firstIcon, secondIcon] = revisions.map(href).filter(Boolean);
assert.ok(firstIcon && secondIcon);
assert.notEqual(firstIcon, secondIcon);

const moduleSource = await readFile(new URL("../src/site-favicon.mjs", import.meta.url));
const moduleUrl = "data:text/javascript;base64," + moduleSource.toString("base64");
const directory = await mkdtemp(join(tmpdir(), "liveward-site-favicon-"));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN ?? "google-chrome",
    headless: true,
  });
  const context = await browser.newContext({ acceptDownloads: true, offline: true });
  const requests = [];
  const errors = [];
  context.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  const tab = await context.newPage();
  await tab.setContent(
    '<label>Saved revision <select id="revision">' +
      revisions
        .map(
          ({ revisionId, siteName }) =>
            '<option value="' + revisionId + '">' + siteName + "</option>",
        )
        .join("") +
      '</select></label><button type="button">Download</button>',
  );
  await tab.evaluate(
    async ({ moduleUrl, revisions }) => {
      const { buildSiteRevisionArtifact } = await import(moduleUrl);
      const select = document.querySelector("#revision");
      document.querySelector("button").onclick = () => {
        const selected = select.value;
        const revision = revisions.find(({ revisionId }) => selected === revisionId);
        const artifact = buildSiteRevisionArtifact(selected, revision, {
          maxBytes: 160000,
          maxChars: 160000,
        });
        if (!artifact.ok || artifact.favicon !== revision.expectedFavicon)
          throw new Error("fixture artifact missing");
        const link = document.createElement("a");
        link.download = selected + ".html";
        link.href = URL.createObjectURL(new Blob([artifact.html], { type: "text/html" }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      };
    },
    { moduleUrl, revisions },
  );

  const offlineTab = await context.newPage();
  // Reuse a real file tab so both no-icon cases follow previously loaded icons.
  for (const selected of revisions) {
    await tab.getByLabel("Saved revision").selectOption(selected.revisionId);
    const [download] = await Promise.all([
      tab.waitForEvent("download", { timeout: 5000 }),
      tab.getByRole("button", { name: "Download" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), selected.revisionId + ".html");
    const path = join(directory, download.suggestedFilename());
    await download.saveAs(path);
    const document = await readFile(path, "utf8");
    const selectedIcon = href(selected);
    if (!selectedIcon) assert.equal(document, selected.html);
    for (const revision of revisions) {
      const icon = href(revision);
      if (icon) assert.equal(document.includes(icon), revision === selected);
    }

    await offlineTab.goto(pathToFileURL(path).href, { waitUntil: "load" });
    const reopened = await offlineTab.evaluate(async () => {
      const links = [...document.head.querySelectorAll('link[rel="icon"]')];
      let dimensions = null;
      if (links.length) {
        const icon = new Image();
        icon.src = links[0].href;
        await icon.decode();
        dimensions = [icon.naturalWidth, icon.naturalHeight];
      }
      return {
        revisionId: document.querySelector("main")?.dataset.revision,
        links: links.length,
        href: links[0]?.href ?? null,
        dimensions,
      };
    });
    assert.deepEqual(reopened, {
      revisionId: selected.revisionId,
      links: selectedIcon ? 1 : 0,
      href: selectedIcon,
      dimensions: selectedIcon ? [32, 32] : null,
    });
  }
  await offlineTab.close();
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log("PASS: stock Chrome reopens default, opted-out and legacy favicon downloads offline");
} finally {
  try {
    await browser?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
