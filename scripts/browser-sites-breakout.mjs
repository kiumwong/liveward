// Break-out attempts by a visitor's own clicks on a hostile published page
// (#62, docs/V0.6-hosting.md section 9). Real Chromium is driven over CDP
// against the read-only sites Worker on local workerd, so every click is a
// trusted user gesture. A negative control serves the same page without the
// site CSP and must show the attempts working, so a pass means the headers
// blocked them rather than the harness missing them. No credentials, network
// or inference. Like the other browser checks it runs Chromium with
// --no-sandbox: this proves header behavior, not process isolation (#70).
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare } from "miniflare";
import { SCHEMA_PROJECTION } from "../src/publication.mjs";

const SITE = "site-breakout-00000001";
// No script: every attempt below needs only HTML, CSS or a click.
const page =
  "<!doctype html><html><head>" +
  '<link rel="prefetch" href="/prefetch"><link rel="preload" as="image" href="/preload">' +
  "<style>@import url(/imported.css);" +
  "@font-face{font-family:x;src:url(/font.woff)}" +
  "body{font-family:x;background:url(/css-bg.png)}" +
  "a,button{display:block;width:300px;height:40px}</style>" +
  "</head><body><h1>Breakout</h1>" +
  '<a id="popup" href="/popup" target="_blank">popup</a>' +
  '<a id="ping" href="#here" ping="/ping">ping</a>' +
  '<a id="download" href="/download" download="x.bin">download</a>' +
  '<form action="/form-post" method="post"><input name="x" value="1">' +
  '<button id="submit" type="submit">submit</button></form>' +
  '<form action="/form-blank" target="_blank"><button id="submit-blank">blank</button></form>' +
  '<input type="image" src="/input-image" alt="i">' +
  '<video poster="/poster.png"></video>' +
  '<svg width="1" height="1"><image href="/svg-image.png" width="1" height="1"/></svg>' +
  '<iframe srcdoc="<img src=/srcdoc-img>"></iframe>' +
  '<embed src="/embed">' +
  "</body></html>";

const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const persist = mkdtempSync(join(tmpdir(), "liveward-sites-breakout-"));
const profile = mkdtempSync(join(tmpdir(), "liveward-sites-breakout-profile-"));
const downloads = mkdtempSync(join(tmpdir(), "liveward-sites-breakout-downloads-"));
const mf = new Miniflare({
  resourcePersistencePath: persist,
  workers: [
    {
      config: {
        name: "liveward-sites-breakout",
        compatibilityDate: "2026-03-24",
        env: { PUBLIC: { type: "d1", id: "public-breakout" } },
        manifest: {
          mainModule: "src/sites-worker.mjs",
          modules: {
            "src/sites-worker.mjs": { type: "esm", contents: source("src/sites-worker.mjs") },
            "src/site-csp.mjs": { type: "esm", contents: source("src/site-csp.mjs") },
            "public/content-csp.js": { type: "esm", contents: source("public/content-csp.js") },
          },
        },
      },
    },
  ],
  cf: false,
});

let seen = [];
const setCookies = [];
let server, chrome, ws;
try {
  const d1 = await mf.getD1Database("PUBLIC");
  await d1.batch(
    SCHEMA_PROJECTION.split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => d1.prepare(s)),
  );
  await d1
    .prepare(
      "INSERT INTO public_sites (site_id, epoch, state, revision_id, html) VALUES (?1, 1, 'live', 'r1', ?2)",
    )
    .bind(SITE, page)
    .run();

  // Every request is recorded. /control/<site> is the negative control: the
  // same Worker response with its Content-Security-Policy removed. /embedder
  // is a page on another path that tries to frame the site.
  server = http.createServer(async (req, res) => {
    seen.push(req.method + " " + req.url.split("?")[0]);
    if (req.url === "/download") {
      res.setHeader("Content-Type", "application/octet-stream");
      res.end("payload");
      return;
    }
    if (req.url.startsWith("/embedder")) {
      const framed = req.url === "/embedder-control" ? "/control/" + SITE : "/" + SITE;
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><iframe id="f" src="${framed}"></iframe>`);
      return;
    }
    const control = req.url.startsWith("/control/");
    const response = await mf.dispatchFetch(
      "http://sites.local" + (control ? req.url.slice("/control".length) : req.url),
      { method: req.method, headers: { cookie: "lw_session=studio-secret" } },
    );
    res.statusCode = response.status;
    for (const [k, v] of response.headers) {
      if (k === "set-cookie") setCookies.push(v);
      if (control && k === "content-security-policy") continue;
      res.setHeader(k, v);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;

  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "about:blank",
  ]);
  let stderr = "";
  let endpoint = "";
  chrome.stdout.resume();
  chrome.stderr.on("data", (chunk) => {
    stderr += chunk;
    const match = stderr.match(/DevTools listening on ws:\/\/([^/]+)/);
    if (match) endpoint = "http://" + match[1];
  });
  for (let i = 0; !endpoint; i++) {
    if (i > 200) throw Error("Chromium debugging endpoint did not start: " + stderr.slice(-500));
    await delay(50);
  }
  const target = (await fetch(endpoint + "/json/list").then((r) => r.json())).find(
    (t) => t.type === "page",
  );
  ws = new globalThis.WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(Error("WebSocket failed")), { once: true });
  });
  let serial = 0;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => reject(Error("CDP timeout: " + method)), 10000);
      const receive = (event) => {
        const data = JSON.parse(event.data);
        if (data.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener("message", receive);
        if (data.error) reject(Error(data.error.message));
        else resolve(data.result);
      };
      ws.addEventListener("message", receive);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  const saved = () => readdirSync(downloads).length;
  const pages = async () =>
    (await fetch(endpoint + "/json/list").then((r) => r.json())).filter((t) => t.type === "page")
      .length;
  const load = async (path) => {
    await send("Page.navigate", { url: origin + path });
    for (let i = 0; i < 200; i++) {
      if ((await evaluate("document.readyState")) === "complete") return;
      await delay(25);
    }
    throw Error("Page did not load: " + path);
  };
  const click = async (selector) => {
    const where = await evaluate("location.pathname");
    const box = await evaluate(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();if(!r)return null;return {x:r.left+5,y:r.top+5}})()`,
    );
    if (!box) throw Error("missing " + selector + " at " + where);
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        x: box.x,
        y: box.y,
        button: "left",
        clickCount: 1,
      });
    await delay(300);
  };
  const attempt = async (path) => {
    seen = [];
    await load(path);
    const before = await pages();
    const probe = await evaluate(
      `(()=>{const r={origin:self.origin};` +
        `try{r.cookie=document.cookie}catch(e){r.cookie=e.name}` +
        `try{r.storage=typeof localStorage.length}catch(e){r.storage=e.name}return r})()`,
    );
    // Clicks that navigate the page itself go last.
    for (const id of ["#popup", "#submit-blank", "#ping"]) await click(id);
    await delay(500);
    const popups = (await pages()) - before;
    const files = saved();
    await click("#download");
    await delay(500);
    const downloaded = saved() - files;
    await load(path);
    await click("#submit");
    await delay(500);
    return { probe, popups, downloaded, requests: [...new Set(seen)] };
  };

  // Negative control: without the CSP the attempts must visibly work.
  const control = await attempt("/control/" + SITE);
  const controlFired = ["GET /popup", "GET /css-bg.png", "GET /imported.css", "GET /poster.png"];
  for (const r of controlFired)
    assert.ok(control.requests.includes(r), "control must observe " + r + ": " + control.requests);
  assert.ok(control.popups >= 1, "control must open a popup");
  assert.equal(control.downloaded, 1, "control must save the download");
  assert.equal(control.probe.origin, origin);
  // Close any control popups before the real check.
  for (const t of (await fetch(endpoint + "/json/list").then((r) => r.json())).filter(
    (t) => t.type === "page" && t.id !== target.id,
  ))
    await fetch(endpoint + "/json/close/" + t.id);

  // The real sites Worker response.
  const real = await attempt("/" + SITE);
  assert.equal(real.popups, 0, "no popup or new browsing context");
  assert.equal(real.downloaded, 0, "no file is saved (sandbox without allow-downloads)");
  // A visitor's click on a plain link is an ordinary top-level navigation of
  // the page itself, which every website allows. The sandbox only refuses to
  // turn it into a saved file. Nothing else may leave the page.
  assert.deepEqual(
    real.requests.filter(
      (r) => r !== "GET /" + SITE && r !== "GET /favicon.ico" && r !== "GET /download",
    ),
    [],
    "click, form, ping, CSS, font, prefetch, media, SVG, srcdoc and embed requests must all be blocked",
  );
  // Opaque origin: no cookie jar or storage reachable from the document.
  assert.equal(real.probe.origin, "null");
  assert.equal(real.probe.cookie, "SecurityError");
  assert.equal(real.probe.storage, "SecurityError");
  assert.deepEqual(setCookies, [], "the sites Worker never sets a cookie");

  // Framing by another page is refused (frame-ancestors 'none'). The child
  // frame's committed URL shows whether the site document loaded in it.
  const frameUrl = async (path) => {
    await load(path);
    await delay(300);
    const tree = await send("Page.getFrameTree");
    return tree.frameTree.childFrames?.[0]?.frame.url ?? "";
  };
  assert.equal(await frameUrl("/embedder-control"), origin + "/control/" + SITE);
  assert.notEqual(
    await frameUrl("/embedder"),
    origin + "/" + SITE,
    "the site must not load framed",
  );

  console.log(
    "PASS: Chromium break-out clicks on the sites Worker — popup, form, ping, download, framing and subresources blocked; opaque origin; negative control fired",
  );
} finally {
  ws?.close();
  if (chrome) {
    const closed = new Promise((resolve) => chrome.once("close", resolve));
    chrome.kill();
    await closed;
  }
  server?.close();
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
}
