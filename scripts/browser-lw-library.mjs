import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LIBRARY_FEATURES as ids } from "../public/feature-labels.js";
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
          body: (await readFile("public/index.html", "utf8")).replace(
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
      apply = "#lw-inspiration [data-apply]";
    await page.fill("#lw-landing-brief", "Café");
    assert.ok(await page.isDisabled("#lw-route-editor"));
    assert.ok(await page.isDisabled("#lw-route-publish"));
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
    const hits = await page.evaluate(() => {
      const d = globalThis.document;
      const footer = d.querySelector("#lw-library .samplefoot");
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
    assert.ok(hits.tested > 0);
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
    await click("#lw-library [data-cancel]");
    assert.deepEqual(await state(), ids.slice(0, 6));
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
    assert.deepEqual(
      await page.evaluate(() => globalThis.landing.getState().references[0].borrow),
      ["gallery-carousel"],
    );
    assert.deepEqual(await state(), ids.slice(1, 6));
    await editNote(".lw-detected .card-note", "Keep the gallery simple");
    assert.match(await notes(), /Website 1 .*Keep the gallery simple/);
    await click('button[aria-label^="Remove inspiration website"]');
    assert.equal(await notes(), "");
    assert.deepEqual(await state(), ids.slice(1, 6));
    await click(apply);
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
      w.landing.setComposition({ auth: { signedIn: true }, createController: controller });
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
        assert.match(await notes(), /Retain this note/);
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
    await click(apply);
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
    assert.equal(await page.locator('.lw-landing-inspire-chip[data-state="pending"]').count(), 3);
    assert.equal(await page.evaluate(() => globalThis.sends.length), 0);
    assert.deepEqual(await state(), ids.slice(1, 6));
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
