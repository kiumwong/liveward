/* global document, innerWidth */
// Isolated native rendering of the existing quota presenter, no production requests.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("https://fixture.invalid/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<html><body><div id="quota" style="width:100%;max-width:600px"></div><p id="landing"></p></body></html>',
        });
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(new URL("../public" + p, import.meta.url), "utf8"),
      });
    });
    await page.goto("https://fixture.invalid/");
    const out = await page.evaluate(async () => {
      const { createAccountQuotaPresentation } = await import(
        "/join/kevin-account-quota-presentation.mjs"
      );
      const { quotaViewModel } = await import("/lw-landing-create.mjs");
      const v = {
        status: "known",
        known: true,
        generateCap: null,
        refineCap: null,
        generateRemaining: 19,
        refineRemaining: 19,
        sharedAttemptCap: 25,
        sharedAttemptsRemaining: 19,
        sharedComputeExhausted: false,
        inFlight: false,
        guestGenerationEnabled: false,
        resetAtUtc: new Date((Math.floor(Date.now() / 86400000) + 1) * 86400000).toISOString(),
        observedAtMs: Date.now(),
      };
      const root = document.querySelector("#quota");
      const p = createAccountQuotaPresentation({
        root,
        onCheckAgain: async () => {},
        onStopWaiting: async () => true,
      });
      p.render(v);
      document.querySelector("#landing").textContent = quotaViewModel(v).copy;
      const active = root.innerText,
        landing = document.querySelector("#landing").innerText;
      const overflow = document.documentElement.scrollWidth > innerWidth;
      const normal = {
        ...v,
        generateCap: 2,
        refineCap: 3,
        generateRemaining: 1,
        refineRemaining: 3,
      };
      p.render(normal);
      const ordinary = root.innerText;
      const ordinaryLanding = quotaViewModel(normal).copy;
      const ordinaryOverflow = document.documentElement.scrollWidth > innerWidth;
      p.render(normal, null, { checking: true });
      const checking = root.innerText;
      p.render(null);
      const unknown = root.innerText;
      p.render({ ...v, sharedAttemptsRemaining: 0, generateRemaining: 0, refineRemaining: 0 });
      const exhausted = root.innerText;
      p.render(v, { status: "session_changed" });
      const switched = root.innerText;
      p.render(v, { status: "sign_in_required" });
      return {
        active,
        landing,
        overflow,
        ordinary,
        ordinaryLanding,
        ordinaryOverflow,
        checking,
        unknown,
        exhausted,
        switched,
        hidden: p.element.hidden,
      };
    });
    assert.match(
      out.active,
      /Founder access: No personal generation or refinement limits. 19 shared attempts/,
    );
    assert.match(
      out.landing,
      /Founder access: No personal generation or refinement limits. 19 shared attempts/,
    );
    assert.match(out.ordinary, /1 generation left · 3 refinements left/);
    assert.equal(out.ordinaryLanding, "1 generation left · 3 refinements left");
    assert.equal(out.ordinary.split("Resets ").length - 1, 1);
    assert.equal(out.active.split("Resets ").length - 1, 1);
    assert.doesNotMatch(out.ordinary, /2 generations \+ 3 refinements|1\/2|3\/3|Founder access/);
    assert.doesNotMatch(
      out.checking + out.unknown,
      /generation left|refinements left|Resets|Founder access/,
    );
    assert.equal(out.ordinaryOverflow, false);
    assert.match(out.exhausted, /shared daily capacity has been reached/);
    assert.doesNotMatch(out.exhausted, /used today's [23]/);
    assert.doesNotMatch(out.switched, /19 shared|Founder access|No personal generation/);
    assert.equal(out.hidden, true);
    assert.equal(out.overflow, false);
    console.log("PASS native founder quota", width);
    await page.close();
  }
} finally {
  await browser.close();
}
