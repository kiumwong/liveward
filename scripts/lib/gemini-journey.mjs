// A free Google model chosen in Create, in real Chromium against the production
// Worker composition with section-based pages on, as in production. Google is a
// stub: choose -> consent -> Create -> editor -> Save -> reopen, then a failed
// call, then another account. No inference, no spend.
import assert from "node:assert/strict";

export async function runGeminiJourney({
  browser,
  width,
  listenerOrigin,
  mf,
  fixtureOrigin,
  db,
  counts,
  founder,
  customer,
  mode,
}) {
  mode.value = "founder";
  const label = `gemini ${width}px: `;
  const fixture = async (path) => (await mf.dispatchFetch(fixtureOrigin + path)).json();
  const googleCalls = () => fixture("/__fixture/google-calls");
  const cloudflareCalls = () => fixture("/__fixture/mock-calls");
  const fail = (outcome) =>
    mf.dispatchFetch(fixtureOrigin + "/__fixture/provider-failure", {
      method: "POST",
      headers: { "X-Fixture-Outcome": outcome },
    });
  const operations = async (account) =>
    (
      await db
        .prepare("SELECT state FROM account_operations WHERE account_id=?")
        .bind(account.accountId)
        .all()
    ).results.map((row) => row.state);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "X-Fixture-Founder-Account": founder.accountId },
  });
  const signIn = (account) =>
    context.addCookies([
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
  try {
    await context.route("**/*", (r) =>
      new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
    );
    await signIn(founder);
    const p = await context.newPage();
    const errors = [];
    const sent = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/generate") sent.push(r.postDataJSON());
    });
    const offered = () =>
      p.locator("#lw-landing-model option").evaluateAll((all) => all.map((o) => o.value));
    const openCreate = async () => {
      await p.goto(listenerOrigin + "/");
      await p.waitForSelector("#lw-landing-brief", { state: "visible", timeout: 20000 });
    };
    const html = () => p.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? "");
    const waitHtml = () =>
      p.waitForFunction(
        () => /Corner Cafe/.test(globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? ""),
        {},
        { timeout: 30000 },
      );
    const chooseGemini = async () => {
      await p.waitForSelector('#lw-landing-model option[value="gemini-3.6-flash"]:enabled', {
        state: "attached",
        timeout: 20000,
      });
      await p.evaluate(() => {
        const select = globalThis.document.getElementById("lw-landing-model");
        select.closest("details").open = true;
      });
      await p.selectOption("#lw-landing-model", "gemini-3.6-flash");
      assert.match(await p.locator("#lw-landing-model-hint").innerText(), /Google/);
    };
    const go = p.locator("#lw-landing-consent-continue");
    const consent = async () => {
      await p.locator("#lw-landing-consent-dialog[open]").waitFor({ timeout: 15000 });
      await p.check("#lw-landing-consent-check");
      assert.equal(await go.isDisabled(), true, label + "ordinary consent is not enough");
      if (process.env.MODEL_SHOT)
        await p.screenshot({ path: `${process.env.MODEL_SHOT}-consent-${width}.png` });
      await p.check("#lw-landing-google-check");
      await go.click({ timeout: 10000 });
    };

    // 1. Create with Gemini: one call to Google, none to Cloudflare, a section-based page.
    const google = (await googleCalls()).length;
    let cloudflare = await cloudflareCalls();
    await openCreate();
    await p.fill("#lw-landing-brief", "A corner cafe called Corner Cafe");
    await chooseGemini();
    // The choice survives a reload with the unfinished idea, and a focus recheck of the account.
    await p.reload();
    await p.waitForFunction(
      () =>
        globalThis.document.querySelector("#lw-landing-model option:checked:enabled")?.value ===
        "gemini-3.6-flash",
      {},
      { timeout: 20000 },
    );
    assert.equal(
      await p.inputValue("#lw-landing-brief"),
      "A corner cafe called Corner Cafe",
      label + "the idea survives a reload",
    );
    await p.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("focus")));
    // The person looks at another tab while Google writes; the answer arrives while this tab is
    // hidden. The page must still be there, in the editor, when they come back.
    const showTab = (state) =>
      p.evaluate((value) => {
        const { document, Event } = globalThis;
        Object.defineProperty(document, "visibilityState", { configurable: true, value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    await p.route(
      "**/api/generate",
      async (route) => {
        await showTab("hidden");
        await route.continue();
      },
      { times: 1 },
    );
    const answeredHidden = p.waitForResponse((r) => new URL(r.url()).pathname === "/api/generate");
    await p.click("#lw-landing-create");
    await consent();
    await answeredHidden;
    await p.waitForTimeout(3000); // the whole answer lands while the tab is hidden
    await showTab("visible");
    await p
      .waitForFunction(
        () => globalThis.document.activeElement?.id === "editorHeading",
        {},
        { timeout: 15000 },
      )
      .catch(() => {});
    await p
      .locator("#lw-landing-progress")
      .waitFor({ state: "hidden", timeout: 15000 })
      .catch(async () => {
        const screen = await p.innerText("#lw-landing-progress");
        assert.fail(label + "the waiting screen stayed after a tab switch: " + screen);
      });
    await waitHtml();
    assert.match(await html(), /liveward-sections\//, label + "a section-based page");
    assert.equal(
      await p.evaluate(() => globalThis.document.activeElement?.id),
      "editorHeading",
      label + "focus is on the editor after coming back",
    );
    const calls = (await googleCalls()).slice(google);
    assert.deepEqual(
      calls.map((c) => c.model),
      ["gemini-3.6-flash"],
    );
    assert.match(calls[0].messages, /Corner Cafe/);
    assert.ok(!calls[0].messages.includes(founder.accountId), label + "no account detail sent");
    assert.equal(await cloudflareCalls(), cloudflare, label + "no Cloudflare model ran");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].model, "gemini-3.6-flash");
    assert.equal(sent[0].googleConsent, true);
    assert.equal(sent[0].html, undefined, label + "no existing page sent");
    assert.deepEqual(await operations(founder), ["finished"]);

    // 1b. Each choice shows today's requests by every account; the two other kinds of
    // AI Studio model answer through their own calls, and count too.
    const option = (id) => p.locator(`#lw-landing-model option[value="${id}"]`).textContent();
    const ask = (model) =>
      p.evaluate(async (chosen) => {
        const ref = (await (await fetch("/api/workspace/account-binding")).json()).accountRef;
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
            "X-Liveward-Operation": crypto.randomUUID(),
            "X-Liveward-Account-Ref": ref,
          },
          body: JSON.stringify({
            prompt: "A corner cafe",
            structured: true,
            model: chosen,
            googleConsent: true,
          }),
        });
        return [res.status, (await res.json()).status];
      }, model);
    const used = async (id) =>
      Number(/([\d,]+) of [\d,]+ used$/.exec(await option(id))[1].replace(",", ""));
    await p.waitForFunction(
      () =>
        /· Recommended · \d+ of 20 used$/.test(
          globalThis.document.querySelector('#lw-landing-model option[value="gemini-3.6-flash"]')
            .textContent,
        ),
      {},
      { timeout: 10000 },
    );
    const flash = await used("gemini-3.6-flash");
    assert.ok(flash > 0, label + "the finished Create is already counted");
    assert.match(await option("gemma"), /^Gemma 4 26B · \d+ used today$/);
    assert.match(await option("auto"), /^Default · Qwen 2.5 Coder · \d+ used today$/);
    const others = ["gemma-4-31b-it", "antigravity-preview-09-2026"];
    const before = [await used(others[0]), await used(others[1])];
    for (const id of others) assert.deepEqual(await ask(id), [200, "completed"], label + id);

    // 2. Save, then reopen the exact saved page.
    await p.click("#workspaceSave");
    await p.waitForFunction(
      () =>
        globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() === "Saved",
      {},
      { timeout: 20000 },
    );
    const id = await p.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.());
    const saved = await html();
    await openCreate();
    await p.waitForFunction(
      (want) =>
        want.every(([id, n]) =>
          globalThis.document
            .querySelector(`#lw-landing-model option[value="${id}"]`)
            ?.textContent.includes(`· ${n} of `),
        ),
      others.map((id, i) => [id, (before[i] + 1).toLocaleString("en-US")]),
      { timeout: 15000 },
    );
    if (process.env.MODEL_SHOT) {
      await p.evaluate(() => {
        const select = globalThis.document.getElementById("lw-landing-model");
        select.closest("details").open = true;
        select.scrollIntoView({ block: "center" });
      });
      await p.selectOption("#lw-landing-model", others[0]);
      await p.screenshot({ path: `${process.env.MODEL_SHOT}-${width}.png` });
      console.log(await p.locator("#lw-landing-model option").allTextContents());
      await p.selectOption("#lw-landing-model", "auto");
    }
    await p.click("#lw-landing-my-websites");
    await p.locator(`#workspaceProjectList button[data-project-id='${id}']`).first().click();
    await waitHtml();
    assert.equal(await html(), saved, label + "the exact saved page reopens");

    // 2b. Refining that saved page is not Create: hiding the tab still fences it at once, and the
    // answer never lands on the page.
    if (width <= 720) {
      await p.route(
        "**/api/generate",
        async (route) => {
          await showTab("hidden");
          await route.continue();
        },
        { times: 1 },
      );
      const refined = p.waitForResponse((r) => new URL(r.url()).pathname === "/api/generate");
      await p.evaluate(() => {
        const { document, Event } = globalThis;
        const box = document.getElementById("refineInput");
        box.value = "Make it warmer";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        const button = document.getElementById("refine");
        // Actual-button regression: reopening the saved page and typing
        // must enable Refine on its own (no forced enabled state), and
        // the click must dispatch exactly once.
        if (button.disabled) throw new Error("Refine stayed disabled after reopen + typing");
        button.click();
      });
      await refined;
      assert.equal(await p.locator("#studioMain[data-account-check]").count(), 0);
      await p.waitForTimeout(1000);
      await showTab("visible");
      await p.waitForTimeout(1500);
      assert.ok([saved, ""].includes(await html()), label + "Refine did not change the page");
      cloudflare++; // Refine runs on the default Cloudflare model
    }

    // 2c. The allowance can't be read at confirmation: Continue stays off, and no other model
    // is swapped in for the chosen one.
    await openCreate();
    await p.fill("#lw-landing-brief", "An unchecked corner cafe");
    await chooseGemini();
    const unchecked = sent.length;
    await p.route("**/api/workspace/models", (route) => route.fulfill({ status: 503, body: "" }));
    await p.click("#lw-landing-create");
    await p.check("#lw-landing-consent-check");
    await p
      .locator("#lw-landing-consent-quota", { hasText: "couldn't check this model's allowance" })
      .waitFor({ timeout: 15000 });
    assert.equal(await go.isDisabled(), true, label + "Continue is off");
    await p.click("#lw-landing-consent-cancel");
    const chosen = p.locator("#lw-landing-model option:checked");
    assert.match(await chosen.textContent(), /isn’t available right now/);
    await p.click("#lw-landing-create");
    assert.equal(await p.locator("#lw-landing-consent-dialog[open]").count(), 0);
    assert.equal(await p.inputValue("#lw-landing-brief"), "An unchecked corner cafe");
    assert.equal(sent.length, unchecked, label + "nothing was sent");
    await p.unroute("**/api/workspace/models");

    // 3. Google refuses: one call, no other model steps in, and Create is usable again.
    await openCreate();
    await p.fill("#lw-landing-brief", "A second corner cafe");
    await chooseGemini();
    await fail("throw");
    await p.click("#lw-landing-create");
    await consent();
    await p
      .locator('#lw-landing-progress-actions [data-action="retry"]')
      .waitFor({ state: "visible", timeout: 20000 });
    await fail("none");
    assert.match(
      await p.innerText("#lw-landing-progress-status"),
      /too busy right now.*counted against your allowance/,
      label + "the screen says why",
    );
    assert.equal((await googleCalls()).length, google + 4, label + "no retry");
    assert.equal(await cloudflareCalls(), cloudflare, label + "no silent fallback");
    assert.deepEqual((await operations(founder)).sort(), [
      "failed_counted",
      ...Array(width > 720 ? 3 : 4).fill("finished"),
    ]);

    // 3b. The page is left (not just hidden) mid-answer: the result is withheld, and the waiting
    // screen ends with a message instead of staying up.
    await openCreate();
    await p.fill("#lw-landing-brief", "A third corner cafe");
    await chooseGemini();
    await p.route(
      "**/api/generate",
      async (route) => {
        await p.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("pagehide")));
        await route.continue();
      },
      { times: 1 },
    );
    await p.click("#lw-landing-create");
    await consent();
    await p
      .locator('#lw-landing-progress-actions [data-action="check-usage"]')
      .waitFor({ state: "visible", timeout: 15000 });
    assert.doesNotMatch(await p.innerText("#lw-landing-progress"), /Please keep this page open/);

    // 4. Another account on the same browser: not listed, no leftover choice, refused by the server.
    await signIn(customer);
    const answered = p.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/workspace/models" && r.ok(),
      { timeout: 20000 },
    );
    await openCreate();
    assert.deepEqual((await (await answered).json()).models, []);
    const choices = await offered();
    assert.ok(choices.includes("glm") && choices.length === 4);
    assert.equal(await p.inputValue("#lw-landing-model"), "auto");
    const refused = await p.evaluate(async () => {
      const ref = (await (await fetch("/api/workspace/account-binding")).json()).accountRef;
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Operation": crypto.randomUUID(),
          "X-Liveward-Account-Ref": ref,
        },
        body: JSON.stringify({
          prompt: "A bakery",
          model: "gemini-3.6-flash",
          googleConsent: true,
        }),
      });
      return [res.status, (await res.json()).status];
    });
    assert.deepEqual(refused, [403, "forbidden"]);
    assert.deepEqual(await operations(customer), [], label + "nothing reserved");
    assert.equal((await googleCalls()).length, google + 5);

    // 4b. Opened to everyone: the usual default stays, and the best model with
    // requests left is a choice, without counts.
    // Saying no to Google uses Liveward's usual model; saying yes sends one request to Google.
    {
      mode.value = "everyone";
      const shot = async (name) => {
        if (process.env.MODEL_SHOT)
          await p.screenshot({ path: `${process.env.MODEL_SHOT}-${name}-${width}.png` });
      };
      // The chosen model runs out between the check and the send.
      await openCreate();
      assert.equal(await p.inputValue("#lw-landing-model"), "auto", label + "default kept");
      await chooseGemini();
      await p.fill("#lw-landing-brief", "Corner cafe, used up");
      await p.route(
        "**/api/generate",
        (route) =>
          route.fulfill({
            status: 429,
            contentType: "application/json",
            body: JSON.stringify({ status: "limit", reason: "model_used_up" }),
          }),
        { times: 1 },
      );
      await p.click("#lw-landing-create");
      await consent();
      const choose = p.locator('#lw-landing-progress-actions [data-action="choose-model"]');
      await choose.waitFor({ state: "visible", timeout: 15000 });
      await shot("used-up");
      await choose.click();
      await p.waitForFunction(
        () => globalThis.document.activeElement?.id === "lw-landing-model",
        {},
        { timeout: 5000 },
      );
      assert.equal(await p.inputValue("#lw-landing-brief"), "Corner cafe, used up");
      for (const agree of [false, true]) {
        const calls = [(await googleCalls()).length, sent.length];
        await openCreate();
        await p
          .locator('#lw-landing-model option[value="best"]')
          .waitFor({ state: "attached", timeout: 20000 });
        assert.equal(await option("gemini-helium"), "Gemini Helium", label + "no counts");
        assert.ok(!(await offered()).some((id) => id.startsWith("antigravity-")));
        assert.equal(await option("best"), "Best available from Google · Gemini 3.6 Flash");
        await p.evaluate(() => {
          const select = globalThis.document.getElementById("lw-landing-model");
          select.closest("details").open = true;
        });
        await p.selectOption("#lw-landing-model", "best");
        await p.fill("#lw-landing-brief", "Corner cafe, best " + agree);
        await p.click("#lw-landing-create");
        await p.locator("#lw-landing-google").waitFor({ state: "visible", timeout: 15000 });
        await shot(agree ? "customer-agree" : "customer-decline");
        if (agree) await consent();
        else {
          await p.click("#lw-landing-google-decline");
          await p.locator("#lw-landing-google").waitFor({ state: "hidden", timeout: 15000 });
          await p.locator("#lw-landing-consent-dialog[open]").waitFor({ timeout: 15000 });
          await p.check("#lw-landing-consent-check");
          if (width > 720) {
            // The fixture's shared attempts are few: the phone run sends this one.
            await p.locator("#lw-landing-consent-continue:enabled").waitFor({ timeout: 15000 });
            assert.equal(await p.inputValue("#lw-landing-model"), "auto");
            await shot("customer-declined");
            await p.click("#lw-landing-consent-cancel");
            assert.equal(sent.length, calls[1]);
            continue;
          }
          await go.click({ timeout: 10000 });
        }
        await p.locator("#lw-landing-progress").waitFor({ state: "visible", timeout: 15000 });
        // The fixture's shared attempts can be used up by now, so only what the declined
        // Create asked for is checked.
        if (agree)
          await p.locator("#lw-landing-progress").waitFor({ state: "hidden", timeout: 30000 });
        else
          await p.waitForFunction(
            () =>
              globalThis.document.getElementById("lw-landing-progress").dataset.status !==
              "pending",
            {},
            { timeout: 30000 },
          );
        assert.equal((await googleCalls()).length - calls[0], agree ? 1 : 0);
        assert.equal(sent.length, calls[1] + 1);
        assert.deepEqual(
          [sent.at(-1).model, sent.at(-1).googleConsent],
          agree ? ["gemini-3.6-flash", true] : ["auto", undefined],
          label + "best, agree " + agree,
        );
      }
      mode.value = "founder";
    }
    // 5. Hidden during Create, and something changes before the person comes back. Nothing of the
    // first account shows, in any frame, and nothing is sent again.
    const binding = "**/api/workspace/account-binding";
    // The fixture's shared daily attempts run out, so the narrow run keeps the strictest case.
    const moments =
      width > 720 ? ["before the answer", "after the answer", "navigation"] : ["after the answer"];
    for (const moment of moments) {
      const at = label + `hidden, ${moment}: `;
      await signIn(founder);
      await openCreate();
      await p.fill("#lw-landing-brief", "Corner cafe, " + moment);
      await chooseGemini();
      const before = sent.length;
      let release;
      const held = new Promise((resolve) => (release = resolve));
      let arrived;
      const reached = new Promise((resolve) => (arrived = resolve));
      await p.route(
        "**/api/generate",
        async (route) => {
          await showTab("hidden");
          const response = await route.fetch();
          arrived();
          await held;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await p.click("#lw-landing-create");
      await consent().catch(async () => {
        assert.fail(at + (await p.innerText("#lw-landing-consent-dialog")));
      });
      await reached;
      if (moment === "before the answer") await signIn(customer);
      if (moment === "navigation")
        await p.evaluate(() => globalThis.dispatchEvent(new globalThis.Event("popstate")));
      release();
      if (moment === "after the answer") {
        await waitHtml();
        await signIn(customer);
      } else await p.waitForTimeout(1000);
      // A slow check on return, so a page shown too early would be seen.
      await p.route(binding, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await route.continue();
      });
      await p.evaluate(() => {
        const { document, getComputedStyle } = globalThis;
        globalThis.__shown = 0;
        globalThis.setInterval(() => {
          const shown =
            getComputedStyle(document.getElementById("preview")).visibility === "visible" &&
            !document.getElementById("editor").hidden &&
            /Corner Cafe/.test(globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? "");
          globalThis.__shown += shown ? 1 : 0;
        }, 10);
      });
      await showTab("visible");
      await p.waitForTimeout(2000);
      assert.equal(await p.evaluate(() => globalThis.__shown), 0, at + "no old draft shows");
      assert.equal(
        await p.locator("#studioMain[data-account-check]").count(),
        0,
        at + "the page is not left covered",
      );
      assert.equal(sent.length, before + 1, at + "nothing is sent again");
      await p.unroute(binding);
    }
    assert.ok(counts.generation >= 3);
    assert.deepEqual(errors, []);
    console.log(
      `PASS native Gemini choice at ${width}px: consent, one Google call, section-based page, exact Save and reopen, no retry or fallback, other accounts refused`,
    );
  } finally {
    await context.close();
  }
}
