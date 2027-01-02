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
        compatibilityDate: "2026-03-24",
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
// Curated-photo fixtures (#43 first slice): a dessert patisserie and a
// florist, each with semantic image slots. The resolver embeds the licensed
// photographs (dessert: hero + 3 products; florist: hero-600 + 2 products
// at this document size) and appends the visible illustrative-stock
// disclosure/credits footer.
const dessertFixture =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px Arial;color:#3a2a22;background:#fff8f0}main{padding:32px;display:grid;grid-template-columns:1fr 1fr;gap:20px}h1{font:700 56px Georgia}img{width:100%;height:auto}@media(max-width:600px){main{grid-template-columns:1fr;padding:16px}h1{font-size:34px}}</style></head><body><main><h1>Petite Sakura dessert patisserie</h1><p>Fresh cakes, cupcakes and pastries baked every morning.</p><img data-slot="hero" data-subject="croissants and coffee on a wooden counter" alt="Croissants and coffee"><img data-slot="product-1" data-subject="homemade cookies" alt="Homemade cookies"><img data-slot="product-2" data-subject="chocolate cake" alt="Chocolate cake"><img data-slot="product-3" data-subject="strawberry cupcake" alt="Strawberry cupcake"></main></body></html>';
const floristFixture =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px Arial;color:#2a3a2a;background:#f0f8f0}main{padding:32px;display:grid;grid-template-columns:1fr 1fr;gap:20px}h1{font:700 56px Georgia}img{width:100%;height:auto}@media(max-width:600px){main{grid-template-columns:1fr;padding:16px}h1{font-size:34px}}</style></head><body><main><h1>Bloom and Stem florist</h1><p>Fresh bouquets and flower arrangements.</p><img data-slot="hero" data-subject="flower shop storefront" alt="Flower shop"><img data-slot="product-1" data-subject="flower shop exterior" alt="Flower shop exterior"><img data-slot="product-2" data-subject="pink bouquet" alt="Bouquet"></main></body></html>';
const curatedDessert = previewDocument(repairDocument(dessertFixture).html);
const curatedFlorist = previewDocument(repairDocument(floristFixture).html);
const testPage =
  '<!doctype html><html><body data-result="pending"><script type="module" src="/test.mjs"></script></body></html>';
const testScript =
  'import {analyzeProjection} from "/reference-visual.js"; const projection=' +
  JSON.stringify(projection) +
  "; const doc=" +
  JSON.stringify(repaired) +
  "; const dessertDoc=" +
  JSON.stringify(curatedDessert) +
  "; const floristDoc=" +
  JSON.stringify(curatedFlorist) +
  '; const measure=async(width,target,opts={})=>{const frame=document.createElement("iframe");frame.setAttribute("sandbox","allow-same-origin");frame.style.width=width+"px";frame.style.height="844px";const loaded=new Promise(r=>frame.onload=r);frame.srcdoc=target;document.body.append(frame);await loaded;const d=frame.contentDocument;const images=[...d.images];if(images.some(i=>!i.complete||i.naturalWidth===0))throw Error("broken images");if(opts.webp&&images.some(i=>!i.currentSrc.startsWith("data:image/webp")))throw Error("photo is not an embedded webp");if(opts.credits){const credits=d.querySelector("[data-liveward-credits]");if(!credits||!credits.textContent.includes("Illustrative stock photos:")||!credits.textContent.includes("do not show this business"))throw Error("missing illustrative stock disclosure");const style=d.defaultView.getComputedStyle(credits);if(style.display==="none"||style.visibility!=="visible"||Number(style.opacity)===0)throw Error("illustrative stock disclosure is not visible");}const link=d.querySelector("a");if(d.querySelector("iframe")||(link&&!/^(about:srcdoc)?#$/.test(link.getAttribute("href"))))throw Error("unsafe navigation");if(d.documentElement.scrollWidth>width+2)throw Error("horizontal overflow");frame.remove();};try{const v=await analyzeProjection(projection);if(!v||v.desktop.headingPx!==64||v.mobile.headingPx!==36||v.desktop.layout!=="grid")throw Error(JSON.stringify(v));await measure(1440,doc);await measure(390,doc);await measure(1440,dessertDoc,{webp:true,credits:true});await measure(390,dessertDoc,{webp:true,credits:true});await measure(1440,floristDoc,{webp:true,credits:true});await measure(390,floristDoc,{webp:true,credits:true});if(document.body.dataset.compromised)throw Error("reference script executed");document.body.dataset.result="pass";}catch(e){document.body.dataset.result="fail";document.body.textContent=e.message;}';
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
    "PASS: Workerd projection, Chromium desktop/mobile layout, embedded image decode, navigation repair, no unexpected local resource requests, curated dessert + florist photos render as embedded WebP with visible illustrative-stock disclosure at desktop and mobile",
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
  "lw-shell-footer.css",
  "app.js",
  "v1-favicon-marker.mjs",
  "site-favicon.mjs",
  "design.js",
  "reference-visual.js",
  "starter-previews.js",
  "feature-labels.js",
  "curated-photos.js",
  "curated-detection.js",
  "refine-presentation.mjs",
  "curated-credits.js",
  "curated-photos-data.js",
  "content-csp.js",
  "photo-swap.js",
  "studio-public-auth.js",
  "lw-photo-editor.mjs",
  "lw-photo-slots.mjs",
  "lw-photo-preview-bridge.mjs",
  "lw-photo-upload.mjs",
  // Default-off workspace entry still loads its exact static module graph.
  "autosave-controller.mjs",
  "bound-request.mjs",
  "bound-session.mjs",
  "canonical-adapter.mjs",
  "workspace-dashboard-v8.mjs",
  "workspace-dashboard-history.mjs",
  "project-metadata-client.mjs",
  "workspace-dashboard-v8.css",
  "project-restore-client.mjs",
  "project-restore-flow.mjs",
  "project-restore-history.mjs",
  "project-restore-panel.mjs",
  "project-restore-v8.css",
  "create-attempt-recovery.mjs",
  "conflict-resolution.mjs",
  "connectivity-retry.mjs",
  "dashboard-nav.mjs",
  "history-adapter.mjs",
  "identity-epoch.mjs",
  "identity-response-guard.mjs",
  "r92-fe1.mjs",
  "r92-fe2.mjs",
  "r92-fe4.mjs",
  "remote-markers.mjs",
  "revisions-controller.mjs",
  "tab-coordination.mjs",
  "wire/announce-wire.mjs",
  "wire/dashboard-wire.mjs",
  "wire/editor-buffer-wire.mjs",
  "wire/quota-wire.mjs",
  "workspace-mount.mjs",
  "workspace-session.mjs",
  "account-generation-client.mjs",
  "account-quota-client.mjs",
  "cloud-draft-consent.mjs",
  "lw-library.mjs",
  "join/creation-recovery.mjs",
  "join/kevin-account-quota-presentation.mjs",
  "join/palette-host.mjs",
  "join/palette-client-bridge.mjs",
  "join/palette-studio-host.mjs",
  "join/palette-studio.mjs",
  "join/quota-presenter.mjs",
  "join/save-reopen-wire.mjs",
  "join/studio-entry.mjs",
  "join/studio-join.mjs",
  "join/verified-workspace-ports.mjs",
  "studio-config-client.mjs",
  "section-api-adapter.mjs",
  "section-selection.mjs",
  "section-inspector.mjs",
  "inspector-dom.mjs",
  "section-redo-history.mjs",
  "section-signal-gate.mjs",
  "section-studio-host.mjs",
  "section-view.mjs",
  "joined-mount.mjs",
  "joined-selection.mjs",
  "studio-host-bridge.mjs",
  "studio-section-config-client.mjs",
  "section-generated.mjs",
  "section-library.mjs",
  "form-request.mjs",
  "lw-landing.mjs",
  "lw-landing-data.mjs",
  "lw-landing-create.mjs",
  "lw-create-progress.mjs",
  "lw-landing-inspiration.mjs",
  "lw-joined-bootstrap.mjs",
  "lw-landing-entry.mjs",
  "studio-return-intent.mjs",
  "lw-landing-state.mjs",
  "studio-landing-config-client.mjs",
]) {
  studioAssets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
const studioUnexpected = [];
const studioServer = http.createServer((req, res) => {
  if (req.url === "/api/studio/config") {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "private, no-store");
    res.end(JSON.stringify({ workspaceMountEnabled: false }));
    return;
  }
  if (req.url === "/api/studio/landing-config") {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "private, no-store");
    res.end(JSON.stringify({ r92LandingEnabled: false }));
    return;
  }
  if (req.url === "/api/model-default") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ label: "Gemma 4 26B" }));
    return;
  }
  if (req.method === "GET" && req.url === "/api/auth/google/public/status") {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  if (req.url === "/api/health") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ configured: true, version: "test" }));
    return;
  }
  const path = req.url === "/" ? "/index.html" : req.url;
  if (studioAssets.has(path)) {
    const type =
      path.endsWith(".js") || path.endsWith(".mjs")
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
  studioUnexpected.push(req.url);
  res.statusCode = 404;
  res.end();
});
await new Promise((resolve) => studioServer.listen(0, "127.0.0.1", resolve));
try {
  const url = "http://127.0.0.1:" + studioServer.address().port + "/";
  // Desktop and mobile widths, as for the generated-page fixtures above.
  for (const size of ["1440,900", "390,844"]) {
    const chrome = spawn(
      process.env.CHROME_BIN ?? "google-chrome",
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--no-first-run",
        "--virtual-time-budget=10000",
        "--window-size=" + size,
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
    assert.match(output, /id="token"[^>]*hidden[^>]*disabled/);
    assert.doesNotMatch(output, /Studio \/ Founder pilot|Founder dashboard/);
    assert.match(output, /id="flow"[^>]*hidden/);
    assert.match(output, /id="editor"[^>]*hidden/);
    assert.match(output, /id="reviewStage"[^>]*hidden/);
    assert.match(output, /id="publishDialog"[^>]*hidden/);
    assert.match(output, /id="clarification"[^>]*hidden/);
    assert.match(output, /id="galleryReplace"[^>]*hidden/);
    assert.deepEqual(studioUnexpected, [], "Unexpected Studio requests");
  }
  console.log(
    "PASS: Creation landing renders at 1440 and 390, 12 starter cards visible by default, stages hidden until brief, publish dialog and clarification hidden",
  );
} finally {
  studioServer.close();
}
