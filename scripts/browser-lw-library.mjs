import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LIBRARY_FEATURES as ids } from "../public/feature-labels.js";
import { historicalStudioMarkup } from "../tests/fixtures/historical-studio-source.mjs";
import {
  CONTINUATION_KEY,
  CONTINUATION_PROOF_KEY,
  LANDING_STATE_KEY,
  SESSION_DRAFT_KEY,
} from "../public/lw-landing-state.mjs";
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
        Object.values(globalThis.sessionStorage).some((v) => v.includes('"model":"gpt"')),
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
    assert.match(
      await page.innerText("#lw-landing-model-hint"),
      /may use your idea, notes and inspiration details/,
    );
    if (process.env.LW_LIBRARY_SHOTS)
      await page.screenshot({ path: process.env.LW_LIBRARY_SHOTS + "/model-" + width + ".png" });
    await page.evaluate(() => globalThis.landing.setSignedIn(false));
    assert.equal(await page.inputValue("#lw-landing-model"), "auto");
    await page.evaluate(() => {
      globalThis.localStorage.clear();
      globalThis.sessionStorage.clear();
    });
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
    // Founder rule 2026-12-31: a genuine new unassociated idea lives in
    // the browser session (sessionStorage, survives refresh), never in
    // durable localStorage (a fresh session starts empty).
    const stored = () => page.evaluate(() => JSON.stringify({ ...globalThis.localStorage }));
    const sessionStored = () =>
      page.evaluate(() => JSON.stringify({ ...globalThis.sessionStorage }));
    const sessionKey = (key) => page.evaluate((k) => globalThis.sessionStorage.getItem(k), key);
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.match(await notes(), /Use warm light/);
    await page.fill("#lw-landing-brief", "x".repeat(4000));
    assert.ok(await page.isDisabled("#lw-landing-create"));
    await page.fill("#lw-landing-brief", "Café");
    assert.ok(await page.isEnabled("#lw-landing-create"));
    // Moving Create <-> Inspiration inside this document keeps the idea:
    // all six picks and the brief survive the round trip, and the idea
    // is written to the session draft (never durable storage).
    await click(launch);
    assert.equal(
      await page.innerText("#lw-library-count"),
      "6 / 6 selected. Remove one to add another.",
    );
    await click(home);
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café");
    assert.match(await sessionStored(), /Café/);
    assert.match(await sessionStored(), /Use warm light/);
    assert.doesNotMatch(await stored(), /Café|Use warm light/);
    // An ordinary reload restores the genuine new unassociated idea
    // for this browser session (founder rule 2026-12-31): brief, all
    // six picks and the note come back exactly, with no reselecting.
    // The flows below run on the restored idea.
    await page.reload();
    await page.evaluate(async () => {
      await import("/app.js");
    });
    await mount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café");
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.match(await notes(), /Use warm light/);
    assert.equal(await page.locator("#lw-library-summary .lw-pick-row").count(), 6);
    assert.match(await sessionStored(), /Café/);
    assert.match(await sessionStored(), /Use warm light/);
    assert.doesNotMatch(await stored(), /Café|Use warm light/);
    await click(launch);
    assert.equal(
      await page.innerText("#lw-library-count"),
      "6 / 6 selected. Remove one to add another.",
    );
    await click(home);
    assert.deepEqual(await state(), ids.slice(0, 6));
    assert.match(await notes(), /Use warm light/);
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
    assert.doesNotMatch(await stored(), /slow\.example/);
    // The committed idea is in the session draft, not durable storage.
    assert.match(await sessionStored(), /Café two/);
    assert.match(await sessionStored(), /large\.example/);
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
      // Leaving never drops the session draft of the committed idea.
      assert.match(await sessionStored(), /Café two/, name);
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
    // Applied choices persist in the browser session (refresh keeps
    // them) with no durable copy: present in sessionStorage, absent
    // from localStorage.
    assert.doesNotMatch(await stored(), /Parked note|slow\.example/);
    assert.match(await sessionStored(), /Parked note/);
    assert.match(await sessionStored(), /slow\.example/);
    assert.match(await sessionStored(), /Café two/);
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
    assert.doesNotMatch(await stored(), /blocked\.example/);
    assert.match(await sessionStored(), /blocked\.example/);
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
    // A real account change clears the previous account's whole
    // idea: brief, picks and websites never carry over to the next
    // account, staged or applied, and the session draft is purged
    // so a refresh cannot expose it either.
    assert.equal(await page.locator(".lw-landing-inspire-chip").count(), 0);
    assert.ok(await page.isHidden("#lw-inspiration"));
    assert.doesNotMatch(await page.innerText("#lw-landing-inspire-summary"), /slow-again/);
    assert.equal(await page.evaluate(() => globalThis.sends.length), 0);
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.equal(await sessionKey(SESSION_DRAFT_KEY), null);
    assert.doesNotMatch(await sessionStored(), /Café two|large\.example|blocked\.example/);
    assert.doesNotMatch(await stored(), /Café two|large\.example|blocked\.example/);
    await click(launch);
    assert.equal(await page.innerText("#lw-library-count"), "0 / 6 selected");
    assert.equal(await page.isChecked("#lw-library .feature:first-child input"), false);
    // Rebuild the same idea under the new account for the flows
    // below: brief, the same four picks, and the large website
    // analyzed fresh (nothing was inherited to re-check).
    await click(home);
    await page.fill("#lw-landing-brief", "Café two");
    await click(launch);
    for (let i = 3; i <= 6; i++) await click("#lw-library .feature:nth-child(" + i + ") input");
    await click(apply);
    assert.deepEqual(await state(), ids.slice(2, 6));
    const before = (await reads()).length;
    await addWebsite("large");
    await page
      .locator(first + " [aria-pressed]")
      .first()
      .waitFor();
    assert.deepEqual((await reads()).slice(before), ["https://large.example/"]);
    await click(apply);
    assert.deepEqual(await urls(), ["https://large.example/"]);
    assert.deepEqual(await state(), ids.slice(2, 6));
    // Another tab (or an older build) writing the retired durable
    // draft must not populate or clear this tab: the legacy key is
    // removed on sight, nothing is adopted, and this tab's live
    // idea, staged selection and genuine session draft are
    // untouched.
    await click(launch);
    await click("#lw-library .feature:first-child input");
    assert.doesNotMatch(await stored(), /large\.example/);
    assert.match(await sessionStored(), /Café two/);
    assert.match(await sessionStored(), /large\.example/);
    await page.evaluate((key) => {
      const w = globalThis;
      const foreign = JSON.stringify({ brief: "Foreign idea", savedAt: Date.now() });
      w.localStorage.setItem(key, foreign);
      w.dispatchEvent(
        new w.StorageEvent("storage", { key, storageArea: w.localStorage, newValue: foreign }),
      );
    }, LANDING_STATE_KEY);
    assert.equal(
      await page.evaluate((key) => globalThis.localStorage.getItem(key), LANDING_STATE_KEY),
      null,
    );
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café two");
    assert.deepEqual(await state(), ids.slice(2, 6));
    assert.ok(await page.isVisible("#lw-library"));
    assert.ok(await page.isChecked("#lw-library .feature:first-child input"));
    assert.doesNotMatch(await stored(), /Foreign idea|large\.example/);
    assert.match(await sessionStored(), /Café two/);
    assert.match(await sessionStored(), /large\.example/);

    // Account-changed recheck (Dot 8262324810): the idea is held
    // owner-fenced and unshown, not tombstoned; the same account
    // returning restores brief + picks and re-enables Create, a
    // confirmed different account discards it never shown.
    await click(home);
    await page.evaluate(() => globalThis.landing.setSignedIn(false, "account_changed"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.ok(await page.isDisabled("#lw-landing-create"));
    assert.match(await sessionStored(), /Café two/);
    // A repeat account-changed answer while held is not a
    // sign-out: the draft stays held, still unshown.
    await page.evaluate(() => globalThis.landing.setSignedIn(false, "account_changed"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.match(await sessionStored(), /Café two/);
    // Actual-entry restore (Dot 8263566300): nobody calls
    // setSignedIn by hand in the joined app, and the cleared
    // composer disables Create, so returning to the page must
    // settle the account check itself and restore the owner's
    // idea (re-enabling Create) on the ready answer.
    await page.evaluate(() => {
      globalThis.dispatchEvent(new globalThis.Event("pagehide"));
      globalThis.dispatchEvent(new globalThis.Event("pageshow"));
    });
    await page.waitForFunction(
      () => globalThis.document.getElementById("lw-landing-brief").value === "Café two",
    );
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café two");
    assert.deepEqual(await state(), ids.slice(2, 6));
    assert.deepEqual(await urls(), ["https://large.example/"]);
    assert.equal(await page.isDisabled("#lw-landing-create"), false);
    // Joined bridge regression (Dot 8264178717): an ordinary
    // focus recheck settling under the other account must not
    // discard the held idea — that transient answer is what the
    // hold exists for. It stays unshown, then the owner's
    // return restores it and re-enables Create.
    await page.evaluate(() => globalThis.landing.setSignedIn(false, "account_changed"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    await page.evaluate(() => {
      const w = globalThis;
      w.who = { ...w.who, accountRef: "w1_" + "c".repeat(43), epoch: 3 };
      w.dispatchEvent(new w.Event("focus"));
    });
    await page.waitForTimeout(300);
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.match(await sessionStored(), /Café two/);
    await page.evaluate(() => {
      const w = globalThis;
      w.who = { ...w.who, accountRef: "w1_" + "b".repeat(43), epoch: 4 };
      w.dispatchEvent(new w.Event("pagehide"));
      w.dispatchEvent(new w.Event("pageshow"));
    });
    await page.waitForFunction(
      () => globalThis.document.getElementById("lw-landing-brief").value === "Café two",
    );
    assert.equal(await page.isDisabled("#lw-landing-create"), false);
    await page.evaluate(() => globalThis.landing.setSignedIn(false, "account_changed"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    await page.evaluate(() => {
      const w = globalThis;
      w.who = { ...w.who, accountRef: "w1_" + "c".repeat(43), epoch: 5 };
      w.landing.setSignedIn(true);
    });
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await sessionKey(SESSION_DRAFT_KEY), null);
    assert.doesNotMatch(await sessionStored(), /Café two|large\.example/);

    // Signed out: the action stages without promising a check, and
    // survives signing in. A reload now restores the previous
    // account's idea, so end it explicitly first: sign out, assert
    // the whole draft (DOM, state, session store) is purged, then
    // remount and assert the signed-out flow starts empty.
    const remount = async () => {
      await page.reload();
      await page.evaluate(async () => {
        await import("/app.js");
      });
      await mount();
    };
    await page.evaluate(() => globalThis.landing.setSignedIn(false));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.equal(await sessionKey(SESSION_DRAFT_KEY), null);
    assert.doesNotMatch(await sessionStored(), /Café two|large\.example/);
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.doesNotMatch(await sessionStored(), /Café two|large\.example/);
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
    assert.deepEqual(await urls(), ["https://later.example/"]);
    assert.deepEqual(await state(), [ids[0]]);
    // The signed-out idea already persists in the session draft.
    assert.match(await sessionStored(), /Café three/);
    assert.match(await sessionStored(), /later\.example/);
    assert.doesNotMatch(await stored(), /Café three|later\.example/);
    // Signing in is one entry path into the session draft, not the
    // only keeper: the explicit continuation record plus the proof
    // sign-in.html mints on its verified Continue CTA. Seed exactly
    // that transaction (the real sign-in page is covered by its own
    // mounted tests), then reload: the idea is held, not shown,
    // until the signed-in answer below confirms the return.
    await page.evaluate(
      async (nonce) => {
        const s = await import("/lw-landing-state.mjs");
        globalThis.sessionStorage.setItem(
          s.CONTINUATION_KEY,
          s.makeContinuation(
            {
              brief: "Café three",
              siteName: "",
              selectedTemplate: -1,
              libraryFeatures: ["hero-media"],
              libraryNotes: {},
              inspireRefs: [{ url: "https://later.example/", trait: "", authorized: true }],
            },
            Date.now(),
            nonce,
          ),
        );
        globalThis.sessionStorage.setItem(
          s.CONTINUATION_PROOF_KEY,
          s.makeReturnProof(nonce, Date.now()),
        );
      },
      "a".repeat(31) + (width === 390 ? "1" : "2"),
    );
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    // Held, not lost: the draft is still in the session store, and
    // the return transaction (record + proof) is already consumed.
    assert.match(await sessionStored(), /Café three/);
    assert.match(await sessionStored(), /later\.example/);
    assert.equal(await sessionKey(CONTINUATION_KEY), null);
    assert.equal(await sessionKey(CONTINUATION_PROOF_KEY), null);
    await page.evaluate(() => {
      globalThis.checks = 0;
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          // A verifiable identity, so the restored idea rebinds to
          // this account in the session draft instead of failing
          // closed and being deleted.
          identityKey: () => JSON.stringify({ ref: "return-account", epoch: 1 }),
          resolveInspiration: async () => {
            globalThis.checks++;
            return { status: "resolved", detected: [["gallery-grid"]] };
          },
        },
      });
    });
    assert.ok(await page.isEnabled("#lw-foot-websites"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café three");
    assert.deepEqual(await urls(), ["https://later.example/"]);
    assert.deepEqual(await state(), [ids[0]]);
    assert.match(await sessionStored(), /Café three/);
    assert.match(await sessionStored(), /later\.example/);
    assert.doesNotMatch(await stored(), /Café three|later\.example/);
    await click("#lw-route-inspiration");
    assert.ok(await page.isHidden("#lw-landing-analyze-hint"));
    assert.equal(await page.innerText("#lw-landing-analyze"), "Analyze website");
    assert.equal(await page.evaluate(() => globalThis.checks), 0);
    await click(first + " button:has-text('Analyze website')");
    await page.locator(first + " .lw-detected").waitFor();
    assert.equal(await page.evaluate(() => globalThis.checks), 1);
    await click(home);
    // Only the return proof is consumed once. After a verified
    // return the idea is a genuine unassociated session draft, so
    // an ordinary reload restores it again: held unshown until the
    // same account's identity answer, then brief, pick and website
    // are back, with the proof keys still gone.
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.match(await sessionStored(), /Café three/);
    assert.match(await sessionStored(), /later\.example/);
    assert.equal(await sessionKey(CONTINUATION_KEY), null);
    assert.equal(await sessionKey(CONTINUATION_PROOF_KEY), null);
    await page.evaluate(() => {
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          identityKey: () => JSON.stringify({ ref: "return-account", epoch: 1 }),
          resolveInspiration: async () => ({ status: "resolved", detected: [["gallery-grid"]] }),
        },
      });
    });
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café three");
    assert.deepEqual(await state(), [ids[0]]);
    assert.deepEqual(await urls(), ["https://later.example/"]);
    assert.equal(await page.locator(".lw-landing-inspire-chip").count(), 1);
    assert.match(await sessionStored(), /Café three/);
    assert.doesNotMatch(await stored(), /Café three|later\.example/);
    // Reload during a dispatched Create (#307): the workspace
    // lifecycle fences identity on pagehide before the landing
    // persist runs, so the live identity key is already gone.
    // That fence is not a sign-out/switch and must not delete
    // the same owner's unassociated brief while recovery is
    // unresolved; it stays owner-bound in the session draft.
    await page.evaluate(() => {
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          identityKey: () => null,
          resolveInspiration: async () => ({ status: "resolved", detected: [["gallery-grid"]] }),
        },
      });
      globalThis.dispatchEvent(new globalThis.Event("pagehide"));
    });
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café three");
    assert.match(await sessionStored(), /Café three/);
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.match(await sessionStored(), /Café three/);
    await page.evaluate(() => {
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          inspirationSupported: true,
          identityKey: () => JSON.stringify({ ref: "return-account", epoch: 2 }),
          resolveInspiration: async () => ({ status: "resolved", detected: [["gallery-grid"]] }),
        },
      });
    });
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café three");
    // Cleanup must end the session draft too, not just durable
    // storage, or the next block would start with this idea
    // restored. Sign out (purges the draft), assert it, then clear
    // both stores for a clean precondition.
    await page.evaluate(() => globalThis.landing.setSignedIn(false));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.deepEqual(await urls(), []);
    assert.equal(await sessionKey(SESSION_DRAFT_KEY), null);
    assert.doesNotMatch(await sessionStored(), /Café three|later\.example/);
    await page.evaluate(() => {
      globalThis.localStorage.clear();
      globalThis.sessionStorage.clear();
    });
    assert.equal(await sessionKey(SESSION_DRAFT_KEY), null);

    // The account answer can arrive after a visitor starts choosing.
    // Start from a restored applied draft (brief + pick), stage one
    // more pick, then the answer arrives. Same visitor: nothing
    // moves, and the draft rebinds to that account.
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.equal(await state(), undefined);
    assert.doesNotMatch(await sessionStored(), /Café three|later\.example/);
    await page.fill("#lw-landing-brief", "Café four");
    await click(launch);
    await click("#lw-library .feature:first-child input");
    await click(apply);
    assert.deepEqual(await state(), [ids[0]]);
    assert.match(await sessionStored(), /Café four/);
    assert.doesNotMatch(await stored(), /Café four/);
    await remount();
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café four");
    assert.deepEqual(await state(), [ids[0]]);
    assert.match(await sessionStored(), /Café four/);
    await click(launch);
    await click("#lw-library .feature:nth-child(2) input");
    assert.ok(await page.isChecked("#lw-library .feature:nth-child(2) input"));
    assert.deepEqual(await state(), [ids[0]]);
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
    assert.ok(await page.isChecked("#lw-library .feature:nth-child(2) input"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café four");
    assert.deepEqual(await state(), [ids[0]]);
    assert.match(await sessionStored(), /Café four/);
    await click("#lw-route-analyze");
    assert.ok(await page.isVisible("#lw-landing-analyze"));
    // Neither the applied draft nor parked choices follow another
    // account, or a sign-out: DOM, state and session store purge.
    for (const next of ["b", null]) {
      await click(home);
      await page.evaluate((v) => globalThis.switchAccount(v), next);
      assert.equal(await page.inputValue("#lw-landing-brief"), "", String(next));
      assert.equal(await state(), undefined, String(next));
      assert.deepEqual(await urls(), [], String(next));
      assert.equal(await sessionKey(SESSION_DRAFT_KEY), null, String(next));
      assert.doesNotMatch(await sessionStored(), /Café four/, String(next));
      assert.doesNotMatch(await stored(), /Café four/, String(next));
      await click(launch);
      assert.equal(await page.innerText("#lw-library-count"), "0 / 6 selected", String(next));
      assert.equal(
        await page.isChecked("#lw-library .feature:first-child input"),
        false,
        String(next),
      );
      assert.equal(
        await page.isChecked("#lw-library .feature:nth-child(2) input"),
        false,
        String(next),
      );
      if (next) {
        // Rebuild an applied draft plus a staged pick under the new
        // account, so the sign-out purge below also starts from a
        // restored-style applied draft, not staged choices alone.
        await click(home);
        await page.fill("#lw-landing-brief", "Café four");
        await click(launch);
        await click("#lw-library .feature:first-child input");
        await click(apply);
        assert.deepEqual(await state(), [ids[0]]);
        assert.match(await sessionStored(), /Café four/);
        await click(launch);
        await click("#lw-library .feature:nth-child(2) input");
        assert.ok(await page.isChecked("#lw-library .feature:nth-child(2) input"));
      }
    }
    // Late result fence (Dot 8260472171): a Create result landing
    // after an account switch must not show progress, clear a newer
    // pending continuation, or open the editor for the new account.
    await page.evaluate(() => {
      globalThis.localStorage.clear();
      globalThis.sessionStorage.clear();
      const key = { key: "late-a" };
      globalThis.lateKey = key;
      globalThis.editorOpens = 0;
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        onEditorFocus: async () => {
          globalThis.editorOpens++;
        },
        createController: {
          identityKey: () => key.key,
          create: () =>
            new Promise((resolve) => {
              globalThis.finishLateCreate = resolve;
            }),
        },
      });
    });
    await click(home);
    await page.fill("#lw-landing-brief", "Late café");
    await click("#lw-landing-create");
    await page.locator("#lw-landing-consent-dialog[open]").waitFor();
    await page.check("#lw-landing-consent-check");
    await click("#lw-landing-consent-continue");
    await page.waitForFunction(() => !!globalThis.finishLateCreate);
    const progressBefore = await page.innerText("#lw-landing-progress");
    await page.evaluate(async () => {
      globalThis.lateKey.key = "late-b";
      globalThis.landing.setSignedIn(true);
      const s = await import("/lw-landing-state.mjs");
      globalThis.sessionStorage.setItem(
        s.CONTINUATION_KEY,
        s.makeContinuation(
          {
            brief: "Newer idea",
            siteName: "",
            selectedTemplate: -1,
            libraryFeatures: [],
            libraryNotes: {},
            inspireRefs: [],
          },
          Date.now(),
          "b".repeat(31) + "3",
        ),
      );
      globalThis.finishLateCreate({
        status: "completed",
        handedOff: true,
        projectId: "late-project",
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.equal(await page.evaluate(() => globalThis.editorOpens), 0);
    assert.match(await sessionKey(CONTINUATION_KEY), /Newer idea/);
    // Progress screen from dispatch is not replaced by the late
    // completed result (no completed/editor handoff state).
    assert.equal(await page.innerText("#lw-landing-progress"), progressBefore);
    assert.doesNotMatch(await sessionStored(), /Late café/);
    // Consent retry (Dot 8261012201): a recoverable account-check
    // failure keeps the retained NEW brief, and the same account
    // rechecking under a new identity epoch (pageshow recheck) is
    // not an account switch — retry shows consent again, with no
    // generation sent on the failure. Same-session reload then
    // restores the brief once the same account answers.
    await page.evaluate(() => {
      globalThis.localStorage.clear();
      globalThis.sessionStorage.clear();
    });
    await remount();
    await page.evaluate(() => {
      const state = { epoch: 1, settle: "ready", creates: 0 };
      globalThis.retryState = state;
      const key = () => JSON.stringify({ ref: "retry-account", epoch: state.epoch });
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: {
          identityKey: key,
          settleAccount: async () =>
            state.settle === "ready"
              ? { status: "ready", key: key() }
              : { status: "account_check_pending", key: null },
          create: async () => {
            state.creates++;
            return { status: "blocked" };
          },
        },
      });
    });
    await click(home);
    await page.fill("#lw-landing-brief", "Retry café");
    await click("#lw-landing-create");
    await page.locator("#lw-landing-consent-dialog[open]").waitFor();
    await click("#lw-landing-consent-cancel");
    await page.evaluate(() => {
      globalThis.retryState.epoch = 2;
      globalThis.retryState.settle = "pending";
    });
    await click("#lw-landing-create");
    await page.waitForFunction(() =>
      /couldn't check your account yet/.test(
        globalThis.document.getElementById("lw-landing-create-status").textContent,
      ),
    );
    assert.equal(
      await page.evaluate(
        () => globalThis.document.getElementById("lw-landing-consent-dialog").open,
      ),
      false,
    );
    assert.equal(await page.inputValue("#lw-landing-brief"), "Retry café");
    assert.equal(await page.evaluate(() => globalThis.retryState.creates), 0);
    await page.evaluate(() => {
      globalThis.retryState.settle = "ready";
    });
    await click("#lw-landing-create");
    await page.locator("#lw-landing-consent-check").waitFor({ state: "visible" });
    assert.equal(await page.inputValue("#lw-landing-brief"), "Retry café");
    assert.equal(await page.evaluate(() => globalThis.retryState.creates), 0);
    await click("#lw-landing-consent-cancel");
    await remount();
    await page.evaluate(() => {
      const key = () => JSON.stringify({ ref: "retry-account", epoch: 3 });
      globalThis.landing.setComposition({
        auth: { signedIn: true },
        createController: { identityKey: key },
      });
    });
    assert.equal(await page.inputValue("#lw-landing-brief"), "Retry café");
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
