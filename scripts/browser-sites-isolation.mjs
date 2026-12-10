// Real Chromium against the read-only sites Worker running on local workerd
// (#62, docs/V0.6-hosting.md section 9 hostile-content fixtures). The page is
// loaded top-level from the sites origin exactly as a visitor would, with the
// Worker's own headers. No credentials, network or inference.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { SCHEMA_PROJECTION } from "../src/publication.mjs";

const SITE = "site-hostile-000000001";
const hostile =
  "<!doctype html><html><head>" +
  '<base href="/based/">' +
  '<meta http-equiv="refresh" content="0;url=/refreshed">' +
  '<link rel="stylesheet" href="/sheet.css">' +
  '</head><body data-state="inert"><h1>Hostile</h1>' +
  "<script>document.body.dataset.state='script-ran';fetch('/exfil?c='+document.cookie);" +
  "try{top.location='/top-nav'}catch(e){};window.open('/popup');" +
  "document.forms[0].submit();</script>" +
  '<img src="/beacon.png" alt="">' +
  '<iframe src="/framed"></iframe>' +
  '<form action="/form-post" method="post"><input name="x" value="1"></form>' +
  '<object data="/object"></object>' +
  "</body></html>";

const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const persist = mkdtempSync(join(tmpdir(), "liveward-sites-browser-"));
const mf = new Miniflare({
  resourcePersistencePath: persist,
  workers: [
    {
      config: {
        name: "liveward-sites-browser",
        compatibilityDate: "2025-05-05",
        env: { PUBLIC: { type: "d1", id: "public-browser" } },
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

const seen = [];
let server;
try {
  // Test setup writes the projection directly; the Worker itself only reads.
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
    .bind(SITE, hostile)
    .run();

  // Every browser request goes through the sites Worker and is recorded.
  server = http.createServer(async (req, res) => {
    seen.push(req.method + " " + req.url);
    const response = await mf.dispatchFetch("http://sites.local" + req.url, {
      method: req.method,
      headers: { cookie: "lw_session=studio-secret" },
    });
    res.statusCode = response.status;
    for (const [k, v] of response.headers) res.setHeader(k, v);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/" + SITE;

  const chrome = spawn(
    process.env.CHROME_BIN ?? "google-chrome",
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--no-first-run",
      "--virtual-time-budget=5000",
      "--dump-dom",
      url,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "",
    errors = "";
  chrome.stdout.on("data", (x) => (output += x));
  chrome.stderr.on("data", (x) => (errors += x));
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.kill();
      reject(Error("Browser isolation check timed out"));
    }, 30000);
    chrome.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    chrome.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(exit, 0, errors.slice(-1000));
  // The hostile document rendered, but nothing in it ran or navigated.
  assert.match(output, /<h1>Hostile<\/h1>/, output.slice(-1500));
  assert.match(output, /data-state="inert"/, "script must not execute under the site CSP");
  // The only network request was the page itself (plus the browser's favicon probe).
  const unexpected = seen.filter((r) => r !== "GET /" + SITE && r !== "GET /favicon.ico");
  assert.deepEqual(
    unexpected,
    [],
    "blocked: refresh, base, stylesheet, beacon, frame, form, object, popup, exfil",
  );
  console.log(
    "PASS: Chromium on the sites Worker — hostile script, refresh, navigation, form, frame, object and subresources all blocked",
  );
} finally {
  server?.close();
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
