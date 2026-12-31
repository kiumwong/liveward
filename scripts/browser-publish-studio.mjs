// Real Chromium acceptance of publishing inside Studio (#62): the actual page,
// join entry, workspace runtime, private Save and publish screen, over the
// local workspace router, the publishing schedule and a fake Cloudflare.
// Synthetic accounts and addresses only; nothing leaves this machine.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import worker from "../src/worker.mjs";
import { publicationApp, studio } from "../tests/fixtures/publication-app.mjs";

const shots = process.argv[2];
const ORIGIN = "https://liveward-sites.example.workers.dev";
const cleanup = [];
const PAGE = (text) =>
  `<!doctype html><html lang="en"><head><title>Cafe</title></head><body><h1>${text}</h1><p>Line one<br>Tom &amp; "Ana"</p></body></html>`;
const type = (path) =>
  path.endsWith(".css") ? "text/css" : /\.m?js$/.test(path) ? "text/javascript" : "text/html";

async function open(browser, { width, publishing = true, project = true }) {
  const app = await publicationApp({ after: (f) => cleanup.push(f) });
  const site = project && app.project(app.a, PAGE("One"));
  // Saved once, as Studio's own Save would leave it.
  if (site)
    app.sql
      .prepare("UPDATE workspace_projects SET revision_id=?, draft_version=1 WHERE id=?")
      .run(site.rev, site.id);
  const router = createAccountWorkspaceCandidateRouter({
    mode: "test",
    studioOrigin: studio,
    key: new Uint8Array(32).fill(7),
    ledgerForRequest() {
      throw Error("No generation here");
    },
    readQuota() {
      throw Error("No quota here");
    },
    provider: {
      run() {
        throw Error("No inference here");
      },
    },
    publishing: app.publishing,
  });
  const env = {
    DB: app.db,
    WORKSPACE_MOUNT_ENABLED: "true",
    ...(publishing && { WORKSPACE_PUBLISHING: "on" }),
  };
  const statics = {
    R92_FE1_ENABLED: "true",
    ASSETS: {
      async fetch(request) {
        const { pathname } = new URL(request.url);
        const path = pathname === "/" ? "/index.html" : pathname;
        try {
          const body = await readFile(new URL("../public" + path, import.meta.url));
          return new Response(body, { headers: { "Content-Type": type(path) } });
        } catch {
          return new Response(null, { status: 404 });
        }
      },
    },
  };
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: shots ? 2 : 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const net = {
    session: 1,
    drop: null,
    dropSave: false,
    changes: [],
    paths: [],
    errors: [],
    outside: [],
  };
  page.on("pageerror", (e) => net.errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN) {
      const body = await app.visit(url.href);
      return route.fulfill(
        typeof body === "string" ? { contentType: "text/html", body } : { status: body, body: "" },
      );
    }
    if (url.origin !== studio) {
      net.outside.push(url.href);
      return route.abort();
    }
    const change = request.method() === "POST" && url.pathname.endsWith("/publication");
    if (change) net.changes.push(request.postDataJSON());
    if (url.pathname.startsWith("/api/")) net.paths.push(request.method() + " " + url.pathname);
    const headers = new Headers(await request.allHeaders());
    headers.set("Cookie", net.session ? app.cookie(net.session) : "");
    const init = { method: request.method(), headers, body: request.postData() ?? undefined };
    const res = url.pathname.startsWith("/workspace-runtime/")
      ? await statics.ASSETS.fetch(new Request(url))
      : ((await router(new Request(url, init), env)) ??
        (await worker.fetch(new Request(url, init), statics)));
    if (change && net.drop) return route.abort();
    if (net.dropSave && url.pathname.endsWith("/draft")) return route.abort();
    return route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
  const ui = {
    app,
    site,
    page,
    net,
    context,
    url: (name) => `${ORIGIN}/${name}/`,
    button: (name) => page.locator(".lwp").getByRole("button", { name, exact: true }),
    dialog: (name) => page.locator("dialog[open]").getByRole("button", { name, exact: true }),
    sees: (text) => page.locator(".lwp").getByText(text).first().waitFor({ timeout: 8000 }),
    async openProject(title = "Cafe") {
      await page.goto(studio + "/");
      await page.locator("#lw-landing-my-websites").click();
      const list = page.locator("#workspaceProjectList");
      const openDraft = list.getByRole("button", { name: `Open draft: ${title}`, exact: true });
      await openDraft.waitFor({ state: "visible" });
      assert.equal(await openDraft.count(), 1);
      assert.equal(
        await list
          .getByRole("button", { name: `Preview saved website: ${title}`, exact: true })
          .isVisible(),
        true,
        "saved cards expose both distinct actions",
      );
      await openDraft.click();
      await page.locator("#editor").waitFor();
      await page.waitForFunction(
        () => globalThis.document.getElementById("workspaceSaveStatus").textContent === "Saved",
      );
    },
    // A generated change, as Studio applies one to the open draft.
    async edit(html) {
      await page.locator("#editor").waitFor();
      await page.evaluate((next) => {
        globalThis.__LW_JOIN_SEAM__.applyGenerated(next, "refine");
      }, html);
    },
    toPublish: () => page.locator("#lw-route-publish").click(),
    async confirm(name) {
      await ui.button(name).click();
      await ui.dialog(name).click();
    },
    async shot(name) {
      if (shots) await page.screenshot({ path: `${shots}/${name}-${width}.png` });
    },
  };
  return ui;
}

const PICTURE =
  '<img alt="" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">';
// A website that was created but never saved: Save, then Publish.
async function firstSave(browser, width, lostReply) {
  const ui = await open(browser, { width });
  const { app, page, net } = ui;
  const nav = page.locator("#lw-route-publish");
  app.sql.exec("UPDATE workspace_projects SET revision_id=NULL, draft_version=0");
  app.sql.exec("DELETE FROM workspace_revisions");
  const saved = () => app.sql.prepare("SELECT COUNT(*) n FROM workspace_revisions").get().n;
  try {
    await page.goto(studio + "/");
    await page.locator("#lw-landing-my-websites").click();
    const list = page.locator("#workspaceProjectList");
    const openWebsite = list.getByRole("button", { name: "Open website: Cafe", exact: true });
    await openWebsite.waitFor({ state: "visible" });
    assert.equal(await openWebsite.count(), 1);
    assert.equal(
      await list.getByRole("button", { name: "Preview saved website: Cafe", exact: true }).count(),
      0,
      "idea-only card does not offer saved preview",
    );
    await openWebsite.click();
    await page.waitForFunction(
      () =>
        globalThis.document.getElementById("workspaceSaveStatus").textContent === "Not saved yet",
    );
    assert.equal(await nav.isDisabled(), true, "nothing was created yet");
    assert.equal(await nav.getAttribute("title"), "Create or open a website to publish it.");
    await page.evaluate(
      (next) => globalThis.__LW_JOIN_SEAM__.applyGenerated(next, "generate"),
      PAGE("Fresh").replace("</h1>", `</h1>${lostReply ? "" : PICTURE}`),
    );
    const review = page.locator("#reviewButton");
    await page.waitForFunction(
      () => !globalThis.document.getElementById("lw-route-publish").disabled,
    );
    const save = page.locator("#editorSaveButton");
    const main = () => page.locator(".editor-head .primary").innerText();
    assert.deepEqual([await save.innerText(), await main()], ["Save", "Save"]);
    for (const button of [nav, review]) {
      await button.click();
      await page.getByText("Save this website first. Then you can publish it.").waitFor();
      assert.equal(await save.evaluate((el) => el === globalThis.document.activeElement), true);
      assert.equal(await page.locator("#editor").isVisible(), true);
    }
    assert.equal(saved(), 0, "Publish never saves by itself");
    await save.scrollIntoViewIfNeeded();
    await ui.shot("studio-0-unsaved");

    if (lostReply) {
      // Saved, but the answer never arrives: stay in the editor, publish nothing.
      net.dropSave = true;
      const status = (text) =>
        page.waitForFunction(
          (want) => globalThis.document.getElementById("workspaceSaveStatus").textContent === want,
          text,
        );
      await save.click();
      await status("Check save status");
      assert.equal(await page.locator("#editor").isVisible(), true);
      assert.equal(await page.locator(".lwp").isVisible(), false);
      net.dropSave = false;
      await page.locator("#workspaceCheckSave").click();
      await status("Saved");
    } else {
      await save.click();
    }
    await save.getByText("Saved").waitFor();
    assert.equal(await main(), "Review & publish");
    assert.equal(net.changes.length, 0, "saving never publishes by itself");
    await save.scrollIntoViewIfNeeded();
    await ui.shot("studio-0-saved");
    await page.evaluate(
      (next) => globalThis.__LW_JOIN_SEAM__.applyGenerated(next, "refine"),
      PAGE("Edited").replace("</body>", "<form><input><button>Send</button></form></body>"),
    );
    await save.getByText("Save", { exact: true }).waitFor();
    await save.click();
    await save.getByText("Saved").waitFor();
    assert.equal(saved(), 2);
    await nav.click();
    await ui.sees("Private draft");
    await page.locator(".lwp").getByLabel("Website name").fill("fresh-cafe");
    await ui.button("Publish website").click();
    await page.getByText("The form on this website won’t work yet.").waitFor();
    await ui.shot("studio-0-form-warning");
    assert.equal(net.changes.length, 0, "warned before anything is sent");
    await page.locator(".lwp-dialog").getByRole("button", { name: "Publish website" }).click();
    await ui.sees("Publishing…");
    await app.tick();
    await ui.sees("Website published");
    assert.match(await app.visit(ui.url("fresh-cafe")), /<h1>Edited<\/h1>/);
    // Forms can't receive answers yet, so they are public switched off.
    const live = await app.visit(ui.url("fresh-cafe"));
    assert.match(live, /<input disabled><button disabled>Send<\/button>/);
    assert.match(live, /This form isn’t available yet\./);
    assert.deepEqual(net.errors, []);
  } finally {
    await ui.context.close();
  }
}

async function journey(browser, width) {
  const ui = await open(browser, { width });
  const { app, page, net, site } = ui;
  const nav = page.locator("#lw-route-publish");
  try {
    await page.goto(studio + "/");
    await page.locator("#lw-landing-my-websites").waitFor();
    assert.equal(await nav.isDisabled(), true, "nothing to publish until a website is open");
    await ui.openProject();
    assert.equal(await page.locator("#reviewButton").innerText(), "Review & publish");
    assert.equal(await page.locator("#liveState").isVisible(), false);
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Publishing\s+isn.t available/,
      "nothing says publishing is off while it is on",
    );

    // First publish: private until confirmed at the public address.
    await ui.toPublish();
    await ui.sees("Private draft");
    assert.equal(await nav.getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#lw-route-editor").isEnabled(), true);
    await ui.shot("studio-1-draft");
    await page.locator(".lwp").getByLabel("Website name").fill("corner-cafe");
    await ui.confirm("Publish website");
    await ui.sees("Publishing…");
    assert.equal(await page.locator(".lwp-panel").isVisible(), false, "no link before it is live");
    assert.equal(await app.visit(ui.url("corner-cafe")), 404);
    await app.tick();
    await ui.sees("Website published");
    assert.match(await app.visit(ui.url("corner-cafe")), /<h1>One<\/h1>/);
    assert.equal(net.changes[0].revisionId, site.rev, "exactly the confirmed saved version");
    await ui.shot("studio-2-live");

    // Editing and saving stay private; only Update changes the public page.
    await ui.button("Back to editor").click();
    await ui.edit(PAGE("Two"));
    await ui.toPublish();
    await ui.sees("You have changes that aren’t saved.");
    assert.equal(await ui.button("Update website").isDisabled(), true);
    await ui.button("Save private draft").click();
    await ui.sees("Live · Unpublished changes");
    assert.match(await app.visit(ui.url("corner-cafe")), /<h1>One<\/h1>/);
    await ui.shot("studio-3-saved");
    await ui.confirm("Update website");
    await ui.sees("Updating…");
    await app.tick();
    await ui.sees("Website updated");
    assert.match(await app.visit(ui.url("corner-cafe")), /<h1>Two<\/h1>/);
    const saved = app.sql.prepare("SELECT revision_id r FROM workspace_projects").get().r;
    assert.equal(net.changes[1].revisionId, saved);
    assert.notEqual(saved, site.rev);

    // Another tab for a moment: Studio reopens the website and returns here.
    for (const state of ["hidden", "visible"])
      await page.evaluate((value) => {
        Object.defineProperty(globalThis.document, "visibilityState", {
          configurable: true,
          get: () => value,
        });
        globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
      }, state);
    await ui.button("Unpublish").waitFor();
    assert.equal(await page.locator("#editor").isVisible(), false);

    // A lost reply to Unpublish, then a reload: the server's record decides.
    net.drop = true;
    await ui.confirm("Unpublish");
    await ui.sees("We couldn’t confirm your last request.");
    net.drop = false;
    await ui.openProject();
    await ui.toPublish();
    await ui.sees("Unpublishing…");
    assert.match(await app.visit(ui.url("corner-cafe")), /<h1>Two<\/h1>/);
    await app.tick();
    await ui.sees("Your website is no longer public.");
    assert.equal(await app.visit(ui.url("corner-cafe")), 404);
    assert.equal(net.changes.length, 3, "one request per decision");
    await ui.shot("studio-4-unpublished");

    // Signed out elsewhere: nothing of the website stays on screen.
    net.session = 0;
    await ui.button("Preview website").click();
    await ui.sees("Sign in again to continue.");
    assert.deepEqual([net.errors, net.outside], [[], []]);
  } catch (e) {
    await ui.shot("fail");
    console.log(width, net);
    throw e;
  }
  await ui.context.close();
}

// Without the server's switch, Studio is as it was.
async function off(browser) {
  const ui = await open(browser, { width: 1440, publishing: false });
  const { page, net, site } = ui;
  await ui.openProject();
  assert.equal(await page.locator("#lw-route-publish").isDisabled(), true);
  assert.equal(await page.locator("#reviewButton").isDisabled(), true);
  assert.match(await page.locator("#reviewButton").innerText(), /isn't available yet/);
  assert.equal(await page.locator(".lwp").count(), 0);
  const status = await page.evaluate(
    async (id) => (await fetch(`/api/projects/${id}/publication`)).status,
    site.id,
  );
  assert.equal(status, 404);
  assert.deepEqual([net.errors, net.outside], [[], []]);
  await ui.context.close();
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  await Promise.all([
    journey(browser, 1440),
    journey(browser, 390),
    firstSave(browser, 1440, false),
    firstSave(browser, 390, false),
    firstSave(browser, 390, true),
    off(browser),
  ]);
  console.log(
    "PASS: publishing inside Studio in Chromium at 1440 and 390 px — saving a new website first, first publish, private Save, update, tab switch, lost reply, unpublish, signed out and switched off, each checked against the public address",
  );
} finally {
  await browser.close();
  for (const f of cleanup) f();
}
