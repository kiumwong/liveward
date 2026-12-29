// Real Chromium check of the Review & publish screen (#62) against the real
// request handlers, schedule and page builder, with local databases and a fake
// Cloudflare. Every address is intercepted; nothing leaves this machine.
// Usage: node scripts/browser-publish-screen.mjs [screenshot directory]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { publicationApp, studio } from "../tests/fixtures/publication-app.mjs";
import { ORIGIN } from "../tests/fixtures/static-cloud.mjs";

const shots = process.argv[2];
const cleanup = [];
const LONG =
  "The Very Long Named Neighbourhood Bakery, Café & <Catering> Company of Upper Riverside";
const PAGE = (text) =>
  `<html><head><title>x</title></head><body><h1>${text}</h1><p>Line one<br>Tom &amp; "Ana"</p></body></html>`;
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' about:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Publish</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/publish-screen.css"></head><body style="margin:0;background:#f6f8f5"><main id="root"></main><script type="module" src="/harness.js"></script></body></html>`;
const SCRIPT = `
import { createPublishClient } from "/publish-client.mjs";
import { mountPublishScreen } from "/publish-screen.mjs";
const setup = await (await fetch("/setup.json")).json();
const state = (window.state = { saved: setup.saved, ref: setup.ref, clock: 0, lost: 0 });
const timers = [];
window.advance = async (ms) => { state.clock += ms; const due = timers.splice(0); for (const f of due) f(); await window.screen_.refresh(); };
window.pending = () => timers.length;
window.screen_ = mountPublishScreen({
  root: document.getElementById("root"),
  client: createPublishClient({
    fetch: (...a) => fetch(...a),
    capture: () => { const ref = state.ref; return ref && { accountRef: ref, isCurrent: () => state.ref === ref }; },
  }),
  projectId: setup.id,
  title: setup.title,
  getSaved: () => state.saved,
  onSave: async () => { state.saved = { ...state.saved, unsaved: false }; },
  onBack: () => { state.back = true; },
  onUpgrade: setup.upgrade && (() => { state.plans = true; }),
  onSessionLost: () => { state.lost++; },
  now: () => state.clock,
  setTimer: (f) => { timers.push(f); return f; },
  clearTimer: (f) => { const i = timers.indexOf(f); if (i >= 0) timers.splice(i, 1); },
});
await window.screen_.ready;
document.body.dataset.ready = "1";
`;

async function open(browser, { width, title = "Sunrise Bakery", app, project, ref, upgrade }) {
  app ??= await publicationApp({ after: (f) => cleanup.push(f) });
  project ??= app.project(app.a, PAGE("One"));
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: shots ? 2 : 1,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const net = { session: 1, drop: null, changes: [], errors: [], outside: [] };
  page.on("console", (m) => {
    // The refused name below answers 422, which Chromium logs.
    if (m.type() === "error" && !m.text().includes("status of 422")) net.errors.push(m.text());
  });
  page.on("pageerror", (e) => net.errors.push(String(e)));
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN) {
      const body = await app.visit(url.href);
      return route.fulfill(
        typeof body === "string"
          ? { status: 200, contentType: "text/html", body }
          : { status: body, body: "Not found" },
      );
    }
    if (url.origin !== studio) {
      net.outside.push(url.href);
      return route.abort();
    }
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        headers: { "Content-Security-Policy": CSP },
        body: HARNESS,
      });
    if (url.pathname === "/harness.js")
      return route.fulfill({ contentType: "text/javascript", body: SCRIPT });
    if (url.pathname === "/setup.json")
      return route.fulfill({
        json: {
          id: project.id,
          title,
          upgrade,
          ref: ref ?? app.refs[1],
          saved: net.saved ?? { revisionId: project.rev, unsaved: false },
        },
      });
    if (url.pathname.startsWith("/api/")) {
      const change = request.method() === "POST" && url.pathname.endsWith("/publication");
      if (change) net.changes.push(request.postDataJSON());
      if (change && net.drop === "before") return route.abort();
      const headers = new Headers(await request.allHeaders());
      headers.set("Cookie", net.session ? app.cookie(net.session) : "");
      const res = await app.handle(
        new Request(url, {
          method: request.method(),
          headers,
          body: request.postData() ?? undefined,
        }),
      );
      if (change && net.drop === "after") return route.abort();
      return route.fulfill({
        status: res.status,
        contentType: "application/json",
        body: await res.text(),
      });
    }
    const file = await readFile(new URL("../public" + url.pathname, import.meta.url));
    return route.fulfill({
      contentType: url.pathname.endsWith(".css") ? "text/css" : "text/javascript",
      body: file,
    });
  });
  const ui = {
    app,
    project,
    page,
    net,
    context,
    load: async () => {
      await page.goto(studio + "/");
      await page.waitForSelector("body[data-ready]");
    },
    button: (name) => page.getByRole("button", { name, exact: true }),
    dialog: (name) => page.locator("dialog.lwp-dialog").getByRole("button", { name, exact: true }),
    text: () => page.locator(".lwp").innerText(),
    async sees(...parts) {
      for (const part of parts)
        await page.locator(".lwp").getByText(part, { exact: false }).first().waitFor();
    },
    // Runs the server's schedule, then the page's next check.
    async settle(times = 2) {
      for (let i = 0; i < times; i++) await app.tick();
      await page.evaluate(() => globalThis.advance(5000));
    },
    async shot(name) {
      if (shots) await page.screenshot({ path: join(shots, `${name}-${width}.png`) });
      const wide = await page.evaluate(
        () =>
          globalThis.document.documentElement.scrollWidth -
          globalThis.document.documentElement.clientWidth,
      );
      assert.equal(wide, 0, name + " has no sideways scrolling at " + width);
    },
    async publish(name = "Publish website") {
      await ui.button(name).click();
      await ui.dialog(name).click();
    },
  };
  await ui.load();
  return ui;
}

async function journey(browser, width) {
  const ui = await open(browser, { width });
  const { page, net, app, project } = ui;
  await ui.sees("Private draft", "Its address can’t be changed later.");
  assert.equal(await page.getByLabel("Website name").inputValue(), "sunrise-bakery");
  assert.equal(await page.locator(".lwp-panel").isVisible(), false);
  await ui.shot("1-draft");

  // Invalid and refused names.
  await page.getByLabel("Website name").fill("bad_name");
  assert.equal(await ui.button("Publish website").isDisabled(), true);
  await ui.sees("Use 3 to 63 lowercase letters");
  await page.getByLabel("Website name").fill("www");
  await ui.publish();
  await ui.sees("That name isn’t available.");
  await page.getByLabel("Website name").fill("Sunrise-Cafe");

  // Cancel sends nothing and returns focus.
  const before = net.changes.length;
  await ui.button("Publish website").click();
  await ui.sees("Publish Sunrise Bakery?", ORIGIN + "/sunrise-cafe/");
  await ui.shot("2-confirm");
  await ui.button("Preview this version").click();
  await page.frameLocator(".lwp-viewer iframe").getByText("Made with Liveward").waitFor();
  await ui.shot("3-preview");
  await ui.button("Close").click();
  await page.keyboard.press("Escape");
  assert.equal(net.changes.length, before);
  assert.equal(
    await page.evaluate(() => globalThis.document.activeElement.textContent),
    "Publish website",
    "focus returns to the button",
  );

  // Double activation sends one request.
  await ui.button("Publish website").click();
  await ui.dialog("Publish website").evaluate((b) => (b.click(), b.click()));
  await ui.sees("Publishing…");
  assert.equal(net.changes.length, before + 1);
  assert.equal(await page.locator(".lwp-panel").isVisible(), false, "not called published yet");
  assert.equal(await app.visit(ORIGIN + "/sunrise-cafe/"), 404);
  await ui.shot("4-publishing");
  await page.evaluate(() => globalThis.advance(5 * 60 * 1000));
  await ui.sees("taking longer than usual");
  await ui.settle();
  await ui.sees("Website published");
  assert.equal(
    await page.evaluate(() => globalThis.document.activeElement.className.includes("lwp-panel")),
    true,
  );
  await ui.shot("5-live");

  await ui.button("Copy link").click();
  await ui.sees("Link copied.");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    ORIGIN + "/sunrise-cafe/",
  );
  const [visitor] = await Promise.all([
    ui.context.waitForEvent("page"),
    page.getByRole("link", { name: "Open site" }).click(),
  ]);
  await visitor.getByRole("heading", { name: "One" }).waitFor();
  await visitor.close();
  assert.equal(await ui.button("Update website").isDisabled(), true, "nothing new to publish");

  // Unsaved edits can't be published; a newer saved version can.
  const rev = app.revision(project.id, app.a, PAGE("Two"));
  await page.evaluate((r) => {
    globalThis.state.saved = { revisionId: r, unsaved: true };
    globalThis.screen_.draftChanged();
  }, rev);
  assert.equal(await ui.button("Update website").isDisabled(), true);
  await ui.button("Save private draft").click();
  await ui.sees("Live · Unpublished changes");
  await ui.shot("6-newer-draft");
  await ui.publish("Update website");
  await ui.sees("Updating…", "Visitors may see the previous version");
  assert.match(await app.visit(ORIGIN + "/sunrise-cafe/"), /One/);
  await ui.shot("7-updating");
  await ui.settle();
  await ui.sees("Website updated");
  assert.match(await app.visit(ORIGIN + "/sunrise-cafe/"), /Two/);

  await ui.button("Unpublish").click();
  await ui.shot("8-unpublish");
  await ui.dialog("Unpublish").click();
  await ui.sees("Unpublishing…", "may still open");
  await ui.shot("9-removing");
  await ui.settle();
  await ui.sees("Unpublished", "Your private draft is still here.");
  assert.equal(await page.locator(".lwp-panel").isVisible(), false);
  assert.equal(await app.visit(ORIGIN + "/sunrise-cafe/"), 404);
  assert.equal(await page.getByLabel("Website name").evaluate((i) => i.readOnly), true);
  assert.equal(await page.evaluate(() => globalThis.pending()), 0, "stops checking when settled");
  await ui.button("Back to editor").click();
  assert.equal(await page.evaluate(() => globalThis.state.back), true);
  assert.deepEqual(net.outside, []);
  assert.deepEqual(net.errors, []);
  await ui.context.close();
}

async function lostReplies(browser) {
  const ui = await open(browser, { width: 390 });
  const { page, net, app, project } = ui;
  // Accepted, but the reply is lost and the page is reloaded.
  net.drop = "after";
  await ui.publish();
  await ui.sees("We couldn’t confirm your last request.");
  assert.doesNotMatch(await ui.text(), /Private draft\n/, "not called private while unknown");
  assert.equal(await ui.button("Publish website").isDisabled(), true);
  await ui.shot("10-unconfirmed");
  net.drop = null;
  await ui.load();
  await ui.sees("Publishing…");
  await ui.settle();
  await ui.sees("Website published");
  assert.equal(net.changes.length, 1);

  // Never arrived: say so, and send the same operation again.
  const rev = app.revision(project.id, app.a, PAGE("Two"));
  net.saved = { revisionId: rev, unsaved: false };
  await ui.load();
  net.drop = "before";
  await ui.publish("Update website");
  await ui.sees("We couldn’t confirm");
  net.drop = null;
  await page.evaluate(() => globalThis.advance(3000));
  await ui.sees("didn’t reach us, so nothing changed");
  await ui.shot("11-not-received");
  await ui.button("Try again").click();
  await ui.sees("Updating…");
  assert.equal(net.changes[1].operationId, net.changes[2].operationId);
  assert.equal(app.sql.prepare("SELECT COUNT(*) n FROM publication_ops").get().n, 2);
  await ui.settle();
  await ui.sees("Website updated");

  // Another tab changed it: refresh and ask again, without overwriting.
  app.sql.exec("UPDATE publications SET epoch = 3, confirmed_epoch = 3, served_epoch = 3");
  await ui.button("Unpublish").click();
  await ui.dialog("Unpublish").click();
  await ui.sees("changed somewhere else");
  assert.equal(await ui.button("Unpublish").isEnabled(), true);

  // The session ends: nothing of the website stays on the page.
  net.session = 0;
  await page.evaluate(() => globalThis.screen_.refresh());
  await ui.sees("Sign in again to continue.");
  assert.equal(await page.locator(".lwp-panel").isVisible(), false);
  assert.equal(await page.evaluate(() => globalThis.state.lost), 1);
  assert.doesNotMatch(await ui.text(), /sunrise-bakery/);
  await ui.context.close();
}

async function limits(browser) {
  const app = await publicationApp({ after: (f) => cleanup.push(f) });
  const live = await open(browser, { width: 390, app });
  await live.publish();
  await live.settle();
  // The Free plan's one site is used: said up front, and the live one still updates and unpublishes.
  const second = await open(browser, {
    width: 390,
    app,
    title: LONG,
    project: app.project(app.a, PAGE("Second")),
  });
  await second.sees("Your plan includes 1 live website.", LONG);
  assert.equal(await second.button("Publish website").isDisabled(), true);
  assert.equal(await second.button("Preview website").isEnabled(), true);
  await second.shot("12-limit");
  assert.equal(await second.button("See plans").count(), 0, "no upgrade offered without one");
  // Where plans can be upgraded, the message says so and leads there.
  const third = await open(browser, {
    width: 390,
    app,
    project: app.project(app.a, PAGE("Third")),
    upgrade: true,
  });
  await third.sees("Unpublish another website or upgrade your plan to publish this one.");
  await third.button("See plans").click();
  assert.equal(await third.page.evaluate(() => globalThis.state.plans), true);
  await third.shot("13-limit-upgrade");
  assert.equal(await live.button("See plans").count(), 0);
  assert.equal(await live.button("Unpublish").isEnabled(), true);
  // Another account sees nothing of this project.
  const other = await open(browser, {
    width: 1440,
    app,
    project: live.project,
    ref: app.refs[2],
  });
  other.net.session = 2;
  await other.page.evaluate(() => globalThis.screen_.refresh());
  assert.doesNotMatch(await other.text(), /sunrise-bakery\//);
  for (const ui of [live, second, third, other]) await ui.context.close();
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "google-chrome",
  // Speculative connections skip interception, so names never resolve either.
  args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  await Promise.all([
    journey(browser, 1440),
    journey(browser, 390),
    lostReplies(browser),
    limits(browser),
  ]);
  console.log(
    "PASS: publish screen in Chromium at 1440 and 390 px — review, publish, update, unpublish, lost replies, reload, stale tab, session end and plan limit, each checked against the public address",
  );
} finally {
  await browser.close();
  for (const f of cleanup) f();
}
