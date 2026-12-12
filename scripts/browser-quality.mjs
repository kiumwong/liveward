// Real local Workerd HTMLRewriter and Chromium integration; no production credentials or inference.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { repairDocument, previewDocument } from "../public/design.js";
const fixture =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px Arial;color:#213529;background:#f2ebde}main{padding:32px;display:grid;grid-template-columns:1fr 1fr;gap:20px}h1{font:700 64px Georgia}img{width:100%;height:auto}@media(max-width:600px){main{grid-template-columns:1fr;padding:16px}h1{font-size:36px}}</style></head><body><main><h1>Studio</h1><img src="/logo.png" alt="Brand"><img src="/food.jpg" alt="Food"><a href="/">Home</a><iframe src="/"></iframe><script>parent.document.body.dataset.compromised="true"</script><meta http-equiv="refresh" content="0;url=/unexpected"></main></body></html>';
const workerCode = await readFile(new URL("../src/visual-reference.mjs", import.meta.url), "utf8");
const mf = new Miniflare({
  workers: [
    {
      config: {
        name: "quality-test",
        compatibilityDate: "2025-05-05",
        manifest: {
          mainModule: "fixture.mjs",
          modules: {
            "fixture.mjs": {
              type: "esm",
              contents:
                workerCode +
                "\nexport default {async fetch(){return new Response(await projectReference(" +
                JSON.stringify(fixture) +
                ',"",HTMLRewriter));}};',
            },
          },
        },
      },
    },
  ],
  cf: false,
});
let projection;
try {
  const res = await mf.dispatchFetch("http://localhost/");
  assert.equal(res.status, 200);
  projection = await res.text();
  assert.doesNotMatch(projection, /<script|<iframe|http-equiv="refresh"|src="\/logo|href="\//i);
  assert.match(projection, /script-src 'none'/);
} finally {
  await mf.dispose();
}
const repaired = previewDocument(repairDocument(fixture).html);
const testPage =
  '<!doctype html><html><body data-result="pending"><script type="module" src="/test.mjs"></script></body></html>';
const testScript =
  'import {analyzeProjection} from "/reference-visual.js"; const projection=' +
  JSON.stringify(projection) +
  "; const doc=" +
  JSON.stringify(repaired) +
  '; const measure=async(width)=>{const frame=document.createElement("iframe");frame.setAttribute("sandbox","allow-same-origin");frame.style.width=width+"px";frame.style.height="844px";const loaded=new Promise(r=>frame.onload=r);frame.srcdoc=doc;document.body.append(frame);await loaded;const d=frame.contentDocument;const images=[...d.images];if(images.some(i=>!i.complete||i.naturalWidth===0))throw Error("broken images");if(d.querySelector("iframe")||d.querySelector("a").getAttribute("href")!== "#")throw Error("unsafe navigation");if(d.documentElement.scrollWidth>width+2)throw Error("horizontal overflow");frame.remove();};try{const v=await analyzeProjection(projection);if(!v||v.desktop.headingPx!==64||v.mobile.headingPx!==36||v.desktop.layout!=="grid")throw Error(JSON.stringify(v));await measure(1440);await measure(390);if(document.body.dataset.compromised)throw Error("reference script executed");document.body.dataset.result="pass";}catch(e){document.body.dataset.result="fail";document.body.textContent=e.message;}';
const assets = await readFile(new URL("../public/reference-visual.js", import.meta.url), "utf8");
let unexpected = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/") {
    res.setHeader("content-type", "text/html");
    res.end(testPage);
  } else if (req.url === "/test.mjs") {
    res.setHeader("content-type", "text/javascript");
    res.end(testScript);
  } else if (req.url === "/reference-visual.js") {
    res.setHeader("content-type", "text/javascript");
    res.end(assets);
  } else if (req.url === "/favicon.ico") {
    res.statusCode = 404;
    res.end();
  } else {
    unexpected++;
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const chrome = spawn(
    process.env.CHROME_BIN ?? "google-chrome",
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--no-first-run",
      "--virtual-time-budget=10000",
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
      reject(Error("Browser integration timed out"));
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
  assert.match(output, /data-result="pass"/, output.slice(-2000));
  assert.equal(unexpected, 0);
  console.log(
    "PASS: Workerd projection, Chromium desktop/mobile layout, embedded image decode, navigation repair and no unexpected local resource requests",
  );
} finally {
  server.close();
}

// --- Creation landing (V0.6 #59, R8) ------------------------------------------
// Static checks: serve the real Studio assets and dump the rendered DOM.
// Landing renders, all 12 starter cards are visible by default, the stage
// navigation stays hidden until the brief is non-empty, and the publish
// dialog / clarification start hidden. Interactive checks live in
// scripts/browser-model-selector.mjs.
const studioAssets = new Map();
for (const name of [
  "index.html",
  "style.css",
  "app.js",
  "design.js",
  "reference-visual.js",
  "starter-previews.js",
  "curated-photos.js",
  "curated-photos-data.js",
  "content-csp.js",
]) {
  studioAssets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
let studioUnexpected = 0;
const studioServer = http.createServer((req, res) => {
  if (req.url === "/api/model-default") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ label: "Gemma 4 26B" }));
    return;
  }
  if (req.url === "/api/health") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ configured: true, version: "test" }));
    return;
  }
  const path = req.url === "/" ? "/index.html" : req.url;
  if (studioAssets.has(path)) {
    const type = path.endsWith(".js")
      ? "text/javascript"
      : path.endsWith(".css")
        ? "text/css"
        : "text/html";
    res.setHeader("content-type", type);
    res.end(studioAssets.get(path));
    return;
  }
  if (req.url === "/favicon.ico") {
    res.statusCode = 404;
    res.end();
    return;
  }
  studioUnexpected++;
  res.statusCode = 404;
  res.end();
});
await new Promise((resolve) => studioServer.listen(0, "127.0.0.1", resolve));
try {
  const url = "http://127.0.0.1:" + studioServer.address().port + "/";
  const chrome = spawn(
    process.env.CHROME_BIN ?? "google-chrome",
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--no-first-run",
      "--virtual-time-budget=10000",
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
      reject(Error("Browser integration timed out"));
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
  assert.match(output, /What do you want to bring to life\?/);
  assert.match(output, /liveward\./);
  assert.equal((output.match(/class="starter"/g) ?? []).length, 12);
  assert.match(output, /12 templates/);
  // R8.2 gallery: 12 distinct illustrated thumbnails, action-only cards.
  assert.equal((output.match(/data:image\/webp;base64,/g) ?? []).length, 12);
  assert.doesNotMatch(output, /class="starter"[^>]*aria-pressed/);
  assert.match(output, /id="search"/);
  assert.match(output, /id="token"/);
  assert.match(output, /id="flow"[^>]*hidden/);
  assert.match(output, /id="editor"[^>]*hidden/);
  assert.match(output, /id="reviewStage"[^>]*hidden/);
  assert.match(output, /id="publishDialog"[^>]*hidden/);
  assert.match(output, /id="clarification"[^>]*hidden/);
  assert.match(output, /id="galleryReplace"[^>]*hidden/);
  assert.equal(studioUnexpected, 0);
  console.log(
    "PASS: Creation landing renders, 12 starter cards visible by default, stages hidden until brief, publish dialog and clarification hidden",
  );
} finally {
  studioServer.close();
}
