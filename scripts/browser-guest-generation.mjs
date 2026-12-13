// Studio guest generation in Chromium: without the pilot token, when the
// server reports guestGeneration, Create sends one tokenless request with
// the mutation header and the default model, and shows typed refusals.
// Local stub API only: no Cloudflare or provider calls.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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
        JSON.stringify({ configured: true, version: "test", guestGeneration: mode !== "off" }),
      );
      return;
    }
    if (url.pathname === "/api/auth/session") {
      if (mode === "down") {
        res.writeHead(503);
        res.end(JSON.stringify({ status: "unavailable" }));
        return;
      }
      res.end(JSON.stringify({ status: mode === "signedin" ? "authenticated" : "anonymous" }));
      return;
    }
    if (url.pathname === "/api/generate" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push({ body: JSON.parse(raw), headers: req.headers });
      if (nextGenerate === "used") {
        res.writeHead(429);
        res.end(
          JSON.stringify({
            error: "You've used your free generation for today. Sign in to keep creating.",
            code: "guest_used",
          }),
        );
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
    '(()=>{const p=document.querySelector("#prompt");p.value="A bakery website";p.dispatchEvent(new Event("input"));})()',
  );
}
const text = (sel) => evaluate("document.querySelector(" + JSON.stringify(sel) + ").textContent");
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
    // Guest generation off: Create opens Pilot access and sends nothing.
    await open("off");
    const before = requests.length;
    await evaluate('document.querySelector("#generate").click()');
    await delay(300);
    assert.equal(requests.length, before, "no request without the token when guests are off");
    assert.match(await text("#status"), /founder pilot token/);
    // Guest generation on: one tokenless request, default model, with the header.
    await open("on");
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#creationHint").textContent.includes("1 free website today")',
        ),
      "guest hint did not appear",
    );
    await evaluate(
      '(()=>{const m=document.querySelector("#model");m.value="qwen";m.dispatchEvent(new Event("change"));})()',
    );
    nextGenerate = "ok";
    const sent = await generateOnce();
    assert.equal(sent.headers.authorization, undefined, "no token is sent");
    assert.equal(sent.headers["x-liveward-mutation"], "1");
    assert.equal(sent.headers["content-type"], "application/json");
    assert.equal(sent.body.model, "auto", "guests always use the default model");
    assert.deepEqual(sent.body.references, []);
    assert.equal(sent.body.html, undefined);
    assert.match(await text("#status"), /Website generated/);
    // The second try is refused by the server; the message is shown.
    await open("on");
    nextGenerate = "used";
    await generateOnce();
    assert.match(await text("#status"), /used your free generation/);
    // Signed in, or the session can't be read: no request, no sign-in prompt.
    for (const [mode, message] of [
      ["signedin", /You're signed in/],
      ["down", /couldn't check your sign-in/],
    ]) {
      await open(mode);
      await delay(500);
      const count = requests.length;
      await evaluate('document.querySelector("#generate").click()');
      await delay(300);
      assert.equal(requests.length, count, mode + ": no generate request");
      assert.match(await text("#status"), message);
      assert.match(await text("#creationHint"), message);
      assert.equal(
        await evaluate('document.querySelector("#profilePanel").hidden'),
        true,
        mode + ": no sign-in or token prompt",
      );
    }
    console.log(
      "PASS: Studio guest generation — off gate, tokenless default-model request, typed refusal, signed-in and unknown sessions never prompt or send at " +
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
