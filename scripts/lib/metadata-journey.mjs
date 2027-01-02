// Actual customer entry, mounted V8 More menu, owner-bound transport and
// real disposable D1. Mock accounts only; no production data or AI.
import assert from "node:assert/strict";
export async function runMetadataJourney({
  browser,
  width,
  listenerOrigin,
  get,
  account,
  accountRef,
  projectId,
  counts,
  db,
}) {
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
    const headers = {
      Cookie: "__Host-liveward_session=" + account.token,
      "X-Liveward-Account-Ref": accountRef,
    };
    const metadataPath = "/api/projects/" + projectId + "/metadata";
    const read = async (path) => {
      const r = await get(path, headers);
      assert.equal(r.status, 200, path);
      return r.json();
    };
    const initial = await read(metadataPath);
    const prior = (await read("/api/projects/" + projectId)).project;
    const gen = counts.generation;
    const p = await context.newPage();
    const errors = [],
      patches = [],
      checks = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === "PATCH" && path === metadataPath) patches.push(r.postDataJSON());
      if (r.method() === "GET" && path.startsWith(metadataPath + "/operations/")) checks.push(path);
    });
    const openDesk = async () => {
      await p.waitForFunction(
        () =>
          globalThis.document.documentElement.dataset.workspaceMount === "on" &&
          !globalThis.document.documentElement.dataset.studioFirstPaint,
        {},
        { timeout: 20000 },
      );
      const projects = p.locator("#projectsButton");
      const landing = p.locator("#lw-landing-my-websites");
      if (await landing.isVisible()) await landing.click();
      else if (await projects.isVisible()) await projects.click();
    };
    const openSettings = async (name) => {
      await p
        .getByRole("button", { name: "More options for " + name, exact: true })
        .click({ timeout: 20000 });
      await p
        .getByRole("button", { name: "Website settings", exact: true })
        .click({ timeout: 20000 });
      try {
        await p.locator("#lw-v8-website-name").waitFor({ state: "visible", timeout: 15000 });
      } catch (e) {
        console.log(
          "METADATA DEBUG",
          await p.locator("dialog[open]").count(),
          await p.locator("dialog[open]").allTextContents(),
          errors,
        );
        await p.screenshot({ path: "/tmp/lw227-meta-debug.png" });
        throw e;
      }
    };
    await p.goto(listenerOrigin + "/");
    await openDesk();
    await openSettings(initial.title);
    assert.equal(await p.locator("#lw-v8-website-name").inputValue(), initial.title);
    assert.equal(await p.locator("#lw-v8-website-name").getAttribute("maxlength"), "65");
    const first = "Private name " + width;
    await p.locator("#lw-v8-website-name").fill(first);
    if (process.env.LW_METADATA_SHOTS)
      await p.screenshot({ path: process.env.LW_METADATA_SHOTS + "/metadata-" + width + ".png" });
    await p.getByRole("button", { name: "Save settings", exact: true }).click();
    await p.locator("dialog[open]").waitFor({ state: "hidden", timeout: 20000 });
    try {
      await p
        .getByRole("button", { name: "More options for " + first, exact: true })
        .waitFor({ state: "visible", timeout: 15000 });
    } catch (e) {
      console.log(
        "META SAVE DIAG",
        await p.locator("dialog[open]").allTextContents(),
        await read(metadataPath),
        patches,
        errors,
        await p.locator("#workspaceProjectList").innerText(),
      );
      await p.screenshot({ path: "/tmp/lw227-save-debug.png" });
      throw e;
    }
    assert.equal((await read(metadataPath)).title, first);
    assert.equal(patches.length, 1);
    await openSettings(first);
    const second = "Recovered name " + width;
    await p.locator("#lw-v8-website-name").fill(second);
    const intercept = async (r) => {
      if (r.request().method() === "PATCH") {
        const result = await r.fetch();
        assert.equal(result.status(), 200);
        await r.abort();
      } else await r.continue();
    };
    await p.route("**" + metadataPath, intercept);
    await p.getByRole("button", { name: "Save settings", exact: true }).click();
    await p
      .getByRole("button", { name: "Check name change", exact: true })
      .waitFor({ state: "visible", timeout: 20000 });
    assert.equal((await read(metadataPath)).title, second);
    assert.equal(patches.length, 2);
    await p.unroute("**" + metadataPath, intercept);
    await p.reload();
    await openDesk();
    await openSettings(second);
    // Original exact receipt survives refresh, without retaining the raw name.
    await p.getByRole("button", { name: "Check name change", exact: true }).click();
    await p.locator("dialog[open]").waitFor({ state: "hidden", timeout: 20000 });
    await p
      .getByRole("button", { name: "More options for " + second, exact: true })
      .waitFor({ state: "visible", timeout: 20000 });
    assert.equal(checks.length, 1);
    assert.equal(patches.length, 2, "Check does not resend PATCH");
    // Before-dispatch loss leaves a hash-only pending intent. After reload,
    // resolve it without remembering the requested title. Lose the cancel
    // response after commitment, then use only the original receipt GET.
    await openSettings(second);
    const forgotten = "Forgotten name " + width;
    await p.locator("#lw-v8-website-name").fill(forgotten);
    const beforeDispatch = async (r) =>
      r.request().method() === "PATCH" ? r.abort() : r.continue();
    await p.route("**" + metadataPath, beforeDispatch);
    await p.getByRole("button", { name: "Save settings", exact: true }).click();
    await p
      .getByRole("button", { name: "Check name change", exact: true })
      .waitFor({ state: "visible", timeout: 20000 });
    await p.unroute("**" + metadataPath, beforeDispatch);
    assert.equal((await read(metadataPath)).title, second);
    assert.equal(patches.length, 3);
    await p.reload();
    await openDesk();
    await openSettings(second);
    assert.equal(await p.locator("#lw-v8-website-name").inputValue(), "");
    const loseCancel = async (r) => {
      assert.equal(r.request().method(), "POST");
      const response = await r.fetch();
      assert.equal(response.status(), 200);
      await r.abort();
    };
    await p.route("**" + metadataPath + "/cancel", loseCancel);
    await p.getByRole("button", { name: "Resolve pending name change", exact: true }).click();
    await p
      .getByRole("button", { name: "Check name change", exact: true })
      .waitFor({ state: "visible", timeout: 20000 });
    await p.unroute("**" + metadataPath + "/cancel", loseCancel);
    await p.reload();
    await openDesk();
    await openSettings(second);
    await p.getByRole("button", { name: "Check name change", exact: true }).click();
    await p.locator("dialog[open]").waitFor({ state: "hidden", timeout: 20000 });
    assert.equal(patches.length, 3, "explicit cancellation never retries the PATCH");
    assert.equal(checks.length, 2);
    const latest = await read(metadataPath);
    assert.equal(latest.metadataVersion, initial.metadataVersion + 2);
    assert.equal(latest.title, second);
    const after = (await read("/api/projects/" + projectId)).project;
    assert.equal(after.title, second);
    for (const key of ["brief", "inputVersion", "draftVersion", "revisionId", "revision"])
      assert.deepEqual(after[key], prior[key], key + " preserved");
    assert.equal(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS total FROM workspace_metadata_operations WHERE project_id=? AND kind='rename'",
          )
          .bind(projectId)
          .first()
      ).total,
      latest.metadataVersion - 1,
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS total FROM workspace_metadata_operations WHERE project_id=? AND kind='cancel' AND operation_id=?",
          )
          .bind(projectId, patches[2].operationId)
          .first()
      ).total,
      1,
    );
    assert.equal(
      await p.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
      ),
      false,
    );
    assert.equal(counts.generation, gen);
    assert.deepEqual(errors, []);
    console.log(
      "PASS native private Website name",
      width,
      "first Save, lost rename and cancel replies, reload, exact read-only Check and forgotten-name resolution, exact revision and brief preserved",
    );
  } finally {
    await context.close();
  }
}
