// Real Chromium acceptance of publishing inside Studio (#62): the actual page,
// join entry, workspace runtime, private Save and publish screen, over the
// local workspace router, the publishing schedule and a fake Cloudflare.
// Synthetic accounts and addresses only; nothing leaves this machine.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { storeReply } from "../src/form-reply.mjs";
import { formIdFor } from "../src/site-forms.mjs";
import worker from "../src/worker.mjs";
import { publicationApp, studio } from "../tests/fixtures/publication-app.mjs";
import { d1 } from "../tests/fixtures/static-cloud.mjs";

const shots = process.argv[2];
const ORIGIN = "https://liveward-sites.example.workers.dev";
const cleanup = [];
const PAGE = (text) =>
  `<!doctype html><html lang="en"><head><title>Cafe</title></head><body><h1>${text}</h1><p>Line one<br>Tom &amp; "Ana"</p></body></html>`;
const type = (path) =>
  path.endsWith(".css") ? "text/css" : /\.m?js$/.test(path) ? "text/javascript" : "text/html";

async function open(browser, { width, publishing = true, project = true, forms = false, html }) {
  const app = await publicationApp({ after: (f) => cleanup.push(f) }, { forms });
  const site = project && app.project(app.a, html ?? PAGE("One"));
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
    if (net.slow && request.method() === "GET" && url.pathname.endsWith("/replies"))
      await new Promise((done) => setTimeout(done, 500));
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
      const openDraft = list.getByRole("button", { name: `Edit website: ${title}`, exact: true });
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
    const openWebsite = list.getByRole("button", { name: "Continue idea: Cafe", exact: true });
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
      () => !globalThis.globalThis.document.getElementById("lw-route-publish").disabled,
    );
    const save = page.locator("#editorSaveButton");
    const main = () => page.locator(".editor-head .primary").innerText();
    assert.deepEqual([await save.innerText(), await main()], ["Save", "Save"]);
    if (width === 390 && !lostReply) {
      // #305: the phone photo sheet is modal only on explicit intent. In
      // the unified inspector it must not auto-open inside the collapsed
      // Components group and inert Save/Publish before anyone taps it.
      const sheetState = () =>
        page.evaluate(() => ({
          backdrop: !globalThis.document.getElementById("lwPhotoSheetBackdrop").hidden,
          overflow: globalThis.document.body.style.overflow,
          publishInert: Boolean(
            globalThis.document.getElementById("lw-route-publish").closest("[inert]"),
          ),
          saveInert: Boolean(
            globalThis.document.getElementById("editorSaveButton").closest("[inert]"),
          ),
          modal: globalThis.document.getElementById("lwPhotoEditor").getAttribute("aria-modal"),
        }));
      const released = {
        backdrop: false,
        overflow: "",
        publishInert: false,
        saveInert: false,
        modal: null,
      };
      assert.deepEqual(await sheetState(), released, "photo sheet starts released at 390");
      await nav.click({ trial: true });
      await save.click({ trial: true });
      const components = page.locator('[data-inspector-group="components"]');
      await components.locator("> summary").click();
      const openSheet = page.locator("#lwPhotoSheetOpen");
      await openSheet.waitFor({ state: "visible" });
      assert.deepEqual(await sheetState(), released, "expanding Components opens no modal");
      await openSheet.click();
      assert.deepEqual(
        await sheetState(),
        { backdrop: true, overflow: "hidden", publishInert: true, saveInert: true, modal: "true" },
        "explicit tap opens the modal sheet",
      );
      // Closing the ancestor disclosure (even programmatically, as a
      // stage/inspector re-sync can) releases everything, and reopening
      // Components does not resurrect the modal.
      await components.evaluate((el) => {
        el.open = false;
      });
      await page.waitForFunction(
        () => !globalThis.document.getElementById("lw-route-publish").closest("[inert]"),
      );
      assert.deepEqual(await sheetState(), released, "closing Components releases the sheet");
      await components.locator("> summary").click();
      await openSheet.waitFor({ state: "visible" });
      assert.deepEqual(await sheetState(), released, "reopening Components stays released");
      await nav.click({ trial: true });
      // Intentional open, then a stage switch away and back: released on
      // the switch and still released on return; Save/Publish reachable.
      await openSheet.click();
      assert.equal((await sheetState()).modal, "true", "sheet reopens on explicit tap");
      await page.evaluate(() => globalThis.document.getElementById("lw-route-create").click());
      await page.waitForFunction(() => globalThis.document.getElementById("editor").hidden);
      assert.deepEqual(await sheetState(), released, "stage switch releases the sheet");
      await page.evaluate(() => {
        const route = globalThis.document.getElementById("lw-route-editor");
        (route.disabled ? globalThis.document.getElementById("flowCustomize") : route).click();
      });
      await page.locator("#editor").waitFor({ state: "visible" });
      assert.deepEqual(await sheetState(), released, "returning to Editor stays released");
      await nav.click({ trial: true });
      await save.click({ trial: true });
      // Close path: open intentionally, close with its Close button, and
      // Save/Publish are reachable again.
      if (!(await components.evaluate((el) => el.open)))
        await components.locator("> summary").click();
      await openSheet.waitFor({ state: "visible" });
      await openSheet.click();
      assert.equal((await sheetState()).modal, "true", "sheet opens again on explicit tap");
      await page.locator("#lwPhotoSheetClose").click();
      assert.deepEqual(await sheetState(), released, "Close releases the sheet");
      await nav.click({ trial: true });
      await save.click({ trial: true });
      await components.evaluate((el) => {
        el.open = false;
      });
    }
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

// Turning the form on, reading what visitors sent, and turning it off again.
async function formReplies(browser, width) {
  const several = width < 760; // the phone's page has a second form
  const ui = await open(browser, {
    width,
    forms: true,
    html: PAGE("Ana and Tom").replace(
      "</body>",
      "<form><label>Name <input></label><button>Send RSVP</button></form>".repeat(several ? 2 : 1) +
        "</body>",
    ),
  });
  const { app, page, net, site } = ui;
  const formId = await formIdFor(site.id);
  const evil = '<img src=x onerror="window.ran=1">';
  const add = (n, name, note = "") =>
    storeReply(d1(app.replies), {
      id: n.toString(16).padStart(32, "0"),
      formId,
      no: 1,
      answers: [
        ["Your name", name],
        ["Email", `guest${n}@example.com`],
        ["Will you come?", n % 2 ? "Yes, of course" : "Sorry, no"],
        ["Message", note],
      ],
      now: Date.now() - (40 - n) * 3600000,
    });
  const reply = (name) => page.locator(".lwp-replies > li", { hasText: name });
  const visit = () => app.visit(ui.url("ana-and-tom"));
  const fits = async () =>
    assert.equal(
      await page.evaluate(
        () =>
          globalThis.document.documentElement.scrollWidth -
          globalThis.document.documentElement.clientWidth,
      ),
      0,
      "no sideways scrolling at " + width,
    );
  try {
    await ui.openProject();
    await ui.toPublish();
    await ui.sees("Private draft");
    await ui.sees("Not published");
    await ui.sees("Your draft has a form.");
    await page.locator(".lwp").getByLabel("Website name").fill("ana-and-tom");
    // The choice comes first. It needs an address visitors can write to and the
    // owner's agreement, and the card opens the same question.
    await ui.button("Form settings").click();
    await ui.sees("Turn on your form?");
    await ui.button("Close form settings").click();
    await ui.button("Publish website").click();
    await ui.sees("Turn on your form?");
    const contact = page.getByLabel("Contact email shown next to the form");
    const turnOn = ui.dialog("Turn on form");
    assert.equal(await contact.inputValue(), "", "no address is filled in for the owner");
    assert.equal(
      await page.getByText("Only one form can be turned on per website.").count(),
      several ? 1 : 0,
    );
    await ui.shot("forms-0-question");
    await page.getByRole("checkbox").check();
    assert.equal(await turnOn.isDisabled(), true);
    await contact.fill("ana");
    await contact.blur();
    await ui.sees("Enter an email address");
    assert.equal(await turnOn.isDisabled(), true);
    await contact.fill("ana@example.com");
    assert.equal(await turnOn.isDisabled(), false);
    await page.getByRole("checkbox").uncheck();
    assert.equal(await turnOn.isDisabled(), true, "nothing turns on without the agreement");
    await page.getByRole("checkbox").check();
    await ui.shot("forms-1-choice");
    await ui.dialog("Turn on form").click();
    await ui.sees("Your form will be on. Visitors see ana@example.com next to it.");
    await ui.shot("forms-2-confirm");
    assert.equal(net.changes.length, 0, "nothing is sent before the last question");
    await ui.dialog("Publish website").click();
    await ui.sees("Publishing…");
    await app.tick();
    await ui.sees("Website published");
    assert.match(await visit(), /<form data-liveward-form-id/);
    await ui.sees("No replies yet.");
    await ui.sees("Taking replies");

    for (let n = 1; n <= 28; n++) await add(n, n === 3 ? evil : "Guest " + n);
    await add(29, "Priya Shah", "Can’t wait!\nIs there parking near the hall?");
    await ui.button("Back to editor").click();
    await ui.toPublish();
    await ui.sees("29 new · 29 replies in all.");
    await page.locator(".lwp-side").scrollIntoViewIfNeeded();
    await ui.shot("forms-3-publish-page");
    await ui.button("Read replies").click();
    await ui.sees("29 replies");
    await fits();
    await ui.shot("forms-4-replies");
    assert.equal(await page.locator(".lwp-replies > li").count(), 25);
    await ui.button("Show older replies").click();
    await reply("guest1@example.com").waitFor();
    assert.equal(await page.locator(".lwp-replies > li").count(), 29);
    assert.equal(await reply(evil).count(), 1, "an answer is only ever text");
    assert.equal(await page.evaluate(() => globalThis.ran), undefined);

    const [file] = await Promise.all([
      page.waitForEvent("download"),
      ui.button("Download spreadsheet").click(),
    ]);
    assert.equal(file.suggestedFilename(), "Cafe replies.csv");
    const csv = await readFile(await file.path(), "utf8");
    assert.equal(csv.match(/@example\.com/g).length, 29);

    await reply("guest28@example.com").getByRole("button").click();
    await ui.shot("forms-5-delete");
    await ui.dialog("Delete").click();
    await ui.sees("28 replies");
    assert.equal(await reply("guest28@example.com").count(), 0);
    await ui.button("Stop taking replies").click();
    await ui.sees("nobody can send it");
    assert.equal(await add(30, "Late"), "none");
    await ui.button("Take replies again").click();
    await ui.button("Stop taking replies").waitFor();

    // Another tab for a moment, and back to the same replies.
    for (const state of ["hidden", "visible"])
      await page.evaluate((value) => {
        Object.defineProperty(globalThis.document, "visibilityState", {
          configurable: true,
          get: () => value,
        });
        globalThis.document.dispatchEvent(new globalThis.Event("visibilitychange"));
      }, state);
    await ui.sees("28 replies");
    assert.equal(await page.locator(".lwp-new").count(), 0, "new only until they were shown");
    await add(31, "Just in time");
    await ui.button("Delete all").click();
    net.slow = true;
    await ui.dialog("Delete all").click();
    await ui.sees("1 reply");
    assert.equal(await page.locator(".lwp-replies > li").count(), 0, "deleted replies are gone");
    // One that was never shown is kept.
    await reply("Just in time").waitFor();
    net.slow = false;
    // Every reply on screen was deleted while another arrived: show it first.
    await add(32, "Even later");
    await reply("Just in time").getByRole("button").click();
    await ui.dialog("Delete").click();
    await ui.button("Show new replies").click();
    await reply("Even later").waitFor();

    // Off again without another edit, then the replies' last date.
    await ui.button("Back to publish").click();
    await ui.button("Form settings").click();
    assert.equal(
      await page.getByLabel("Contact email shown next to the form").inputValue(),
      "ana@example.com",
    );
    await ui.dialog("Leave it off").click();
    await ui.sees("The replies you have are deleted after 30 days.");
    await ui.dialog("Update website").click();
    await ui.sees("Updating…");
    await app.tick();
    await ui.sees("Website updated");
    assert.doesNotMatch(await visit(), /<form/);
    await ui.sees("The form is offline.");
    await ui.sees("Offline");
    await ui.button("Form settings").waitFor();

    await ui.button("Read replies").click();
    await ui.sees("deleted 30 days after it stopped");
    net.session = 0;
    await ui.button("Download spreadsheet").click();
    await ui.sees("Sign in again to continue.");
    assert.equal(await page.locator(".lwp-replies > li").count(), 0);
    assert.deepEqual([net.errors, net.outside], [[], []]);
  } catch (e) {
    await ui.shot("fail-forms");
    console.log(width, net);
    throw e;
  }
  await ui.context.close();
}

// V8 dashboard: one bounded list, combined search and status, DOM order
// mirrors sort, then exact reopen. Synthetic SQL is fixture setup only.
async function dashboard(browser, width) {
  const ui = await open(browser, { width, project: false });
  const { app, page, net } = ui;
  const seed = (name, html, updated) => {
    const p = app.project(app.a, html);
    app.sql
      .prepare(
        "UPDATE workspace_projects SET title=?,revision_id=?,draft_version=1,updated_at=? WHERE id=?",
      )
      .run(name, p.rev, updated, p.id);
    return p;
  };
  const z = seed("Zulu published", PAGE("Published"), 100);
  const a = seed("Alpha private", PAGE("Private"), 200);
  seed("Middle private", PAGE("Draft"), 300);
  // Make the recorded recent order distinct from the alphabetical order.
  app.sql
    .prepare(
      `INSERT INTO publications
    (project_id,site_id,epoch,desired_revision,confirmed_epoch,confirmed_revision,confirmed_state,served_epoch,served_revision,served_state,served_at)
    VALUES(?, 'zulu-published',1,?,1,?,'live',1,?,'live',?)`,
    )
    .run(z.id, z.rev, z.rev, z.rev, Date.now());
  await page.goto(studio + "/");
  await page.locator("#lw-landing-my-websites").click();
  const rows = page.locator("#workspaceProjectList .lw-v8-project-row");
  await rows.nth(2).waitFor();
  const texts = () =>
    page.locator("#workspaceProjectList .lw-v8-project-row:visible h2").allTextContents();
  const filter = page.getByLabel("Filter by status");
  const sort = page.getByLabel("Sort websites");
  const search = page.getByLabel("Search websites");
  assert.equal(await rows.count(), 3);
  const reads = net.paths.filter((p) => p === "GET /api/projects").length;
  await sort.selectOption("az");
  assert.deepEqual(await texts(), ["Alpha private", "Middle private", "Zulu published"]);
  await filter.selectOption("published");
  assert.deepEqual(await texts(), ["Zulu published"]);
  await search.fill("alpha");
  await page.getByRole("heading", { name: "No matching websites" }).waitFor();
  await page.getByRole("button", { name: "Clear filters" }).click();
  assert.equal((await texts()).length, 3);
  await filter.selectOption("private");
  assert.deepEqual((await texts()).sort(), ["Alpha private", "Middle private"]);
  await filter.selectOption("");
  await sort.selectOption("az");
  assert.equal(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
    ),
    false,
  );
  assert.equal(
    net.paths.filter((p) => p === "GET /api/projects").length,
    reads,
    "filter and sort do not refetch projects",
  );
  await ui.shot("dashboard-v8");
  await page.getByRole("button", { name: "Edit website: Alpha private" }).click();
  await page.locator("#editor").waitFor();
  assert.equal(await page.locator("#workspaceProjectList").isVisible(), false);
  assert.ok(net.paths.includes("GET /api/projects/" + a.id));
  await page.locator("#lw-landing-my-websites").click();
  await page.getByRole("button", { name: "Review & publish: Alpha private", exact: true }).click();
  await page.locator("#reviewStage").waitFor({ state: "visible" });
  // The review stage becomes visible before the publish screen mounts and
  // issues its publication-status read, and that read is recorded by the
  // route handler in this process, so stage visibility alone does not
  // prove the read happened yet. Wait for the exact read, and for the
  // settled status it produces, then assert both: the read must still
  // happen, within the same bound as the other waits in this journey.
  const publicationRead = "GET /api/projects/" + a.id + "/publication";
  const readDeadline = Date.now() + 8000;
  while (!net.paths.includes(publicationRead) && Date.now() < readDeadline)
    await new Promise((done) => setTimeout(done, 25));
  assert.ok(
    net.paths.includes(publicationRead),
    "dashboard review reads publication status: " + net.paths.join(", "),
  );
  await page
    .locator(".lwp")
    .getByText("Private draft", { exact: true })
    .first()
    .waitFor({ timeout: 8000 });
  assert.equal(net.changes.length, 0, "dashboard review never publishes");
  assert.deepEqual([net.errors, net.outside], [[], []]);
  await ui.context.close();
  console.log("PASS V8 My Websites dashboard at " + width + "px");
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
  if (process.env.LW_DASHBOARD_ONLY === "1") {
    await dashboard(browser, 1440);
    await dashboard(browser, 390);
  } else {
    await Promise.all([
      journey(browser, 1440),
      journey(browser, 390),
      firstSave(browser, 1440, false),
      firstSave(browser, 390, false),
      firstSave(browser, 390, true),
      formReplies(browser, 1440),
      formReplies(browser, 390),
      off(browser),
    ]);
    await dashboard(browser, 1440);
    await dashboard(browser, 390);
    console.log(
      "PASS: publishing inside Studio in Chromium at 1440 and 390 px — saving a new website first, first publish, private Save, update, tab switch, lost reply, unpublish, signed out, form replies and switched off, each checked against the public address",
    );
  }
} finally {
  await browser.close();
  for (const f of cleanup) f();
}
