// Photo as inspiration (#176) in a real browser, phone and desktop. Synthetic
// images and answers: every request outside this script is refused.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { historicalStudioMarkup } from "../tests/fixtures/historical-studio-source.mjs";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? process.env.CHROME_PATH ?? "google-chrome",
});
const shots = process.env.LW_PHOTO_SHOTS;
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      deviceScaleFactor: shots ? 2 : 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === "data:") return route.continue();
      if (u.origin !== "https://studio.test" || u.pathname.includes("..")) return route.abort();
      if (u.pathname.startsWith("/api/")) return route.fulfill({ status: 503, body: "{}" });
      if (u.pathname === "/")
        return route.fulfill({
          contentType: "text/html",
          body: historicalStudioMarkup(await readFile("public/index.html", "utf8")).replace(
            /<script[^>]*><\/script>/g,
            "",
          ),
        });
      try {
        await route.fulfill({
          body: await readFile("public" + u.pathname),
          contentType: u.pathname.endsWith(".css") ? "text/css" : "application/javascript",
        });
      } catch {
        errors.push(u.pathname);
        await route.abort();
      }
    });
    const mount = (photos = true) =>
      page.evaluate(async (photosOn) => {
        const w = globalThis;
        w.document.documentElement.dataset.workspaceMount = "on";
        await import("/app.js");
        const { mountLanding } = await import("/lw-landing.mjs");
        const { createCreationContract } = await import("/join/studio-join.mjs");
        const { createLandingCreateController } = await import("/lw-landing-create.mjs");
        const { createAccountReferenceClient } = await import("/account-reference-client.mjs");
        w.reads = [];
        w.fail = null;
        w.who = {
          status: "active",
          epoch: 1,
          accountRef: "w1_" + "a".repeat(43),
          expiresAt: Date.now() + 600_000,
        };
        const get = () => w.who;
        const contract = createCreationContract({
          doc: w.document,
          identityHolder: { get },
          quotaAdapter: {},
          submit: async () => {
            throw Error("Unexpected generation");
          },
        });
        contract.enableInspiration(
          createAccountReferenceClient({
            getIdentity: get,
            fetchFn: async (path, options) => {
              if (path !== "/api/references/photo") throw Error("Unexpected request");
              w.reads.push(JSON.parse(options.body).image);
              if (w.hold) await new Promise((resolve) => (w.answer = resolve));
              if (w.fail)
                return w.Response.json(
                  { status: w.fail === "photo_limit" ? w.fail : "reference_failed", code: w.fail },
                  { status: 429 },
                );
              return w.Response.json({
                status: "resolved",
                evidence: {
                  schemaVersion: 1,
                  kind: "photo",
                  source: "local:photo",
                  digest: "b".repeat(64),
                  observations: {
                    colors: ["#7a4b2a", "#f3e6d3", "#2f4a3a"],
                    mood: ["cozy", "rustic"],
                    features: [{ id: "gallery-grid" }, { id: "menu-cards" }],
                  },
                },
              });
            },
          }),
          { photos: photosOn },
        );
        const env = { R92_FE1_ENABLED: "true" };
        w.landing = mountLanding({ env });
        w.signIn = () =>
          w.landing.setComposition({
            auth: { signedIn: true },
            createController: createLandingCreateController({
              getIdentity: get,
              getLandingState: () => w.landing.getState(),
              creationContract: contract,
              onHandoff: () => true,
            }),
          });
        w.landing.setComposition({
          createController: createLandingCreateController({
            getIdentity: () => null,
            getLandingState: () => w.landing.getState(),
            creationContract: contract,
            onHandoff: () => true,
          }),
        });
      }, photos);
    // A real camera-style photo, drawn here, larger than the page ever sends.
    const makeImage = (type, w = 2400, h = 1800) =>
      page.evaluate(
        async ([mime, cw, ch]) => {
          const canvas = new globalThis.OffscreenCanvas(cw, ch);
          const ctx = canvas.getContext("2d");
          for (let i = 0; i < 60; i++) {
            ctx.fillStyle = ["#7a4b2a", "#f3e6d3", "#2f4a3a"][i % 3];
            ctx.fillRect((i * 397) % cw, (i * 211) % ch, 500, 400);
          }
          const bytes = new Uint8Array(
            await (await canvas.convertToBlob({ type: mime })).arrayBuffer(),
          );
          let text = "";
          for (let i = 0; i < bytes.length; i += 8192)
            text += String.fromCharCode(...bytes.subarray(i, i + 8192));
          return globalThis.btoa(text);
        },
        [type, w, h],
      );
    const choose = (name, mimeType, buffer) =>
      page.setInputFiles("#lw-photo-file", { name, mimeType, buffer });
    const refs = () => page.evaluate(() => globalThis.landing.getState().references);
    const stored = () => page.evaluate(() => JSON.stringify({ ...globalThis.localStorage }));
    const reads = () => page.evaluate(() => globalThis.reads.length);
    const error = () => page.innerText("#lw-photo-error");
    const shot = async (name) => {
      if (shots)
        await page.screenshot({ path: join(shots, name + "-" + width + ".png"), fullPage: true });
    };
    const open = async () => {
      await page.goto("https://studio.test/");
      await page.evaluate(() => globalThis.localStorage.clear());
    };
    const apply = (width < 700 ? "#lw-inspiration-bar" : "#lw-inspiration") + " [data-apply]";
    const chip = ".lw-landing-inspire-chip";

    // Switch off: nothing about photos is on the page.
    await open();
    await mount(false);
    await page.evaluate(() => globalThis.signIn());
    await page.click("#lw-route-inspiration");
    assert.ok(await page.isHidden("#lw-photo"));
    assert.equal(await page.innerText("#lw-route-analyze"), "Analyze a website");

    // Signed out: asked to sign in before a file can be chosen.
    await open();
    await mount();
    await page.fill("#lw-landing-brief", "Café");
    await page.click("#lw-route-inspiration");
    assert.ok(await page.isHidden("#lw-photo-file"));
    assert.equal(await page.innerText("#lw-route-analyze"), "Website or photo");
    assert.match(await page.innerText("#lw-inspiration-intro"), /a photo/);
    await page.click("#lw-photo-sign-in");
    await page.locator("#lw-landing-auth-dialog[open]").waitFor();
    await page.evaluate(() => globalThis.document.getElementById("lw-landing-auth-dialog").close());
    await page.evaluate(() => globalThis.signIn());
    // The anonymous brief survives signing in as its owner.
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café");
    assert.ok(await page.isVisible("#lw-photo-file"));
    assert.ok(await page.isHidden("#lw-photo-preview"));

    // Files that can't be used say why, and nothing is sent.
    for (const [name, type, buffer, reason] of [
      ["notes.pdf", "application/pdf", Buffer.from("x"), /JPG, PNG, WebP or iPhone/],
      ["big.jpg", "image/jpeg", Buffer.alloc(26 * 1024 * 1024), /over 25 MB/],
      ["IMG_1.HEIC", "", Buffer.from("not decodable here"), /HEIC/],
      ["broken.png", "image/png", Buffer.from("broken"), /couldn't open/],
    ]) {
      await choose(name, type, buffer);
      await page.waitForFunction(
        () => globalThis.document.getElementById("lw-photo-error").textContent,
      );
      assert.match(await error(), reason);
      assert.ok(await page.isHidden("#lw-photo-preview"));
    }
    await page.click("#lw-photo-analyze");
    assert.match(await error(), /Choose a photo/);

    const jpeg = Buffer.from(await makeImage("image/jpeg"), "base64");
    await choose("shop.jpg", "image/jpeg", jpeg);
    await page.locator("#lw-photo-preview").waitFor();
    await page.click("#lw-photo-analyze");
    assert.match(await error(), /permission/);
    await page.click("#lw-photo-preview button");
    assert.ok(await page.isHidden("#lw-photo-preview"));
    assert.equal(await reads(), 0);

    const add = async (trait = "") => {
      await choose("shop.jpg", "image/jpeg", jpeg);
      await page.locator("#lw-photo-preview").waitFor();
      await page.fill("#lw-photo-trait", trait);
      await page.check("#lw-photo-rights");
      await shot("chosen");
      await page.click("#lw-photo-analyze");
    };
    const settled = () =>
      page.waitForFunction(
        () =>
          !globalThis.document.querySelector(".lw-landing-inspire-chip[data-state=checking]") &&
          !globalThis.document.getElementById("lw-landing-create").hasAttribute("aria-busy"),
      );
    // A failed check says why; Retry sends it again and keeps the note.
    await page.evaluate(() => (globalThis.fail = "photo_unclear"));
    await add("the cozy feel");
    await settled();
    assert.match(await page.innerText(chip), /couldn't find a clear style/);
    await page.evaluate(() => (globalThis.fail = null));
    await page.click(chip + ' button[aria-label^="Retry"]');
    await settled();
    assert.match(await page.innerText(chip), /Photo 1 — the cozy feel[^]*Mood: cozy, rustic/);
    assert.equal(await page.locator(chip + " .lw-photo-colors i").count(), 3);
    const sent = await page.evaluate(() => globalThis.reads);
    assert.equal(sent.length, 2);
    assert.ok(sent[0].length <= 120000 && /^data:image\/(webp|jpeg);base64,/.test(sent[0]));
    await page
      .locator(chip + " .lw-detected button")
      .first()
      .click();
    await page.click("#lw-sample [data-pick]");
    assert.match(await page.innerText("#lw-choices"), /Photo 1[^]*Menu as photo cards/);
    await shot("ready");
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
      ),
      false,
    );

    // Staged until Use inspiration. Neither the photo nor its key is ever saved.
    assert.equal((await refs()).length, 0);
    await page.click("#lw-route-create");
    assert.equal((await refs()).length, 0);
    await page.click("#lw-route-inspiration");
    await page.click(apply);
    assert.deepEqual(
      (await refs()).map((r) => [r.kind, r.borrow]),
      [["photo", ["menu-cards"]]],
    );
    assert.doesNotMatch(await stored(), /photo:|base64|Photo 1/);
    assert.doesNotMatch(
      JSON.stringify(await page.evaluate(() => globalThis.landing.getState())),
      /base64/,
    );
    // Browser back and forward keeps it in this page; the check is not repeated.
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("popstate")));
    assert.equal((await refs()).length, 1);
    assert.equal(await reads(), 2);

    // The daily limit is explained, and a photo counts as one of three sources.
    await page.click("#lw-route-inspiration");
    await page.evaluate(() => (globalThis.fail = "photo_limit"));
    await add();
    await settled();
    assert.match(await page.innerText(chip + ":nth-child(2)"), /Today's limit/);
    await add();
    await settled();
    await add();
    assert.match(await error(), /up to three/);
    await page.click(chip + ':nth-child(3) button[aria-label^="Remove"]');
    await page.click(chip + ':nth-child(2) button[aria-label^="Remove"]');
    assert.equal(await page.locator(chip).count(), 1);
    await page.evaluate(() => (globalThis.fail = null));

    // A same-owner recheck keeps the brief and the applied photo.
    await page.evaluate(() => globalThis.landing.setSignedIn(true));
    assert.equal(await page.inputValue("#lw-landing-brief"), "Café");
    assert.equal((await refs()).length, 1);

    // Another account signs in while a check runs: every photo is gone, and
    // the first account's unassociated brief is never shown to the second.
    await page.evaluate(() => (globalThis.hold = true));
    await add();
    await page.waitForFunction(() => !!globalThis.answer);
    const readsBeforeSwitch = await reads();
    await page.evaluate(() => {
      const w = globalThis;
      w.who = { ...w.who, accountRef: "w1_" + "b".repeat(43), epoch: 2 };
      w.landing.setSignedIn(true);
      w.answer();
    });
    await settled();
    assert.equal(await page.locator(chip).count(), 0);
    assert.equal((await refs()).length, 0);
    assert.ok(await page.isHidden("#lw-inspiration"));
    await page.click("#lw-route-inspiration");
    assert.ok(await page.isHidden("#lw-photo-preview"));
    assert.equal(await page.inputValue("#lw-landing-brief"), "");
    assert.doesNotMatch(await stored(), /Café|photo:/);
    assert.equal(await reads(), readsBeforeSwitch);
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS photo inspiration at " + width + "px");
  }
} finally {
  await browser.close();
}
