import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LIBRARY_FEATURES as ids } from "../public/feature-labels.js";
import { historicalStudioMarkup } from "../tests/fixtures/historical-studio-source.mjs";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? process.env.CHROME_PATH ?? "google-chrome",
});
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: width === 390,
    });
    page.setDefaultTimeout(2500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (
        u.origin !== "https://studio.test" ||
        !/^\/[a-z0-9./-]*$/i.test(u.pathname) ||
        u.pathname.includes("..")
      )
        return route.abort();
      if (u.pathname.startsWith("/api/")) return route.fulfill({ status: 503, body: "{}" });
      const path = "public" + u.pathname;
      if (path === "public/")
        return route.fulfill({
          contentType: "text/html",
          // This harness intentionally strips browser entry scripts and mounts the
          // landing manually. Real startup remains covered by the joined native bridge.
          body: historicalStudioMarkup(await readFile("public/index.html", "utf8")).replace(
            /<script[^>]*><\/script>/g,
            "",
          ),
        });
      try {
        await route.fulfill({
          body: await readFile(path),
          contentType: path.endsWith(".css") ? "text/css" : "application/javascript",
        });
      } catch {
        errors.push(path);
        await route.abort();
      }
    });
    const mount = async () =>
      page.evaluate(async () => {
        globalThis.document.documentElement.dataset.workspaceMount = "on";
        const { mountLanding } = await import("/lw-landing.mjs");
        globalThis.landing = mountLanding({ env: { R92_FE1_ENABLED: "true" } });
      });
    await page.goto("https://studio.test/");
    await page.evaluate(async () => {
      await import("/app.js");
    });
    await mount();
    const click = async (s) => (width === 390 ? page.locator(s).tap() : page.locator(s).click());
    const launch = "#lw-library-open",
      pick = "#lw-sample [data-pick]",
      apply = width === 390 ? "#lw-inspiration-bar [data-apply]" : "#lw-inspiration [data-apply]",
      home = "#lw-route-create";
    await page.fill("#lw-landing-brief", "Café");
    assert.ok(await page.isDisabled("#lw-route-editor"));
    // The AI model choice: a default, every option fits the page, and it is saved with the idea.
    await click("details:has(#lw-landing-model) summary");
    assert.deepEqual(
      await page.$$eval("#lw-landing-model option", (all) => all.map((o) => o.value)),
      ["auto", "gemma", "qwen", "glm", "gpt"],
    );
    assert.equal(await page.inputValue("#lw-landing-model"), "auto");
    await page.selectOption("#lw-landing-model", "gpt");
    assert.equal(await page.evaluate(() => globalThis.landing.getState().model), "gpt");
    assert.ok(
      await page.evaluate(() =>
        Object.values(globalThis.localStorage).some((v) => v.includes('"model":"gpt"')),
      ),
    );
    // Testing models appear only once the signed-in account is offered them.
    await page.evaluate(() =>
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          identityKey: () => "k",
          testingModels: async () => [
            { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", recommended: true },
          ],
        },
      }),
    );
    await page.locator('#lw-landing-model option[value="gemini-3.6-flash"]').waitFor({
      state: "attached",
    });
    assert.equal(await page.inputValue("#lw-landing-model"), "gpt");
    await page.selectOption("#lw-landing-model", "gemini-3.6-flash");
    assert.match(await page.innerText("#lw-landing-model-hint"), /people may read it/);
    if (process.env.LW_LIBRARY_SHOTS)
      await page.screenshot({ path: process.env.LW_LIBRARY_SHOTS + "/model-" + width + ".png" });
    await page.evaluate(() => globalThis.landing.setSignedIn(false));
    assert.equal(await page.inputValue("#lw-landing-model"), "auto");
    await page.evaluate(() => globalThis.localStorage.clear());
    await page.goto("https://studio.test/");
    await page.evaluate(async () => {
      await import("/app.js");
    });
    await mount();
    await page.fill("#lw-landing-brief", "Café");
    assert.ok(await page.isDisabled("#lw-route-publish"));
    // The real shared footer and V8 hero must work on both phone and laptop,
    // including short screens with the approved noncompact V8 spacing.
    assert.equal(await page.locator(".lw-studio-footer").count(), 1);
    assert.ok(await page.isVisible(".lw-studio-footer"));
    assert.ok(await page.isDisabled("#lw-foot-editor"));
    assert.ok(await page.isDisabled("#lw-foot-publish"));
    assert.ok(await page.isDisabled("#lw-foot-websites"));
    await page.locator(".lw-footer-base").scrollIntoViewIfNeeded();
    const shellLayout = async () =>
      page.evaluate(() => {
        const d = globalThis.document;
        const hero = d.querySelector(".lw-landing-hero h1");
        const style = globalThis.getComputedStyle(hero);
        const footer = d.querySelector(".lw-studio-footer");
        return {
          fontWeight: style.fontWeight,
          fontSize: Number.parseFloat(style.fontSize),
          overflow: d.documentElement.scrollWidth > globalThis.innerWidth,
          footerOutsideMain: !d.querySelector("#studioMain").contains(footer),
          minimumTarget: Math.min(
            ...Array.from(
              footer.querySelectorAll("button, a"),
              (el) => el.getBoundingClientRect().height,
            ),
          ),
        };
      });
    const layout = await shellLayout();
    assert.equal(layout.fontWeight, "650");
    assert.equal(layout.fontSize, width === 390 ? 32 : 56);
    assert.equal(layout.overflow, false);
    assert.equal(layout.footerOutsideMain, true);
    assert.ok(layout.minimumTarget >= 44);
    if (width === 1440) {
      await page.setViewportSize({ width: 1280, height: 720 });
      const short = await shellLayout();
      assert.equal(short.overflow, false);
      assert.ok(short.minimumTarget >= 44);
      await page.setViewportSize({ width, height: 900 });
    }
    await click("#lw-foot-templates");
    assert.ok(await page.locator("#lw-landing-search:focus").count());
    await click("#lw-foot-library");
    assert.ok(await page.isVisible("#lw-library"));
    assert.ok(await page.isHidden(".lw-landing-card"));
    await click(home);
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café");
    const cardWidth = await page
      .locator(".lw-landing-card")
      .evaluate((el) => el.getBoundingClientRect().width);
    assert.equal(cardWidth, width === 390 ? 358 : 1120);
    await click("#lw-route-inspiration");
    await click("#lw-route-library");
    assert.equal(await page.locator(".feature .peek").count(), 19);
    assert.ok(await page.isHidden(".lw-landing-card"));
    assert.ok(await page.isVisible("#lw-choices"));
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      true,
    );
    assert.equal(await page.innerText("#lw-library-found"), "19 features");
    assert.equal(await page.innerText("#lw-library-count"), "0 / 6 selected");
    assert.equal(await page.isVisible("#lw-inspiration-bar"), width === 390);
    for (const b of await page.locator("[data-apply]").all()) assert.ok(await b.isDisabled());
    const hits = await page.evaluate(() => {
      const d = globalThis.document;
      const footer = d.querySelector("#lw-inspiration-bar");
      let tested = 0,
        leaks = 0;
      for (const box of d.querySelectorAll("#lw-library .pick input")) {
        const y = box.getBoundingClientRect().top + globalThis.scrollY;
        globalThis.scrollTo(0, y - footer.getBoundingClientRect().top - 12);
        const rect = box.getBoundingClientRect(),
          foot = footer.getBoundingClientRect();
        const cy = rect.top + rect.height / 2;
        if (cy >= foot.top && cy < foot.bottom) {
          tested++;
          if (!footer.contains(d.elementFromPoint(rect.left + rect.width / 2, cy))) leaks++;
        }
      }
      globalThis.scrollTo(0, 0);
      return { tested, leaks };
    });
    if (width === 390) assert.ok(hits.tested > 0);
    assert.equal(hits.leaks, 0);

    for (const id of ids) {
      const card = page
        .locator("#lw-library .feature")
        .filter({ has: page.locator('input[value="' + id + '"]') });
      await card.locator(".peek").click();
      assert.ok(await page.locator("#lw-sample .demo").innerHTML());
      assert.equal(
        await page.locator("#lw-sample").evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
        id,
      );
      if (id.endsWith("carousel")) {
        await click('#lw-sample [data-step="1"]');
        assert.match(await page.locator("#lw-sample .slideControls").innerText(), /2 of/);
      }
      await click("#lw-sample .samplefoot [data-close]");
    }
    await page.fill("#lw-library-search", "nonexistent");
    assert.equal(await page.locator(".feature .peek").count(), 0);
    await page.fill("#lw-library-search", "");
    await click("#lw-library .filters button:nth-child(3)");
    assert.equal(await page.locator(".feature .peek").count(), 3);
    await click("#lw-library .filters button:first-child");
    await click("#lw-library .feature:first-child .peek");
    await click(pick);
    const editNote = async (selector, value) => {
      await click(selector);
      await page.fill("#lw-note-text", value);
      await click("#lw-note [data-save]");
    };
    const notes = () =>
      page.evaluate(() => globalThis.landing.getState().featureInstructions ?? "");
    await editNote("#lw-library .card-note", "Use warm light");
    for (let i = 2; i <= 6; i++) await click("#lw-library .feature:nth-child(" + i + ") input");
    await click("#lw-library .feature:nth-child(7) .peek");
    assert.ok(await page.isDisabled(pick));
    await page.keyboard.press("Escape");
    await click(apply);
    const state = () => page.evaluate(() => globalThis.landing.getState().libraryFeatures);
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.match(await notes(), /Use warm light/);
    await page.fill("#lw-landing-brief", "x".repeat(4000));
    assert.ok(await page.isDisabled("#lw-landing-create"));
    await page.fill("#lw-landing-brief", "Café");
    assert.ok(await page.isEnabled("#lw-landing-create"));
    await page.reload();
    await page.evaluate(async () => {
      await import("/app.js");
    });
    await mount();
    assert.deepEqual(await state(), ids.slice(0, 6));
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await click(home);
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.match(await page.innerText("#lw-landing-create-status"), /^Staged choices kept/);
    await click(launch);
    assert.equal(await page.isChecked("#lw-library .feature:first-child input"), false);
    // Undoing the change by hand leaves nothing staged.
    await click("#lw-library .feature:first-child input");
    await editNote("#lw-library .feature:first-child .card-note", "Use warm light");
    await click(home);
    assert.equal(await page.innerText("#lw-landing-create-status"), "");
    assert.match(await notes(), /Use warm light/);
    await editNote("#lw-library-summary .lw-pick-row:first-child .card-note", "Use warm light");
    assert.ok(await page.locator("#lw-library-summary .card-note:focus").count());
    await click("#lw-library-summary .lw-pick-row:first-child button:first-child");
    assert.equal(await notes(), "");
    assert.deepEqual(await state(), ids.slice(1, 6));
    await page.evaluate(() => {
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          resolveInspiration: async () => ({
            status: "resolved",
            detected: [["gallery-carousel", "invalid"]],
          }),
        },
      });
    });
    await click("#lw-route-inspiration");
    await click("#lw-route-analyze");
    await page.fill("#lw-landing-ref", "https://sample.example/");
    await page.check("#lw-landing-rights");
    assert.equal(await page.innerText("#lw-landing-analyze"), "Analyze website");
    await click("#lw-landing-analyze");
    await click(".lw-detected button");
    await click(pick);
    // Staged websites and picks are not part of the idea until Use inspiration.
    const references = () => page.evaluate(() => globalThis.landing.getState().references);
    assert.deepEqual(await references(), []);
    assert.match(await page.innerText("#lw-choices"), /sample\.example\s+Photo gallery: slideshow/);
    assert.deepEqual(await state(), ids.slice(1, 6));
    await editNote(".lw-detected .card-note", "Keep the gallery simple");
    assert.match(await page.innerText("#lw-choices"), /Keep the gallery simple/);
    assert.equal(await notes(), "");
    await click(apply);
    assert.deepEqual((await references())[0].borrow, ["gallery-carousel"]);
    assert.match(await notes(), /Website 1 .*Keep the gallery simple/);
    await click("#lw-route-inspiration");
    await click('button[aria-label^="Remove inspiration website"]');
    assert.match(await notes(), /Keep the gallery simple/);
    await click(apply);
    assert.equal(await notes(), "");
    assert.deepEqual(await state(), ids.slice(1, 6));
    // Exercise the actual controller and account reference client with a
    // synthetic transport. No DNS, third-party website or model calls.
    await page.evaluate(async () => {
      const w = globalThis;
      const { createCreationContract } = await import("/join/studio-join.mjs");
      const { createLandingCreateController } = await import("/lw-landing-create.mjs");
      const { createAccountReferenceClient } = await import("/account-reference-client.mjs");
      w.reads = [];
      w.sends = [];
      w.who = {
        accountRef: "w1_" + "a".repeat(43),
        epoch: 1,
        status: "active",
        expiresAt: Date.now() + 600000,
      };
      const get = () => w.who;
      const contract = createCreationContract({
        doc: w.document,
        identityHolder: { get },
        quotaAdapter: {
          refresh: async () => ({ known: true }),
          snapshot: { known: true, generateRemaining: 2 },
        },
        submit: async (kind, input) => {
          w.sends.push({ kind, input, prompt: w.document.getElementById("prompt").value });
          return { status: "ok" };
        },
        appSeam: {
          getCurrentProjectId: () => "sample",
          getHtml: () => "<html><body>Bakery</body></html>",
        },
      });
      contract.enableInspiration(
        createAccountReferenceClient({
          getIdentity: get,
          fetchFn: async (path, options) => {
            if (path !== "/api/references") throw Error("Unexpected request");
            const { url } = JSON.parse(options.body);
            w.reads.push(url);
            if (url.includes("blocked") && w.reads.filter((x) => x === url).length === 1)
              return w.Response.json(
                { status: "reference_failed", code: "access_blocked" },
                { status: 422 },
              );
            if (url.includes("slow"))
              await new Promise((resolve) => {
                w.completeRead = resolve;
              });
            const features = url.includes("empty")
              ? []
              : [{ id: "gallery-grid" }, { id: "menu-list" }, { id: "faq-list" }];
            return w.Response.json({
              status: "resolved",
              evidence: {
                source: url,
                kind: "website",
                schemaVersion: 1,
                digest: "b".repeat(64),
                coverage: "partial",
                observations: { features },
              },
            });
          },
        }),
      );
      const controller = createLandingCreateController({
        getIdentity: get,
        getLandingState: () => w.landing.getState(),
        creationContract: contract,
        onHandoff: () => true,
      });
      w.landing.setComposition({
        auth: { signedIn: true },
        createController: controller,
        onMyWebsites: async () => {},
      });
    });
    const addWebsite = async (name) => {
      if (await page.isHidden("#lw-inspiration")) await click("#lw-landing-inspiration-toggle");
      await page.fill("#lw-landing-ref", "https://" + name + ".example/");
      await page.check("#lw-landing-rights");
      await click("#lw-landing-analyze");
    };
    const reads = () => page.evaluate(() => globalThis.reads);
    const first = ".lw-landing-inspire-chip:first-child";
    await addWebsite("large");
    await page
      .locator(first + " .lw-detected button")
      .first()
      .click();
    await click(pick);
    await editNote(first + " .card-note", "Preserve spacing");
    await addWebsite("blocked");
    await page.locator('[data-state="failed"] button').first().waitFor();
    assert.match(await page.innerText(first), /only part/);
    assert.equal(await page.locator(first + ' [aria-pressed="true"]').count(), 1);
    assert.equal((await reads()).length, 2);
    await click('button[aria-label^="Retry checking"]');
    await page.locator(".lw-landing-inspire-chip:nth-child(2) .lw-detected").waitFor();
    assert.deepEqual(await reads(), [
      "https://large.example/",
      "https://blocked.example/",
      "https://blocked.example/",
    ]);
    await addWebsite("empty");
    await click(".lw-detected button:has-text('Browse Feature Library')");
    await click(apply);
    assert.match(await notes(), /Preserve spacing/);
    assert.equal(await page.evaluate(() => globalThis.sends.length), 0);
    await click("#lw-landing-create");
    await page.locator("#lw-landing-consent-dialog[open]").waitFor();
    assert.match(await page.textContent("#lw-note-review"), /Preserve spacing/);
    await click("#lw-landing-consent-cancel");
    assert.equal((await reads()).length, 4);
    assert.equal(await page.evaluate(() => globalThis.sends.length), 0);
    await click('button[aria-label="Remove inspiration website https://empty.example/"]');
    // An in-flight check must not orphan a preview or note for a ready site.
    for (const mode of ["note", "pick"]) {
      await page.evaluate(() => {
        globalThis.completeRead = null;
      });
      await addWebsite("slow-" + mode);
      await page.waitForFunction(() => !!globalThis.completeRead);
      if (mode === "note") {
        await click(first + " .card-note");
        await page.fill("#lw-note-text", "Retain this note");
      } else
        await page
          .locator(first + " .lw-detected button[aria-pressed=false]")
          .first()
          .click();
      await page.evaluate(() => globalThis.completeRead());
      await page.waitForFunction(
        () => !globalThis.document.querySelector(".lw-landing-inspire-chip[data-state=checking]"),
      );
      if (mode === "note") {
        await click("#lw-note [data-save]");
        assert.match(await page.innerText("#lw-choices"), /Retain this note/);
        assert.match(await page.innerText(first + " .card-note"), /Edit note/);
      } else {
        await click(pick);
        assert.equal(await page.locator(first + " [aria-pressed=true]").count(), 2);
        await page
          .locator(first + " .lw-detected button[aria-pressed=false]")
          .first()
          .click();
        await click(pick);
        assert.match(await page.innerText(first), /different colors, fonts and section order/);
      }
      await click('button[aria-label^="Remove inspiration website https://slow-"]');
      await click(apply);
    }
    await page.evaluate(() => {
      globalThis.completeRead = null;
    });
    await addWebsite("slow");
    await page.waitForFunction(() => !!globalThis.completeRead);
    // Unfinished checks cannot be used yet. Leaving parks the site; the answer still arrives.
    assert.ok(await page.isDisabled(apply));
    await click(home);
    const createStatus = () => page.innerText("#lw-landing-create-status");
    assert.match(await createStatus(), /^Checking/);
    await page.fill("#lw-landing-brief", "Café two");
    await page.evaluate(() => globalThis.completeRead());
    await page.waitForFunction(
      () => !globalThis.document.getElementById("lw-landing-create").hasAttribute("aria-busy"),
    );
    assert.equal(await createStatus(), "Website checked. Open Inspiration to choose what to use.");
    assert.equal(
      await page.evaluate(() => globalThis.document.activeElement.id),
      "lw-landing-brief",
    );
    assert.equal((await references()).length, 2);
    const stored = () => page.evaluate(() => JSON.stringify({ ...globalThis.localStorage }));
    assert.doesNotMatch(await stored(), /slow\.example/);
    await click("#lw-route-inspiration");
    assert.equal(await page.locator('.lw-landing-inspire-chip[data-state="ready"]').count(), 3);
    // Every way out keeps the parked site and its picks, and none of them reach the idea.
    const third = ".lw-landing-inspire-chip:nth-child(3)";
    await page
      .locator(third + " .lw-detected button")
      .first()
      .click();
    await click(pick);
    await editNote(third + " .card-note", "Parked note");
    await click("#lw-route-library");
    await click("#lw-library .feature:first-child input");
    const leave = {
      create: () => click(home),
      escape: () => page.press("#lw-library-search", "Escape"),
      templates: () => click("#lw-foot-templates"),
      websites: () => click("#lw-landing-my-websites"),
      history: async () => {
        await click(home);
        await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("popstate")));
      },
    };
    for (const [name, go] of Object.entries(leave)) {
      await go();
      assert.ok(await page.isHidden("#lw-inspiration"), name);
      assert.equal((await references()).length, 2, name);
      assert.deepEqual(await state(), ids.slice(1, 6), name);
      assert.doesNotMatch(await notes(), /Parked note/, name);
      assert.doesNotMatch(await stored(), /slow\.example|Parked note/, name);
      await click(launch);
      assert.ok(await page.isChecked("#lw-library .feature:first-child input"), name);
      assert.match(await page.innerText("#lw-choices"), /slow\.example[^]*Parked note/, name);
    }
    // Changing the idea itself while choices are parked carries over to them.
    await click(home);
    await click("#lw-library-summary .lw-pick-row:first-child button:first-child");
    await click('button[aria-label="Remove inspiration website https://blocked.example/"]');
    await click(launch);
    assert.equal(await page.isChecked("#lw-library .feature:nth-child(2) input"), false);
    assert.doesNotMatch(await page.innerText("#lw-choices"), /blocked\.example/);
    // Removing from the summary only touches what is staged.
    await click(
      '#lw-choices button[aria-label="Remove Big photo at the top from Feature Library"]',
    );
    assert.equal(await page.isChecked("#lw-library .feature:first-child input"), false);
    assert.deepEqual(await state(), ids.slice(2, 6));
    await click(apply);
    assert.deepEqual(
      (await references()).map((r) => r.url),
      ["https://large.example/", "https://slow.example/"],
    );
    assert.match(await notes(), /Parked note/);
    assert.match(await stored(), /Parked note/);
    await addWebsite("blocked");
    await page.waitForFunction(
      () => !globalThis.document.querySelector(".lw-landing-inspire-chip[data-state=checking]"),
    );
    await click(apply);
    // One website action. While a check runs it only stages, and says so.
    await click('button[aria-label="Remove inspiration website https://blocked.example/"]');
    await click(launch);
    assert.equal(await page.getByRole("button", { name: "Add to brief" }).count(), 0);
    await click("#lw-library .feature:first-child input");
    await click("#lw-route-analyze");
    await click('button[aria-label="Remove inspiration website https://slow.example/"]');
    await page.evaluate(() => {
      globalThis.completeRead = null;
    });
    await addWebsite("slow-busy");
    await page.waitForFunction(() => !!globalThis.completeRead);
    const readsBefore = (await reads()).length;
    assert.equal(await page.innerText("#lw-landing-analyze"), "Add website");
    await addWebsite("blocked");
    assert.ok(await page.isVisible("#lw-inspiration"));
    assert.match(await page.innerText("#lw-inspiration-status"), /hasn't been analyzed yet/);
    assert.match(await page.innerText(third), /blocked\.example[^]*Will be checked before Create/);
    assert.ok(await page.isDisabled(apply));
    await page.evaluate(() => globalThis.completeRead());
    await page.waitForFunction(
      () => !globalThis.document.querySelector(".lw-landing-inspire-chip[data-state=checking]"),
    );
    assert.equal((await reads()).length, readsBefore);
    assert.equal(await page.innerText("#lw-landing-analyze"), "Analyze website");
    await click('button[aria-label="Remove inspiration website https://slow-busy.example/"]');
    // Nothing reaches the idea until Use inspiration, which adds links and features together.
    const urls = async () => (await references()).map((r) => r.url);
    assert.deepEqual(await urls(), ["https://large.example/", "https://slow.example/"]);
    assert.deepEqual(await state(), ids.slice(2, 6));
    assert.doesNotMatch(await stored(), /blocked\.example/);
    // A double click still applies the selection once.
    await page.locator(apply).evaluate((el) => {
      el.click();
      el.click();
    });
    assert.ok(await page.isHidden("#lw-inspiration"));
    assert.equal(await createStatus(), "Inspiration added to your idea.");
    assert.deepEqual(await urls(), ["https://large.example/", "https://blocked.example/"]);
    assert.deepEqual([...(await state())].sort(), [ids[0], ...ids.slice(2, 6)].sort());
    assert.match(await stored(), /blocked\.example/);
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await click(apply);
    // A real account change drops what is staged and makes every site pending again.
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await page.evaluate(() => {
      globalThis.completeRead = null;
    });
    await click("#lw-route-analyze");
    await addWebsite("slow-again");
    await page.waitForFunction(() => !!globalThis.completeRead);
    await page.evaluate(() => {
      const w = globalThis;
      w.who = { ...w.who, accountRef: "w1_" + "b".repeat(43), epoch: 2 };
      w.landing.setSignedIn(true);
      w.completeRead();
    });
    await page.waitForFunction(
      () => !globalThis.document.getElementById("lw-landing-create").hasAttribute("aria-busy"),
    );
    assert.equal(await page.locator(".lw-detected").count(), 0);
    assert.equal(await page.locator('.lw-landing-inspire-chip[data-state="pending"]').count(), 2);
    assert.ok(await page.isHidden("#lw-inspiration"));
    assert.doesNotMatch(await page.innerText("#lw-landing-inspire-summary"), /slow-again/);
    assert.equal(await page.evaluate(() => globalThis.sends.length), 0);
    assert.deepEqual(await state(), ids.slice(2, 6));
    await click(launch);
    assert.equal(await page.isChecked("#lw-library .feature:first-child input"), false);
    await click(home);
    const before = (await reads()).length;
    await click(first + " button:has-text('Analyze website')");
    await page
      .locator(first + " [aria-pressed]")
      .first()
      .waitFor();
    assert.deepEqual((await reads()).slice(before), ["https://large.example/"]);
    // A second tab clearing the idea must also discard the open staged selection.
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await page.evaluate(async () => {
      const w = globalThis;
      const key = Object.keys(w.localStorage).find((k) =>
        w.localStorage.getItem(k)?.includes("large.example"),
      );
      if (!key) throw Error("Expected a saved brief");
      w.localStorage.removeItem(key);
      w.dispatchEvent(
        new w.StorageEvent("storage", { key, storageArea: w.localStorage, newValue: null }),
      );
    });
    assert.ok(await page.isHidden("#lw-inspiration"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await page.locator(".lw-landing-inspire-chip").count(), 0);
    assert.equal(await state(), undefined);
    await click(launch);
    assert.equal(await page.innerText("#lw-library-count"), "0 / 6 selected");

    // Signed out: the action stages without promising a check, and survives signing in.
    const remount = async () => {
      await page.reload();
      await page.evaluate(async () => {
        await import("/app.js");
      });
      await mount();
    };
    await remount();
    await page.fill("#lw-landing-brief", "Café three");
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await click("#lw-route-analyze");
    assert.equal(await page.innerText("#lw-landing-analyze"), "Add website");
    assert.ok(await page.isVisible("#lw-landing-analyze-hint"));
    await page.fill("#lw-landing-ref", "https://later.example/");
    await click("#lw-landing-analyze");
    assert.match(await page.innerText("#lw-landing-inspire-error"), /Confirm permission/);
    await page.check("#lw-landing-rights");
    await click("#lw-landing-analyze");
    assert.ok(await page.isVisible("#lw-inspiration"));
    assert.match(await page.innerText("#lw-inspiration-status"), /Use inspiration to keep it/);
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      true,
    );
    if (process.env.LW_LIBRARY_SHOTS)
      await page.screenshot({
        path: process.env.LW_LIBRARY_SHOTS + "/signed-out-" + width + ".png",
        fullPage: true,
      });
    await page.press("#lw-landing-ref", "Escape");
    assert.deepEqual(await references(), []);
    await click("#lw-route-inspiration");
    assert.match(await page.innerText(first), /later\.example/);
    await click(apply);
    await remount();
    await page.evaluate(() => {
      globalThis.checks = 0;
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          resolveInspiration: async () => {
            globalThis.checks++;
            return { status: "resolved", detected: [["gallery-grid"]] };
          },
        },
      });
    });
    assert.ok(await page.isEnabled("#lw-foot-websites"));
    assert.deepEqual(await urls(), ["https://later.example/"]);
    assert.deepEqual(await state(), [ids[0]]);
    await click("#lw-route-inspiration");
    assert.ok(await page.isHidden("#lw-landing-analyze-hint"));
    assert.equal(await page.innerText("#lw-landing-analyze"), "Analyze website");
    assert.equal(await page.evaluate(() => globalThis.checks), 0);
    await click(first + " button:has-text('Analyze website')");
    await page.locator(first + " .lw-detected").waitFor();
    assert.equal(await page.evaluate(() => globalThis.checks), 1);
    await click(home);
    await page.evaluate(() => globalThis.localStorage.clear());

    // The account answer can arrive after a visitor starts choosing. Same visitor: nothing moves.
    await page.reload();
    await page.evaluate(async () => {
      await import("/app.js");
    });
    await mount();
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await page.evaluate(() => {
      const key = { key: "a" };
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          identityKey: () => key.key,
          resolveInspiration: async () => ({ status: "resolved" }),
        },
      });
      globalThis.switchAccount = (next) => {
        key.key = next;
        globalThis.landing.setSignedIn(!!next);
      };
    });
    assert.ok(await page.isVisible("#lw-library"));
    assert.ok(await page.isChecked("#lw-library .feature:first-child input"));
    await click("#lw-route-analyze");
    assert.ok(await page.isVisible("#lw-landing-analyze"));
    // Parked choices do not follow another account, or a sign-out.
    for (const next of ["b", null]) {
      await click(home);
      await page.evaluate((v) => globalThis.switchAccount(v), next);
      await click(launch);
      assert.equal(await page.innerText("#lw-library-count"), "0 / 6 selected");
      await click("#lw-library .feature:first-child input");
    }
    if (process.env.LW_TEST_DASHBOARD_RETURN === "1") {
      for (const choice of ["create", "inspiration", "complete", "failure"]) {
        await page.goto("https://studio.test/?scenario=" + choice + "#my-websites");
        await page.evaluate(async () => {
          const w = globalThis;
          await import("/app.js");
          const { composeLandingPiece } = await import("/lw-landing-entry.mjs");
          const title = w.document.createElement("h2");
          title.id = "workspaceMountTitle";
          title.tabIndex = -1;
          w.document.body.append(title);
          w.dashboardShows = 0;
          const mounted = composeLandingPiece({
            env: { R92_FE1_ENABLED: "true" },
            joined: {
              identityHolder: { get: () => ({ verified: true }) },
              mount: {
                refreshProjects: () =>
                  new Promise((resolve, reject) => {
                    w.finishDashboard = (ok) => (ok ? resolve() : reject(Error("test failure")));
                  }),
              },
            },
            seam: {
              showStage: (stage) => {
                if (stage === "projects") w.dashboardShows++;
                return true;
              },
            },
          });
          if (!mounted.mounted) throw Error("Could not mount landing");
        });
        await page.waitForFunction(() => !!globalThis.finishDashboard);
        if (choice === "create" || choice === "inspiration") await click("#lw-route-" + choice);
        const result = await page.evaluate(async (ok) => {
          globalThis.finishDashboard(ok);
          await new Promise((resolve) => globalThis.requestAnimationFrame(resolve));
          return [
            globalThis.location.hash,
            globalThis.dashboardShows,
            globalThis.document.activeElement.id,
          ];
        }, choice !== "failure");
        assert.deepEqual(
          result.slice(0, 2),
          [choice === "failure" ? "#my-websites" : "", choice === "complete" ? 1 : 0],
          choice,
        );
        if (choice === "complete") assert.equal(result[2], "workspaceMountTitle");
        if (choice === "inspiration") assert.ok(await page.isVisible("#lw-inspiration"));
      }
    }
    assert.deepEqual(errors, []);
    console.log(width, "passed");
    await page.close();
  }
} finally {
  await browser.close();
}
