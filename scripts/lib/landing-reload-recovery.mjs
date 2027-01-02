// Native rehearsal of a real page reload during Create (#245), used by the
// --landing-only run. Local Workerd/D1 and a mock provider only.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const shots = process.env.LW_RELOAD_SHOTS;

export async function rehearseReloadDuringCreate({
  browser,
  listenerOrigin,
  width,
  db,
  counts,
  accounts,
  prompt,
  expectedHtml,
}) {
  for (const [outcome, account] of Object.entries(accounts)) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      ignoreHTTPSErrors: true,
    });
    try {
      await context.route("**/*", (r) =>
        new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
      );
      await context.addCookies([
        {
          name: "__Host-liveward_session",
          value: account.token,
          domain: "127.0.0.1",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = async (name) => {
        if (!shots) return;
        await mkdir(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `${name}-${width}.png`) });
      };
      const progress = page.locator("#lw-landing-progress");
      const heading = page.locator("#lw-landing-progress-heading");
      const status = page.locator("#lw-landing-progress-status");
      const composerReady = () =>
        page.waitForFunction(
          () => !!globalThis.document.getElementById("lw-landing-brief")?.offsetParent,
          {},
          { timeout: 20000 },
        );
      const consentAndContinue = async () => {
        await page.waitForSelector("#lw-landing-consent-check", { state: "visible" });
        await page.check("#lw-landing-consent-check");
        await page.waitForFunction(
          () => !globalThis.document.getElementById("lw-landing-consent-continue").disabled,
        );
        await page.click("#lw-landing-consent-continue");
      };
      const useCheapModel = () =>
        page.evaluate(() => {
          const model = globalThis.document.getElementById("lw-landing-model");
          model.value = "gemma";
          model.dispatchEvent(new globalThis.Event("change", { bubbles: true }));
        });

      // The browser never receives the reply. "generated": the server finishes
      // the operation. "overdue": the runtime dropped it after dispatch, so the
      // row is written here exactly as that leaves it, 16 minutes old.
      let sentOperation = null;
      let sentResult = null;
      let reached;
      const serverDone = new Promise((resolve) => (reached = resolve));
      const intercept = async (route) => {
        sentOperation = route.request().headers()["x-liveward-operation"];
        if (outcome === "generated") {
          // Progress lines come first; the result is the last one.
          const lines = (await (await route.fetch()).text()).trim().split("\n");
          const reply = JSON.parse(lines.at(-1));
          sentResult = reply.data?.status + ":" + (reply.data?.reason ?? "");
        } else {
          const at = Date.now() - 16 * 60_000;
          await db
            .prepare(
              "INSERT INTO account_operations VALUES (?,?,?,'generation',date('now'),?,25,'free','dispatched',?,?,?)",
            )
            .bind(
              account.accountId,
              sentOperation,
              crypto.randomUUID(),
              "a".repeat(64),
              at,
              at,
              crypto.randomUUID(),
            )
            .run();
        }
        reached();
        // Deliberately no reply: the page is about to reload.
      };
      await page.route("**/api/generate", intercept);
      await page.goto(listenerOrigin + "/");
      await composerReady();
      await page.fill("#lw-landing-brief", prompt);
      await useCheapModel();
      await page.click("#lw-landing-create");
      await consentAndContinue();
      await progress.waitFor({ state: "visible" });
      await serverDone;
      if (outcome === "generated") assert.equal(sentResult, "completed:");

      const generationsBeforeReload = counts.generation;
      await page.reload();
      await progress.waitFor({ state: "visible", timeout: 20000 });
      assert.equal(await heading.innerText(), "Checking on your website");
      assert.equal(await page.locator("#lw-landing-brief").isVisible(), false);
      await shot(`${outcome}-1-checking`);
      const settledHeading =
        outcome === "generated"
          ? "Your website generated, but this page didn't receive it"
          : "We couldn't confirm that generation";
      await page.waitForFunction(
        (expected) =>
          globalThis.document.getElementById("lw-landing-progress-heading").textContent ===
          expected,
        settledHeading,
        { timeout: 15000 },
      );
      if (outcome === "generated")
        assert.match(await status.innerText(), /counted against your allowance/);
      assert.match(await status.innerText(), /Your idea is kept/);
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        ),
        false,
        "reload recovery: no horizontal overflow at " + width,
      );
      await shot(`${outcome}-2-settled`);
      assert.equal(
        counts.generation,
        generationsBeforeReload,
        "a reload never sends another generation",
      );
      assert.equal(await page.inputValue("#lw-landing-brief"), prompt, "the idea survives");

      if (outcome === "overdue") {
        // Time does not prove the first generation ended: no way to start another.
        assert.equal(await page.locator('[data-action="retry"]').count(), 0);
        assert.equal(await page.locator('[data-action="check-usage"]').isVisible(), true);
        const { results } = await db
          .prepare("SELECT op_key,state FROM account_operations WHERE account_id=?")
          .bind(account.accountId)
          .all();
        assert.deepEqual(results, [{ op_key: sentOperation, state: "dispatched" }]);
        // Reload again and press Create before the account check answers. The
        // answer brings the recovery screen, so that press must end there.
        const held = [];
        let holding = true;
        await page.route("**/api/workspace/account-binding", async (route) => {
          if (holding) await new Promise((resolve) => held.push(resolve));
          return route.continue().catch(() => {});
        });
        const heldCheck = async () => {
          for (let n = 0; n < 100 && held.length === 0; n++) await page.waitForTimeout(100);
          assert.ok(held.length > 0, "an account check is held");
        };
        await page.reload();
        await heldCheck();
        await page.evaluate(() => {
          globalThis.dispatchEvent(new globalThis.Event("pagehide"));
          globalThis.dispatchEvent(new globalThis.Event("pageshow"));
        });
        held.shift()();
        await heldCheck();
        await composerReady();
        await page.click("#lw-landing-create");
        holding = false;
        for (const go of held.splice(0)) go();
        await progress.waitFor({ state: "visible", timeout: 20000 });
        await page.waitForTimeout(1500);
        assert.equal(
          await page.evaluate(
            () => globalThis.document.getElementById("lw-landing-consent-dialog").open,
          ),
          false,
          "an early press never opens consent over the recovery screen",
        );
        assert.equal(counts.generation, generationsBeforeReload);
        assert.deepEqual(errors, []);
        console.log(
          `PASS native reload during Create at ${width}px (overdue): reported unconfirmed, still blocked, nothing resent or closed`,
        );
        continue;
      }

      // The account is usable again, on an explicit new Create only.
      await page.unroute("**/api/generate", intercept);
      await useCheapModel();
      await page.click('#lw-landing-progress-actions [data-action="retry"]');
      await consentAndContinue();
      await page.waitForSelector("#showCode", { state: "visible", timeout: 30000 });
      assert.equal(
        await page.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.()),
        expectedHtml,
      );
      const { results } = await db
        .prepare("SELECT op_key,state FROM account_operations WHERE account_id=?")
        .bind(account.accountId)
        .all();
      assert.equal(results.length, 2);
      assert.equal(
        results.find((row) => row.op_key === sentOperation).state,
        "finished",
        "the first attempt stays counted",
      );
      assert.equal(results.find((row) => row.op_key !== sentOperation).state, "finished");
      await page.reload();
      await composerReady();
      assert.equal(await progress.isVisible(), false, "a settled attempt is not shown again");
      assert.deepEqual(errors, []);
      console.log(
        `PASS native reload during Create at ${width}px (${outcome}): truthful outcome, no resend, idea kept, next Create works`,
      );
    } finally {
      await context.close();
    }
  }
}
