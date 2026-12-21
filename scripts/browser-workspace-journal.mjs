// Real browser IndexedDB regression for the unmounted workspace journal.
// Only a loopback fixture, synthetic identifiers and metadata; no inference.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const journalModule = await readFile(
  new URL("../src/workspace/studio-journal.mjs", import.meta.url),
);
const server = http.createServer((req, res) => {
  if (req.url === "/journal.mjs") {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    res.end(journalModule);
  } else if (req.url === "/" || req.url === "/?phase=2") {
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end("<!doctype html><title>Local workspace journal test</title>");
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const dir = await mkdtemp(join(tmpdir(), "liveward-workspace-journal-"));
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
  const data = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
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
  async function openFixture() {
    await send("Page.navigate", { url: origin + "/" });
    await waitFor(
      () => evaluate("location.origin === " + JSON.stringify(origin)).catch(() => false),
      "Local fixture did not navigate",
    );
  }
  await openFixture();
  const reserved = await evaluate(`
    (async () => {
      const { createWorkspaceJournal } = await import("/journal.mjs");
      const config = { indexedDB, name: "lw-test-recovery", mode: "test" };
      const a = createWorkspaceJournal(config);
      const b = createWorkspaceJournal(config);
      const record = {
        projectId: "fixture-project", operationId: "original-operation",
        baseRevisionId: null, draftVersion: 0, contentHash: "fixture-hash",
        html: "must not be stored",
      };
      const winners = await Promise.all([a.reserve(record), b.reserve(record)]);
      const stored = await a.read(record.projectId);
      const wrongClear = await b.clear(record.projectId, "different-operation");
      await a.close(); await b.close();
      return { winners, stored, wrongClear };
    })()
  `);
  assert.deepEqual(reserved.winners.sort(), [false, true]);
  assert.equal(reserved.stored.operationId, "original-operation");
  assert.equal(Object.hasOwn(reserved.stored, "html"), false);
  assert.equal(reserved.wrongClear, false);
  await send("Page.navigate", { url: origin + "/?phase=2" });
  await waitFor(
    () =>
      evaluate("location.search === '?phase=2' && document.readyState === 'complete'").catch(
        () => false,
      ),
    "Local fixture reload failed",
  );
  const restored = await evaluate(`
    (async () => {
      const { createWorkspaceJournal } = await import("/journal.mjs");
      const j = createWorkspaceJournal({ indexedDB, name: "lw-test-recovery", mode: "test" });
      const record = await j.read("fixture-project");
      const cleared = await j.clear("fixture-project", "original-operation");
      const empty = await j.read("fixture-project");
      await j.close();
      return { record, cleared, empty };
    })()
  `);
  assert.deepEqual(restored.record, reserved.stored);
  assert.equal(restored.cleared, true);
  assert.equal(restored.empty, null);
  console.log(
    "PASS: browser workspace journal reserves once, stores metadata only and survives reload",
  );
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
