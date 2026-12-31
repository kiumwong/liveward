// Real Chromium check of the curated photo swap in the Studio (#117 item 12).
// Local fixtures only: the generate API is stubbed with a resolved cafe page.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveCuratedPhotos } from "../public/curated-photos.js";
import {
  historicalStudioSource,
  historicalStudioMarkup,
} from "../tests/fixtures/historical-studio-source.mjs";

const assets = new Map();
const publicDir = new URL("../public/", import.meta.url);
// This is the historical bearer/API fixture, not the public joined workspace.
// Keep the production bootstrap fail-closed; only this loopback harness uses
// the same historical transformation as the model/feature-picker tests.
for (const entry of await readdir(publicDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const bytes = await readFile(new URL(entry.name, publicDir));
  assets.set(
    "/" + entry.name,
    entry.name === "app.js"
      ? Buffer.from(historicalStudioSource(bytes.toString("utf8")))
      : entry.name === "index.html"
        ? Buffer.from(historicalStudioMarkup(bytes.toString("utf8")))
        : bytes,
  );
}
const cafe = resolveCuratedPhotos(
  '<!doctype html><html><head><title>Ember</title></head><body><h1>Ember bakery cafe</h1><img data-slot="hero" class="hero"><img data-slot="product-1"></body></html>',
).html;
const refineBodies = [];
let generationCount = 0;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ configured: true, version: "test" }));
      return;
    }
    if (url.pathname === "/api/model-default") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "m", label: "Gemma 4 26B" }));
      return;
    }
    if (url.pathname === "/api/auth/google/public/status") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    if (url.pathname === "/api/generate") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.setHeader("content-type", "application/json");
      if (body.html) {
        // A refinement: echo the draft it was given with one visible change.
        refineBodies.push(raw);
        const html = body.html.replace("</body>", '<p id="refined">Refined</p></body>');
        res.end(JSON.stringify({ html, model: "mock", quality: { total: 0 } }));
        return;
      }
      generationCount++;
      res.end(JSON.stringify({ html: cafe, model: "mock", quality: { total: 0 } }));
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (assets.has(path)) {
      const type =
        path.endsWith(".js") || path.endsWith(".mjs")
          ? "text/javascript"
          : path.endsWith(".css")
            ? "text/css"
            : "text/html";
      res.setHeader("content-type", type);
      res.end(assets.get(path));
      return;
    }
    res.writeHead(404);
    res.end();
  } catch {
    res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const dir = await mkdtemp(join(tmpdir(), "liveward-photo-swap-"));
const chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
  "--headless",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-background-networking",
  "--no-first-run",
  "--remote-debugging-port=0",
  "--user-data-dir=" + dir,
  "about:blank",
]);
let ws;
let endpoint = "";
let stderr = "";
let serial = 0;
const closed = new Promise((resolve) => chrome.once("close", resolve));
chrome.stdout.resume();
chrome.stderr.on("data", (chunk) => {
  stderr += chunk;
  const match = stderr.match(/DevTools listening on ws:\/\/([^/]+)/);
  if (match) endpoint = "http://" + match[1];
});
let spawnError;
chrome.on("error", (error) => {
  spawnError = error;
});
async function waitFor(fn, message) {
  for (let i = 0; i < 200; i++) {
    if (spawnError) throw spawnError;
    const value = await fn();
    if (value) return value;
    await delay(50);
  }
  throw Error(message);
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const finish = (error, value) => {
      clearTimeout(timer);
      ws.removeEventListener("message", receive);
      if (error) reject(error);
      else resolve(value);
    };
    const receive = (event) => {
      const data = JSON.parse(event.data);
      if (data.id !== id) return;
      finish(data.error ? Error(data.error.message) : null, data.result);
    };
    const timer = setTimeout(() => finish(Error("CDP timeout: " + method)), 10000);
    ws.addEventListener("message", receive);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const data = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (data.exceptionDetails) throw Error(data.exceptionDetails.text);
  return data.result.value;
}
try {
  await waitFor(() => endpoint, "Chromium debugging endpoint did not start: " + stderr);
  const targets = await fetch(endpoint + "/json/list").then((r) => r.json());
  const page = targets.find((target) => target.type === "page");
  assert.ok(page, "Missing Chromium page");
  ws = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("WebSocket timeout")), 10000);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(Error("WebSocket failed"));
      },
      { once: true },
    );
  });
  for (const width of [1440, 390]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await send("Page.navigate", { url: origin + "/" });
    await waitFor(
      () => evaluate('document.readyState === "complete" && !!document.querySelector("#generate")'),
      "Studio did not load",
    );
    assert.equal(await evaluate('document.querySelector("#photoSwap").hidden'), true);
    const previousGenerationCount = generationCount;
    await evaluate(
      '(()=>{document.querySelector("#token").value="x".repeat(40);const p=document.querySelector("#prompt");p.value="A bakery cafe";p.dispatchEvent(new Event("input"));})()',
    );
    assert.equal(
      await evaluate('document.querySelector("#generate").disabled'),
      false,
      "Historical fixture did not enable mocked Generate",
    );
    await evaluate('document.querySelector("#generate").click()');
    await waitFor(
      () => generationCount > previousGenerationCount,
      "Historical fixture did not send its mock generation request",
    );
    await waitFor(
      () => evaluate('!document.querySelector("#photoSwap").hidden'),
      "Photo swap panel did not appear",
    );
    // LW58: photo controls live in the Photos tab; open it before layout/focus checks.
    await evaluate('document.querySelector("#tabPhotos").click()');
    const before = await evaluate(
      '[...document.querySelectorAll("#photoList select")].map(s=>({value:s.value,label:s.labels[0].textContent,options:[...s.options].map(o=>o.value)}))',
    );
    assert.deepEqual(
      before.map((s) => s.value),
      ["dessert-cafe.hero", "dessert-cafe.product-1"],
    );
    assert.equal(before[0].label, "Main photo");
    assert.equal(before[1].label, "Product photo 1");
    assert.match(
      await evaluate('document.querySelector("#photoList .photo-thumb").src'),
      /^data:image\/webp;base64,/,
      "thumbnail of the current photo",
    );
    assert.deepEqual(before[0].options, [
      "dessert-cafe.hero",
      "dessert-cafe.product-2",
      "dessert-cafe.product-3",
      "",
    ]);
    // Layout: the selects fit the viewport.
    const box = await evaluate(
      '(()=>{const b=document.querySelector("#photoList select").getBoundingClientRect();return {left:b.left,right:b.right,width:b.width}})()',
    );
    assert.ok(box.width > 0 && box.left >= 0 && box.right <= width + 1, JSON.stringify(box));
    // Swap the first photo through a real change event.
    await evaluate(
      '(()=>{const s=document.querySelector("#photoList select");s.value="dessert-cafe.product-2";s.dispatchEvent(new Event("change"));})()',
    );
    await waitFor(
      () =>
        evaluate('document.querySelector("#photoList select")?.value === "dessert-cafe.product-2"'),
      "Swap did not re-render",
    );
    const after = await evaluate(
      '({status:document.querySelector("#status").textContent,code:document.querySelector("#code").value,credits:document.querySelector("#curatedStatus").textContent})',
    );
    assert.match(after.status, /Photo swapped/);
    assert.equal(await evaluate("document.activeElement.id"), "photoSwap0", "focus restored");
    assert.equal(
      await evaluate('document.querySelector("#status").getAttribute("aria-live")'),
      "polite",
    );
    assert.match(after.code, /alt="Illustrative stock photo: cake"/);
    assert.match(after.credits, /cake/);
    assert.doesNotMatch(after.credits, /Croissant Coffee/);
    // The sandboxed preview (opaque origin) gets the swapped document.
    const srcdoc = await evaluate('document.querySelector("#preview").srcdoc');
    assert.match(srcdoc, /Illustrative stock photo: cake/);
    assert.doesNotMatch(srcdoc, /Illustrative stock photo: Croissant Coffee/);
    // Remove the second photo.
    await evaluate(
      '(()=>{const s=document.querySelectorAll("#photoList select")[1];s.value="";s.dispatchEvent(new Event("change"));})()',
    );
    await waitFor(
      () => evaluate('document.querySelectorAll("#photoList select").length === 1'),
      "Remove did not re-render",
    );
    assert.doesNotMatch(
      await evaluate('document.querySelector("#code").value'),
      /Homemade cookies/,
    );
    assert.equal(await evaluate("document.activeElement.id"), "photoUndo", "focus on Undo");
    // One-step undo brings the removed photo back, then remove it again.
    await evaluate('document.querySelector("#photoUndo").click()');
    await waitFor(
      () => evaluate('document.querySelectorAll("#photoList select").length === 2'),
      "Undo did not restore the photo",
    );
    assert.match(await evaluate('document.querySelector("#code").value'), /Homemade cookies/);
    assert.equal(await evaluate('document.querySelector("#photoUndo").disabled'), true);
    await evaluate(
      '(()=>{const s=document.querySelectorAll("#photoList select")[1];s.value="";s.dispatchEvent(new Event("change"));})()',
    );
    await waitFor(
      () => evaluate('document.querySelectorAll("#photoList select").length === 1'),
      "Second remove did not re-render",
    );
    // Upload needs a description and the rights confirmation first.
    await evaluate('document.querySelector("#photoSwap0UploadButton").click()');
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /Describe your photo first/,
    );
    assert.equal(await evaluate("document.activeElement.id"), "photoSwap0Alt");
    await evaluate('document.querySelector("#photoSwap0Alt").value = "Our front counter"');
    await evaluate('document.querySelector("#photoSwap0UploadButton").click()');
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /right to use photos/,
    );
    await evaluate('document.querySelector("#photoRights").checked = true');
    // Replace the remaining photo with the person's own (real file input).
    const png = join(dir, "own-photo.png");
    await writeFile(
      png,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const { root } = await send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "#photoSwap0Upload",
    });
    assert.ok(nodeId, "Missing upload input");
    await send("DOM.setFileInputFiles", { nodeId, files: [png] });
    await waitFor(
      () =>
        evaluate('document.querySelector("#status").textContent.includes("Your photo replaced")'),
      "Upload did not replace the photo",
    );
    const uploaded = await evaluate(
      '({code:document.querySelector("#code").value,panel:document.querySelector("#photoSwap").hidden,credits:document.querySelector("#curatedStatus").textContent})',
    );
    assert.match(
      uploaded.code,
      /alt="Our front counter" src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="/,
    );
    assert.doesNotMatch(uploaded.code, /Illustrative stock photo: cake/);
    assert.equal(uploaded.panel, false, "panel stays for Undo");
    assert.equal(uploaded.credits, "");
    assert.match(
      await evaluate('document.querySelector("#photoStatus").textContent'),
      /Your photo replaced/,
    );
    // A whole-site refinement never sends the photo (LW121 ChatGPT): the
    // model gets a placeholder, and the photo and its alt text come back in
    // the preview, survive Cancel, and are in the applied draft.
    const refineOnce = async () => {
      const before = refineBodies.length;
      await evaluate(
        '(()=>{const r=document.querySelector("#refineInput");r.value="Make it warmer.";r.dispatchEvent(new Event("input"));document.querySelector("#refine").click();})()',
      );
      await waitFor(() => refineBodies.length > before, "No refine request was sent");
      await waitFor(
        () => evaluate('document.querySelector("#candidatePanel").hidden === false'),
        "Refinement candidate did not appear",
      );
      return refineBodies.at(-1);
    };
    let outbound = await refineOnce();
    assert.doesNotMatch(outbound, /base64,/, "no image bytes leave the browser");
    assert.match(outbound, /liveward-local-1/);
    assert.match(outbound, /Our front counter/, "alt text is kept for the model");
    const preview = await evaluate('document.querySelector("#preview").srcdoc');
    assert.match(
      preview,
      /alt="Our front counter"[^>]* src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="/,
    );
    assert.match(preview, /Refined/);
    assert.doesNotMatch(preview, /liveward-local/);
    await evaluate('document.querySelector("#candidateDiscard").click()');
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      uploaded.code,
      "Cancel keeps the original draft",
    );
    outbound = await refineOnce();
    assert.doesNotMatch(outbound, /base64,/);
    await evaluate('document.querySelector("#candidateApply").click()');
    const applied = await evaluate('document.querySelector("#code").value');
    assert.match(
      applied,
      /alt="Our front counter"[^>]* src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="/,
    );
    assert.match(applied, /id="refined"/);
    assert.doesNotMatch(applied, /liveward-local/);
    await evaluate('document.querySelector("#undoButton").click()');
    assert.equal(await evaluate('document.querySelector("#code").value'), uploaded.code);
    // Undo the upload: the curated photo and its credit return.
    await evaluate('document.querySelector("#photoUndo").click()');
    await waitFor(
      () => evaluate('document.querySelectorAll("#photoList select").length === 1'),
      "Undo did not restore the curated photo",
    );
    assert.match(
      await evaluate('document.querySelector("#code").value'),
      /Illustrative stock photo: cake/,
    );
    console.log(
      "PASS: curated photo swap, remove and own-photo upload (alt text, rights, focus, undo; refinement sends a placeholder, never the photo, and restores it on preview and apply) in the Studio at " +
        width,
    );
  }
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
