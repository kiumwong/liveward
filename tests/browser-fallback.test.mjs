import test from "node:test";
import assert from "node:assert/strict";
import { inspectInspirationLink, needsBrowser, robotsAllows } from "../src/references.mjs";
import { DAILY_BROWSER_RENDERS } from "../src/generation.mjs";
import { browserFallback, reserveBrowserRender } from "../src/worker.mjs";

const source = "https://design.example.com/menu";
const html = (body, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
function provider(respond) {
  const calls = [];
  const fetcher = (url, options) => {
    calls.push(url);
    if (url.startsWith("https://cloudflare-dns.com/"))
      return Response.json({
        Status: 0,
        Answer:
          new URL(url).searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [],
      });
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return respond(url, options);
  };
  fetcher.calls = calls;
  return fetcher;
}
const rendered =
  "<html><head><title>Bistro</title></head><body><header><nav></nav></header>" +
  '<section class="hero"><h1>Brand Name</h1><img src="/a.jpg"></section>' +
  '<section id="menu"><h2>Menu</h2><ul><li>Toast $8</li><li>Eggs $12</li><li>Tea $3</li><li>Pie $5</li></ul></section>' +
  "<footer><p>Contact</p></footer></body></html>";
const shell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';

test("needsBrowser spots script-only shells, not real pages", () => {
  assert.equal(needsBrowser(shell), true);
  assert.equal(needsBrowser(rendered), false);
  assert.equal(needsBrowser("<html><body><div id=root></div></body></html>"), false);
  assert.equal(needsBrowser(rendered.replace("</body>", "<script></script></body>")), false);
});

test("robotsAllows honours the longest matching rule for * or Liveward", () => {
  assert.equal(robotsAllows("User-agent: *\nDisallow: /", "/menu"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /admin", "/menu"), true);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /\nAllow: /menu", "/menu"), true);
  assert.equal(robotsAllows("User-agent: Googlebot\nDisallow: /", "/menu"), true);
  assert.equal(robotsAllows("User-agent: Liveward\nDisallow: /menu", "/menu"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow:", "/menu"), true);
  assert.equal(robotsAllows(undefined, "/menu"), true);
});

test("without the fallback, a 403 still fails exactly as before", async () => {
  await assert.rejects(
    inspectInspirationLink(
      source,
      provider(() => html("", 403)),
    ),
    (e) => e.code === "access_blocked" && e.status === 422,
  );
});

test("a 403 falls back to the rendered page, analysed as untrusted HTML", async () => {
  let renderedUrl, flagged, projection;
  const evidence = await inspectInspirationLink(
    source,
    provider(() => html("", 403)),
    () => {},
    () => {},
    (reason) => (projection = reason),
    {
      render: async (url) => ((renderedUrl = url), rendered),
      onRendered: () => (flagged = true),
    },
  );
  assert.equal(renderedUrl, source);
  assert.equal(flagged, true);
  assert.equal(projection, "rendered-source");
  assert.ok(evidence.observations.features.some((f) => f.pattern === "menu"));
  assert.doesNotMatch(JSON.stringify(evidence.observations), /Brand Name|Toast/);
});

test("a script-only shell is rendered; a normal page is never rendered", async () => {
  let renders = 0;
  const browser = { render: async () => (renders++, rendered) };
  const fromShell = await inspectInspirationLink(
    source,
    provider(() => html(shell)),
    () => {},
    undefined,
    undefined,
    browser,
  );
  assert.equal(renders, 1);
  assert.ok(fromShell.observations.features.length > 0);
  await inspectInspirationLink(
    source,
    provider(() => html(rendered)),
    () => {},
    undefined,
    undefined,
    browser,
  );
  assert.equal(renders, 1);
});

test("challenge pages, empty renders, robots.txt and render errors keep the original failure", async () => {
  const couldNot = /browser couldn't read the page either/;
  for (const [render, said] of [
    [
      async () => "<html><head><title>Just a moment...</title></head><body>x</body></html>",
      /blocks automated readers, including Cloudflare's browser/,
    ],
    [
      async () =>
        '<html><head></head><body><script src="/challenge-platform/x.js"></script></body></html>',
      /blocks automated readers, including Cloudflare's browser/,
    ],
    [
      async () =>
        "<html><head><title>Shop</title></head><body><header><nav><a>Home</a></nav></header>" +
        "<main><h1>Welcome</h1><p>" +
        "Real content. ".repeat(40) +
        "</p></main><footer>Protected by reCAPTCHA</footer></body></html>",
      couldNot,
    ],
    [async () => shell, couldNot],
    [async () => "", couldNot],
    [async () => "   \n ", couldNot],
    [async () => "<script>" + "x".repeat(500) + "</script><!-- only noise -->", couldNot],
    [async () => undefined, couldNot],
    [async () => ({ unexpected: true }), couldNot],
    [async () => null, /browser is not available right now/],
    [
      async () => {
        throw Error("429 Browser time limit exceeded for today");
      },
      couldNot,
    ],
    [
      async () => {
        throw Error("Browser render failed");
      },
      couldNot,
    ],
  ])
    await assert.rejects(
      inspectInspirationLink(
        source,
        provider(() => html("", 403)),
        () => {},
        undefined,
        undefined,
        { render },
      ),
      (e) => e.code === "access_blocked" && e.status === 422 && said.test(e.message),
    );
  let rendered403 = false;
  const robots = (url, options) =>
    url.endsWith("/robots.txt")
      ? new Response("User-agent: *\nDisallow: /menu")
      : provider(() => html("", 403))(url, options);
  await assert.rejects(
    inspectInspirationLink(source, robots, () => {}, undefined, undefined, {
      render: async () => ((rendered403 = true), rendered),
    }),
    (e) => e.code === "access_blocked" && /robots\.txt/.test(e.message),
  );
  assert.equal(rendered403, false, "robots.txt disallow must prevent the render");
});

test("other failures (404, 429, private redirects) never reach the browser", async () => {
  let renders = 0;
  const browser = { render: async () => (renders++, rendered) };
  for (const response of [
    html("", 404),
    html("", 429),
    new Response(null, { status: 302, headers: { location: "https://127.0.0.1/" } }),
  ])
    await assert.rejects(
      inspectInspirationLink(
        source,
        provider(() => response),
        () => {},
        undefined,
        undefined,
        browser,
      ),
    );
  assert.equal(renders, 0);
});

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    prepare() {
      return {
        bind(key, limit) {
          return {
            all: async () => {
              const count = rows.get(key) ?? 0;
              if (count >= limit) return { success: true, results: [] };
              rows.set(key, count + 1);
              return { success: true, results: [{ count: count + 1 }] };
            },
          };
        },
      };
    },
  };
}

test("browser renders are capped per UTC day", async () => {
  const db = fakeDb();
  for (let i = 0; i < DAILY_BROWSER_RENDERS; i++)
    assert.equal(await reserveBrowserRender(db, "2026-12-17"), true);
  assert.equal(await reserveBrowserRender(db, "2026-12-17"), false);
  assert.equal(await reserveBrowserRender(db, "2026-12-18"), true);
  assert.ok(DAILY_BROWSER_RENDERS * 15 <= 600, "worst case stays inside 10 browser-minutes");
});

test("the fallback is off unless switched on with a binding", async () => {
  const BROWSER = { quickAction: async () => rendered };
  assert.equal(browserFallback({ BROWSER, DB: fakeDb() }), undefined);
  assert.equal(browserFallback({ BROWSER, DB: fakeDb(), BROWSER_REFERENCES: "off" }), undefined);
  assert.equal(browserFallback({ DB: fakeDb(), BROWSER_REFERENCES: "on" }), undefined);
  let options;
  const on = browserFallback(
    {
      BROWSER: { quickAction: async (action, o) => ((options = [action, o]), rendered) },
      DB: fakeDb(),
      BROWSER_REFERENCES: "on",
    },
    () => Date.parse("2026-12-17T12:00:00Z"),
  );
  assert.equal(await on(source), rendered);
  assert.equal(options[0], "content");
  assert.equal(options[1].url, source);
  assert.deepEqual(options[1].rejectResourceTypes, ["image", "media", "font"]);
  // Response-shaped results, failures and the cap.
  const asResponse = browserFallback({
    BROWSER: { quickAction: async () => Response.json({ success: true, result: rendered }) },
    DB: fakeDb(),
    BROWSER_REFERENCES: "on",
  });
  assert.equal(await asResponse(source), rendered);
  const failed = browserFallback({
    BROWSER: { quickAction: async () => new Response("no", { status: 422 }) },
    DB: fakeDb(),
    BROWSER_REFERENCES: "on",
  });
  await assert.rejects(failed(source), /Browser render failed/);
  const odd = browserFallback({
    BROWSER: { quickAction: async () => ({ unexpected: true }) },
    DB: fakeDb(),
    BROWSER_REFERENCES: "on",
  });
  assert.equal(await odd(source), undefined);
  const db = fakeDb();
  db.rows.set("!browser:2026-12-17", DAILY_BROWSER_RENDERS);
  let called = false;
  const capped = browserFallback(
    {
      BROWSER: { quickAction: async () => ((called = true), rendered) },
      DB: db,
      BROWSER_REFERENCES: "on",
    },
    () => Date.parse("2026-12-17T12:00:00Z"),
  );
  assert.equal(await capped(source), null);
  assert.equal(called, false);
});
