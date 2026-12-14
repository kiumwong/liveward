// Real Studio fallback-consent regression (PR #100, LW100-CONSENT-01).
// Local stub API only: no Cloudflare, Gemini, Cerebras or other provider calls.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const assets = new Map();
// Serve every Studio file so new ES module imports (e.g. curated photos) load.
for (const name of (await readdir(new URL("../public/", import.meta.url))).filter((f) =>
  /\.(html|css|js)$/.test(f),
)) {
  assets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
const DOC =
  "<!doctype html><html><head><title>t</title></head><body><main><h1>Fixture</h1></main></body></html>";
const requests = [];
let nextGenerate = "ok";
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const mode = new URL(req.headers.referer || "http://localhost").searchParams.get("mode");
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/model-default") {
      res.end(JSON.stringify({ id: "@cf/google/gemma-4-26b-a4b-it", label: "Gemma 4 26B" }));
      return;
    }
    if (url.pathname === "/api/health") {
      res.end(
        JSON.stringify({ configured: true, version: "test", fallbackAvailable: mode === "on" }),
      );
      return;
    }
    if (url.pathname === "/api/generate" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push(JSON.parse(raw));
      if (nextGenerate === "fail") {
        res.writeHead(503);
        res.end(JSON.stringify({ error: "Generation failed.", code: "fixture" }));
        return;
      }
      res.end(
        JSON.stringify(
          nextGenerate === "fallback"
            ? { html: DOC, model: "gemini-3.5-flash-lite", provider: "gemini" }
            : { html: DOC, model: "@cf/google/gemma-4-26b-a4b-it" },
        ),
      );
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (assets.has(path)) {
      res.setHeader(
        "content-type",
        path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html",
      );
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
const dir = await mkdtemp(join(tmpdir(), "liveward-consent-"));
const importFile = join(dir, "import.html");
await writeFile(importFile, DOC);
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
async function open(mode) {
  await send("Page.navigate", { url: origin + "/?mode=" + mode });
  await waitFor(
    () =>
      evaluate(
        "location.search === " +
          JSON.stringify("?mode=" + mode) +
          ' && document.querySelector("#health")?.textContent.startsWith("Pilot ready")',
      ),
    "Studio did not load in mode " + mode,
  );
  await evaluate(
    '(()=>{document.querySelector("#token").value="x".repeat(32);' +
      'document.querySelector("#prompt").value="A bakery website";' +
      'document.querySelector("#prompt").dispatchEvent(new Event("input"));})()',
  );
  await toBrief();
}
// The consent control sits beside the model choice in the Brief stage's
// options; a generation moves the Studio to the editor, so return first.
async function toBrief() {
  await evaluate(
    '(()=>{if(document.querySelector("#landing").hidden)document.querySelector("#homeButton").click();' +
      'if(document.querySelector("#options").hidden)document.querySelector("#optionsToggle").click();})()',
  );
}
const state = () =>
  evaluate(
    '(()=>{const c=document.querySelector("#allowFallback");const box=document.querySelector("#fallbackConsent");' +
      'const r=c.getBoundingClientRect();return {hidden:box.hidden,checked:c.checked,described:c.getAttribute("aria-describedby"),' +
      'notice:document.getElementById(c.getAttribute("aria-describedby"))?.textContent??"",label:c.labels[0]?.textContent??"",' +
      'left:r.left,right:r.right,width:r.width,viewport:innerWidth,status:document.querySelector("#status")?.textContent??""};})()',
  );
async function generateOnce() {
  const before = requests.length;
  await evaluate('document.querySelector("#generate").click()');
  await waitFor(() => requests.length > before, "No generate request was sent");
  await waitFor(
    () => evaluate('!document.querySelector("#generate").disabled'),
    "Studio stayed busy after generate",
  );
  return requests.at(-1);
}
async function tick() {
  await toBrief();
  await evaluate('document.querySelector("#allowFallback").click()');
}
// Refinement makes a candidate; discard it so the next refine is accepted.
async function refineOnce() {
  const before = requests.length;
  await evaluate(
    '(()=>{const r=document.querySelector("#refineInput");r.value="Make the hero warmer.";' +
      'r.dispatchEvent(new Event("input"));document.querySelector("#refine").click();})()',
  );
  await waitFor(() => requests.length > before, "No refine request was sent");
  await waitFor(
    () => evaluate('document.querySelector("#candidatePanel").hidden === false'),
    "Refinement candidate did not appear",
  );
  await evaluate('document.querySelector("#candidateDiscard").click()');
  return requests.at(-1);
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
    // Inactive provider: no consent control and no opt-in field is ever sent.
    await open("off");
    assert.equal((await state()).hidden, true);
    assert.equal("allowExternalFallback" in (await generateOnce()), false);

    await open("on");
    let s = await state();
    assert.equal(s.hidden, false, "consent shown when fallback is available");
    assert.equal(s.checked, false, "unchecked by default");
    assert.equal(s.described, "fallbackNotice");
    assert.match(s.notice, /Google Gemini|Google receives/);
    assert.match(s.notice.replace(/\s+/g, " "), /people at Google may read/);
    assert.match(s.notice.replace(/\s+/g, " "), /EEA \(which includes the EU\), Switzerland or UK/);
    const notice = s.notice.replace(/\s+/g, " ");
    assert.doesNotMatch(notice, /current draft/);
    assert.match(notice, /refining a draft never uses Gemini/);
    assert.match(notice, /may use what you send to train/);
    assert.match(
      notice,
      /daily compute is used up and the shared daily limit of 25 still has room/,
    );
    assert.match(s.label, /this request only/);
    assert.ok(s.width > 0 && s.left >= 0 && s.right <= width + 1, "checkbox fits the viewport");
    assert.equal("allowExternalFallback" in (await generateOnce()), false, "unchecked sends none");

    // Keyboard: Space on the focused checkbox ticks it.
    await toBrief();
    await evaluate('document.querySelector("#allowFallback").focus()');
    assert.equal(await evaluate("document.activeElement.id"), "allowFallback");
    const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...space });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...space });
    assert.equal((await state()).checked, true);

    // Checked covers exactly one request, and provenance is shown.
    nextGenerate = "fallback";
    assert.equal((await generateOnce()).allowExternalFallback, true);
    s = await state();
    assert.equal(s.checked, false, "cleared after a successful request");
    assert.match(s.status, /on Google Gemini\./);
    nextGenerate = "ok";
    assert.equal(
      "allowExternalFallback" in (await generateOnce()),
      false,
      "second request unticked",
    );

    // A failed request clears consent too.
    await tick();
    nextGenerate = "fail";
    assert.equal((await generateOnce()).allowExternalFallback, true);
    assert.equal((await state()).checked, false, "cleared after a failed request");
    nextGenerate = "ok";

    // Draft replacements clear it: sample, imported file, inserted artwork.
    await tick();
    await evaluate('document.querySelector("#sample").click()');
    assert.equal((await state()).checked, false, "loading the sample clears consent");
    await tick();
    const { root } = await send("DOM.getDocument");
    const { nodeId } = await send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "#import",
    });
    await send("DOM.setFileInputFiles", { nodeId, files: [importFile] });
    await waitFor(
      () => evaluate('document.querySelector("#status").textContent === "HTML imported."'),
      "import did not finish",
    );
    assert.equal((await state()).checked, false, "importing HTML clears consent");
    await tick();
    await evaluate(
      '(()=>{const a=document.querySelector("#artwork");a.value="botanical";a.dispatchEvent(new Event("change"));document.querySelector("#insertArtwork").click();})()',
    );
    assert.match((await state()).status, /artwork inserted/i);
    assert.equal((await state()).checked, false, "inserting artwork clears consent");
    // Ticked, then refine: refinement never sends the opt-in (LW115 Muse P1-3).
    await tick();
    assert.equal((await state()).checked, true);
    assert.equal(
      "allowExternalFallback" in (await refineOnce()),
      false,
      "a ticked refine sends no opt-in",
    );
    assert.equal(
      "allowExternalFallback" in (await refineOnce()),
      false,
      "refine after edits sends none",
    );

    // Context changes clear it: description edit, model change.
    await tick();
    assert.equal((await state()).checked, true);
    await evaluate(
      '(()=>{const p=document.querySelector("#prompt");p.value+=" with prices";p.dispatchEvent(new Event("input"));})()',
    );
    assert.equal((await state()).checked, false, "description change clears consent");
    await tick();
    await evaluate(
      '(()=>{const m=document.querySelector("#model");m.value="gemma";m.dispatchEvent(new Event("change"));})()',
    );
    s = await state();
    assert.equal(s.checked, false, "model change clears consent");
    assert.equal(s.hidden, true, "hidden for an explicit model");
    await evaluate('document.querySelector("#allowFallback").checked = true');
    assert.equal(
      "allowExternalFallback" in (await generateOnce()),
      false,
      "explicit model never sends the opt-in",
    );
    console.log("PASS: Studio fallback consent is per-request, cleared and gated at " + width);
  }
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
