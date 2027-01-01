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
}) {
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
      await p.waitForSelector('#lw-landing-model option[value="gemini-3.6-flash"]', {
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
      await go.click();
    };

    // 1. Create with Gemini: one call to Google, none to Cloudflare, a section-based page.
    const [google, cloudflare] = [(await googleCalls()).length, await cloudflareCalls()];
    await openCreate();
    await p.fill("#lw-landing-brief", "A corner cafe called Corner Cafe");
    await chooseGemini();
    // The choice survives a reload with the unfinished idea, and a focus recheck of the account.
    await p.reload();
    await p.waitForFunction(
      () => globalThis.document.getElementById("lw-landing-model")?.value === "gemini-3.6-flash",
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
      .locator("#lw-landing-progress")
      .waitFor({ state: "hidden", timeout: 15000 })
      .catch(async () => {
        const screen = await p.innerText("#lw-landing-progress");
        assert.fail(label + "the waiting screen stayed after a tab switch: " + screen);
      });
    await waitHtml();
    assert.match(await html(), /liveward-sections\//, label + "a section-based page");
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
    assert.equal(sent[0].html, undefined, label + "no existing page sent");
    assert.deepEqual(await operations(founder), ["finished"]);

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
    await p.click("#lw-landing-my-websites");
    await p.locator(`#workspaceProjectList button[data-project-id='${id}']`).first().click();
    await waitHtml();
    assert.equal(await html(), saved, label + "the exact saved page reopens");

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
    assert.equal((await googleCalls()).length, google + 2, label + "no retry");
    assert.equal(await cloudflareCalls(), cloudflare, label + "no silent fallback");
    assert.deepEqual((await operations(founder)).sort(), ["failed_counted", "finished"]);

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
    assert.ok(choices.includes("glm") && !choices.some((id) => id.startsWith("gemini")));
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
        }),
      });
      return [res.status, (await res.json()).status];
    });
    assert.deepEqual(refused, [403, "forbidden"]);
    assert.deepEqual(await operations(customer), [], label + "nothing reserved");
    assert.equal((await googleCalls()).length, google + 3);
    assert.ok(counts.generation >= 3);
    assert.deepEqual(errors, []);
    console.log(
      `PASS native Gemini choice at ${width}px: consent, one Google call, section-based page, exact Save and reopen, no retry or fallback, other accounts refused`,
    );
  } finally {
    await context.close();
  }
}
