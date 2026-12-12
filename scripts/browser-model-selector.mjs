// Real Studio selector regression. Local fixtures only; no Cloudflare calls.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import worker from "../src/worker.mjs";

const gemma = "@cf/google/gemma-4-26b-a4b-it";
const qwen = "@cf/qwen/qwen2.5-coder-32b-instruct";
const assets = new Map();
for (const name of [
  "index.html",
  "style.css",
  "app.js",
  "design.js",
  "content-csp.js",
  "reference-visual.js",
  "section-editor.js",
  "curated-photos.js",
  "curated-photos-data.js",
]) {
  assets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/model-default") {
      const mode = new URL(req.headers.referer || "http://localhost").searchParams.get("mode");
      const model = mode === "bad" ? "unsupported" : mode === "qwen" ? qwen : gemma;
      const response = await worker.fetch(new Request(url), { AI_MODEL: model });
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
      return;
    }
    if (url.pathname === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ configured: true, version: "test" }));
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (assets.has(path)) {
      const type = path.endsWith(".js")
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
const dir = await mkdtemp(join(tmpdir(), "liveward-selector-"));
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
async function open(mode, label) {
  await send("Page.navigate", { url: origin + "/?mode=" + mode });
  await waitFor(
    () =>
      evaluate(
        "location.search === " +
          JSON.stringify("?mode=" + mode) +
          ' && document.querySelector("#model")?.options[0].textContent === ' +
          JSON.stringify(label),
      ),
    "Studio did not render the expected label: " + label,
  );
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
    await open("gemma", "Default · Gemma 4 26B");
    const state = await evaluate(
      '(()=>{const s=document.querySelector("#model"); const b=s.getBoundingClientRect(); return {values:[...s.options].map(o=>o.value),value:s.value,label:s.labels[0].textContent,left:b.left,right:b.right,width:b.width,viewport:innerWidth};})()',
    );
    assert.deepEqual(state.values, ["auto", "gemma", "qwen", "glm", "gpt"]);
    assert.equal(state.value, "auto");
    assert.equal(state.label, "AI model");
    assert.equal(state.viewport, width);
    assert.ok(state.width > 0 && state.left >= 0 && state.right <= width + 1);
    await evaluate('document.querySelector("#model").focus()');
    assert.equal(await evaluate("document.activeElement.id"), "model");
    const key = { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    assert.equal(await evaluate('document.querySelector("#model").value'), "gemma");
    await open("qwen", "Default · Qwen 2.5 Coder");
    await open("bad", "Default · Unavailable");
    assert.equal(await evaluate('document.querySelector("#model").options.length'), 5);
    await open("gemma", "Default · Gemma 4 26B");
    console.log("PASS: Studio selector, keyboard, configured default and recovery at " + width);
  }
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
