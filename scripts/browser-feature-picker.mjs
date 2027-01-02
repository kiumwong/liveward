/* global document, innerWidth */
// Inspire feature picker, end to end in stock Chrome via Playwright.
// Local fixtures and mocked API only: no Cloudflare calls, no inference.
// Chrome runs with its normal launch configuration (site and sandboxed-frame
// process isolation unchanged); the Studio's preview sandbox and CSP are the
// shipped ones.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { inspectSnapshot } from "../src/references.mjs";
import { previewDocument } from "../public/design.js";
import { resolveCuratedPhotos } from "../public/curated-photos.js";
import { injectFonts } from "../src/fonts/inject.mjs";

import {
  historicalStudioSource,
  historicalStudioMarkup,
} from "../tests/fixtures/historical-studio-source.mjs";
const assets = new Map();
for (const name of [
  "index.html",
  "style.css",
  "lw-shell-footer.css",
  "app.js",
  "v1-favicon-marker.mjs",
  "site-favicon.mjs",
  "design.js",
  "reference-visual.js",
  "starter-previews.js",
  "feature-labels.js",
  "curated-photos.js",
  "curated-detection.js",
  "refine-presentation.mjs",
  "curated-credits.js",
  "photo-swap.js",
  "curated-photos-data.js",
  "content-csp.js",
  "studio-public-auth.js",
  "lw-photo-editor.mjs",
  "lw-photo-slots.mjs",
  "lw-photo-preview-bridge.mjs",
  "lw-photo-upload.mjs",
]) {
  const bytes = await readFile(new URL("../public/" + name, import.meta.url));
  assets.set(
    "/" + name,
    name === "app.js"
      ? Buffer.from(historicalStudioSource(bytes.toString("utf8")))
      : name === "index.html"
        ? Buffer.from(historicalStudioMarkup(bytes.toString("utf8")))
        : bytes,
  );
}
// A small-business page analysed by the real snapshot inspector, so the
// Studio receives genuine detected features.
const page = `<!doctype html><html><body>
<section class="hero"><h1>Bistro</h1><img src="/a.jpg" alt=""></section>
<section id="menu"><h2>Menu</h2><ul><li>Toast $8</li><li>Eggs $12</li><li>Pancakes $11</li><li>Coffee $4</li></ul></section>
<section><h2>Reserve</h2><iframe src="https://widgets.opentable.com/x"></iframe></section>
<section><h2>Questions</h2><details><summary>A</summary>a</details><details><summary>B</summary>b</details><details><summary>C</summary>c</details></section>
</body></html>`;
const evidence = await inspectSnapshot("https://bistro.example/", page);

let lastGenerate = null;
let lastMarker = null;
let requests = 0;
const read = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
};
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/model-default")
      return json(res, 200, { model: "@cf/google/gemma-4-26b-a4b-it" });
    if (url.pathname === "/api/health") return json(res, 200, { configured: true });
    if (url.pathname === "/api/auth/google/public/status") return json(res, 404, {});
    if (url.pathname === "/api/references" && req.method === "POST") {
      await read(req);
      return json(res, 200, { evidence, projectionStatus: "unavailable", readBy: "browser" });
    }
    if (url.pathname === "/api/generate" && req.method === "POST") {
      lastGenerate = await read(req);
      // A marker unique to this request proves this page is the one shown.
      lastMarker = "Picker page " + ++requests + "-" + Date.now();
      return json(res, 200, {
        html: `<!doctype html><html><head><title>Picker</title></head><body><nav><a id="nav-about" href="#about" target="_blank">About</a> <a id="nav-menu" href="menu.html">Menu</a></nav><main><h1 id="picker-marker">${lastMarker}</h1><div style="height:2000px"></div><section id="about"><h2>About</h2></section></main></body></html>`,
        model: "mock",
        quality: { total: 0 },
      });
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (!assets.has(path)) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      "content-type",
      path.endsWith(".js") || path.endsWith(".mjs")
        ? "text/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    res.end(assets.get(path));
  } catch {
    res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  headless: true,
});
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const tab = await context.newPage();
    const errors = [];
    tab.on("pageerror", (e) => errors.push(e.message));
    await tab.goto(origin + "/");
    // The founder token field sits in a collapsed panel; set it as the
    // other Studio checks do.
    await tab.evaluate(() => {
      const token = document.querySelector("#token");
      token.value = "test-token";
      token.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await tab.click("#optionsToggle");
    await tab.fill("#referenceUrl", "https://bistro.example/");
    await tab.fill("#referenceTrait", "the menu and booking");
    await tab.check("#referenceConsent");
    await tab.click("#addReference");
    const group = tab.locator("#referenceList .reference-features");
    await group.waitFor();
    // A site read by the browser fallback says so on its entry.
    assert.match(
      await tab.locator("#referenceList p").first().textContent(),
      /Read with Cloudflare's browser/,
    );
    assert.equal(await group.locator("legend").textContent(), "Features to borrow");
    assert.deepEqual(
      (await group.locator("label").allTextContents()).map((t) => t.trim()),
      [
        "Big photo at the top",
        "Menu or price list",
        "Online booking section",
        "Common questions (FAQ) with expandable answers",
      ],
    );
    const note = await tab
      .locator("#" + (await group.getAttribute("aria-describedby")))
      .textContent();
    assert.match(note, /design requests/);
    assert.match(note, /Forms are layout only/);
    assert.equal(
      await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    for (const box of await group.locator("label").all())
      assert.ok((await box.boundingBox()).height >= 32, "feature row too short to tap");
    await group.locator("label").nth(1).click();
    await group.locator("label").nth(2).click();
    // Too-close guard: 2 of 4 is fine; ticking a third of 4 shows the note.
    const close = group.locator(".reference-close-note");
    assert.equal(await close.isVisible(), false);
    await group.locator("label").nth(3).click();
    await close.waitFor({ state: "visible" });
    assert.match(await close.textContent(), /picked a lot of this site/);
    assert.match(await close.textContent(), /colors, fonts and section order/);
    assert.match(await close.textContent(), /will aim for different/);
    assert.doesNotMatch(await close.textContent(), /will use different/);
    await group.locator("label").nth(3).click();
    await close.waitFor({ state: "hidden" });
    // Feature Library: catalog features with no website, capped at 6.
    const library = tab.locator("#featureLibrary");
    assert.equal(
      await library.locator("legend").textContent(),
      "Or pick features from Liveward's library",
    );
    const libraryNote = await tab
      .locator("#" + (await library.getAttribute("aria-describedby")).split(" ")[0])
      .textContent();
    assert.match(libraryNote, /No website needed/);
    assert.match(libraryNote, /one style\s+per section/);
    const options = library.locator("label");
    const labels = (await options.allTextContents()).map((t) => t.trim());
    assert.ok(labels.includes("Book-now button") && labels.includes("Customer reviews"));
    assert.ok(!labels.includes("Online booking section"), "library must not offer an embed");
    for (const box of await options.all())
      assert.ok((await box.boundingBox()).height >= 32, "library row too short to tap");
    const count = tab.locator("#featureLibraryCount");
    assert.equal(await count.getAttribute("role"), "status");
    assert.match(await library.getAttribute("aria-describedby"), /featureLibraryCount/);
    assert.equal((await count.textContent()).trim(), "0 of 6 picked.");
    for (let i = 0; i < 6; i++) await options.nth(i).locator("input").check();
    assert.equal(await options.nth(6).locator("input").isDisabled(), true);
    assert.match(await count.textContent(), /^6 of 6 picked\. Untick one/);
    // Keyboard: focus stays on the box after toggling with Space.
    await options.nth(5).locator("input").focus();
    await tab.keyboard.press("Space");
    assert.equal(
      await options
        .nth(5)
        .locator("input")
        .evaluate((b) => b === document.activeElement),
      true,
    );
    assert.equal((await count.textContent()).trim(), "5 of 6 picked.");
    assert.equal(await options.nth(6).locator("input").isDisabled(), false);
    for (let i = 0; i < 6; i++) await options.nth(i).locator("input").uncheck();
    assert.equal(await options.nth(6).locator("input").isDisabled(), false);
    await library.getByLabel("Customer reviews", { exact: true }).check();
    await library.getByLabel("Book-now button", { exact: true }).check();
    assert.equal(
      await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    if (process.env.SCREENSHOT_DIR)
      await tab
        .locator("#options")
        .screenshot({ path: process.env.SCREENSHOT_DIR + "/feature-library-" + width + ".png" });
    await tab.fill("#prompt", "A brunch cafe with a short menu and table booking by phone.");
    lastGenerate = null;
    await tab.click("#generate");
    await tab.waitForFunction(() => !document.querySelector("#editor").hidden);
    assert.deepEqual(lastGenerate.references[0].borrow, ["menu-list", "booking-embed"]);
    assert.deepEqual(lastGenerate.libraryFeatures, ["reviews-quotes", "booking-link"]);
    assert.equal(lastGenerate.references[0].trait, "the menu and booking");
    // This request's page must be rendered and visible in the preview.
    await tab.locator("#preview").scrollIntoViewIfNeeded();
    const heading = tab.frameLocator("#preview").locator("#picker-marker");
    await heading.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await heading.textContent(), lastMarker);
    const box = await heading.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, "marker has no rendered box");
    // Code -> Preview: new content is set while the preview is hidden behind
    // the code tab; revealing the preview must show that new page.
    const firstMarker = lastMarker;
    await tab.click("#showCode");
    // #281/Dot: use the visible Refine control for the actual mount mode.
    // Workspace-on: disclosure summary (real pointer, 44px + expansion).
    // Workspace-off: summary is hidden by design, legacy Refine tab visible.
    const refineSummary = tab.locator('[data-inspector-group="refine"] > summary');
    if (await refineSummary.isVisible()) {
      await refineSummary.scrollIntoViewIfNeeded();
      const summaryBox = await refineSummary.boundingBox();
      assert.ok(summaryBox && summaryBox.height >= 44, "Refine summary under 44px");
      await refineSummary.click();
    } else {
      await tab.click("#tabRefine");
    }
    await tab.locator("#refineInput").waitFor({ state: "visible" });
    await tab.fill("#refineInput", "Make the menu warmer.");
    await tab.click("#refine");
    await tab.locator("#candidateApply").waitFor({ state: "visible" });
    await tab.click("#candidateApply");
    await tab.waitForFunction(() => document.querySelector("#candidatePanel").hidden);
    assert.notEqual(lastMarker, firstMarker);
    assert.deepEqual(lastGenerate.libraryFeatures, ["reviews-quotes", "booking-link"]);
    assert.equal(await tab.locator("#preview").isHidden(), true);
    await tab.click("#showPreview");
    await tab.locator("#preview").scrollIntoViewIfNeeded();
    const revealed = tab.frameLocator("#preview").locator("#picker-marker");
    await revealed.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await revealed.textContent(), lastMarker);
    const revealedBox = await revealed.boundingBox();
    assert.ok(revealedBox && revealedBox.width > 0 && revealedBox.height > 0);
    // Links inside the preview must not navigate the frame away (issue:
    // clicking nav links replaced the preview with an error page). An
    // in-page link scrolls in place; a link to another page keeps the preview.
    const site = tab.frameLocator("#preview");
    const frameOf = () => tab.frames().find((f) => f !== tab.mainFrame());
    await site.locator("#nav-about").click();
    await site.locator("#about").waitFor({ state: "visible" });
    assert.ok((await frameOf().evaluate("scrollY")) > 1000, "in-page link did not scroll");
    // The Studio's repair pass has already turned the other-page link into
    // "#"; the preview then points it at this frame's own document.
    assert.equal(await site.locator("#nav-about").getAttribute("href"), "about:srcdoc#about");
    assert.equal(await site.locator("#nav-about").getAttribute("target"), null);
    assert.equal(await site.locator("#nav-menu").getAttribute("href"), "about:srcdoc#");
    await site.locator("#nav-menu").click();
    await tab.waitForTimeout(500);
    assert.match(frameOf().url(), /^about:srcdoc/);
    assert.equal(await site.locator("#picker-marker").textContent(), lastMarker);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: Inspire feature picker in stock Chrome — detected features, ticks and note sent, this request's page visible in the preview, also after Code -> Preview, links stay in the preview, at " +
        width,
    );

    // Use the real import/download controls with a licensed embedded photo and heading font.
    const imported = injectFonts(
      resolveCuratedPhotos(
        `<!doctype html><html><head><title>Offline café</title>
        <meta property="og:image" content="/photos/guarded.webp">
        <style>h1{font:400 32px Anton,sans-serif}</style></head><body>
        <h1 id="export-title">Offline bakery café</h1><img id="export-photo" data-slot="hero">
        <a id="export-link" href="#export-menu">Menu</a><div style="height:1700px"></div>
        <section id="export-menu" style="min-height:100vh"><h2>Menu</h2></section></body></html>`,
      ).html,
    ).html;
    assert.match(imported, /data:image\/webp;base64,/);
    assert.match(imported, /data:font\/woff2;base64,/);
    const outbound = [];
    await context.route(/^https?:/, async (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      outbound.push(url);
      await route.abort();
    });
    const scratch = await mkdtemp(join(tmpdir(), "liveward-exports-"));
    try {
      await tab.locator("#import").setInputFiles({
        name: "offline-cafe.html",
        mimeType: "text/html",
        buffer: Buffer.from(imported),
      });
      await tab.waitForFunction((html) => document.querySelector("#code").value === html, imported);
      const draft = async () => [
        await tab.locator("#code").inputValue(),
        await tab.locator("#draftState").textContent(),
      ];
      const before = await draft();
      const measure = (image) =>
        image.evaluate(async (img) => {
          await img.decode();
          const doc = img.ownerDocument;
          await doc.fonts.ready;
          return {
            src: img.getAttribute("src"),
            alt: img.getAttribute("alt"),
            width: img.naturalWidth,
            height: img.naturalHeight,
            fontLoaded: Array.from(doc.fonts).some(
              (font) => font.family.replaceAll('"', "") === "Anton" && font.status === "loaded",
            ),
          };
        });
      const preview = await measure(site.locator("#export-photo"));
      assert.ok(preview.width > 0 && preview.height > 0 && preview.fontLoaded);
      assert.match(preview.src, /^data:image\/webp;base64,/);
      assert.ok(preview.alt);
      const files = [];
      await tab.evaluate(() => {
        const d = globalThis.document.querySelector(".editor-overflow");
        if (d && !d.open) d.querySelector("summary")?.click();
      });
      for (let i = 0; i < 2; i++) {
        const [download] = await Promise.all([
          tab.waitForEvent("download", { timeout: 10000 }),
          tab.locator("#download").click(),
        ]);
        assert.equal(download.suggestedFilename(), "liveward-website.html");
        const path = join(scratch, "export-" + i + ".html");
        await download.saveAs(path);
        files.push(path);
        assert.deepEqual(await draft(), before, "Download changed the Studio draft");
      }
      const first = await readFile(files[0]);
      assert.deepEqual(await readFile(files[1]), first);
      assert.doesNotMatch(first.toString(), /\/photos\/guarded\.webp/);

      await context.setOffline(true);
      const offline = await context.newPage();
      const network = [];
      offline.on("request", (request) => {
        if (/^https?:/.test(request.url())) network.push(request.url());
      });
      const url = pathToFileURL(files[0]).href;
      await offline.goto(url);
      assert.deepEqual(await measure(offline.locator("#export-photo")), preview);
      await offline.locator("#export-link").click();
      await offline.waitForURL(url + "#export-menu");
      assert.ok((await offline.evaluate(() => document.defaultView.scrollY)) > 1000);
      assert.deepEqual(network, []);
      assert.deepEqual(outbound, []);
      await offline.close();
      console.log("PASS: repeat Studio exports match and reopen offline at " + width);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    await context.close();
  }
  // Scoped fallback check: an unrepaired other-page link in a preview
  // document must not navigate the sandboxed frame away from its document.
  {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.goto(origin + "/");
    const doc = previewDocument(
      '<!doctype html><html><head></head><body><a id="away" href="menu.html">Menu</a><h1 id="stay">Stay</h1></body></html>',
    );
    await tab.evaluate((srcdoc) => {
      document.body.innerHTML = '<iframe id="fixture" sandbox=""></iframe>';
      document.getElementById("fixture").srcdoc = srcdoc;
    }, doc);
    const site = tab.frameLocator("#fixture");
    await site.locator("#stay").waitFor({ state: "visible" });
    assert.equal(await site.locator("#away").getAttribute("target"), "_blank");
    await site.locator("#away").click();
    await tab.waitForTimeout(500);
    const frame = tab.frames().find((f) => f !== tab.mainFrame());
    assert.equal(frame.url(), "about:srcdoc");
    assert.equal(await site.locator("#stay").textContent(), "Stay");
    console.log("PASS: preview fallback keeps an unrepaired other-page link inside the frame");
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
