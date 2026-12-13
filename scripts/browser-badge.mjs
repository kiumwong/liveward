// "Made with Liveward" badge placement in real Chromium (#131 review). Each
// hostile document is transformed twice by withBadge and served with the
// published-site CSP from a local server. The page must render exactly one
// visible badge inside the real body, keep the customer's text (including a
// paragraph with a similarly named attribute), and contain no link in the
// badge. A negative control applies the old raw-string insertion to the
// trailing-comment case and must render no badge, so a pass means the
// tokenizer fixed it rather than the harness missing it. Offline: no
// credentials, network or inference.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BADGE_HTML, withBadge } from "../src/badge.mjs";
import { SITE_CSP } from "../src/site-csp.mjs";

const CUSTOMER = '<p data-liveward-badge-note="keep">Customer note stays</p>';
const head = "<!doctype html><html><head><title>Badge</title></head>";
const CASES = {
  "trailing-comment": head + "<body><main>Hi</main>" + CUSTOMER + "</body></html><!-- </body> -->",
  "comment-in-body":
    head + "<body><main>Hi</main><!-- </body></html> -->" + CUSTOMER + "</body></html>",
  "script-and-textarea":
    head +
    '<body><main>Hi</main><textarea></body></textarea><script type="text/plain"></body></script>' +
    CUSTOMER +
    "</body></html>",
  "spoofed-badge":
    head + '<body><p data-liveward-badge="x">fake</p><main>Hi</main>' + CUSTOMER + "</body></html>",
  "implicitly-closed-badge":
    head +
    "<body><main>Hi</main><p data-liveward-badge>Made with Liveward" +
    CUSTOMER +
    "</body></html>",
  "no-body-tags": "<main>Hi</main>" + CUSTOMER,
  "unterminated-comment": head + "<body><main>Hi</main>" + CUSTOMER + "<!-- unfinished",
};
// The pre-fix insertion: last raw "</body>" in the string.
const naive = (html) => {
  const close = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  return close === -1 ? html + BADGE_HTML : html.slice(0, close) + BADGE_HTML + html.slice(close);
};
const pages = { "/control": naive(CASES["trailing-comment"]) };
for (const [name, html] of Object.entries(CASES)) pages["/" + name] = withBadge(withBadge(html));

const profile = mkdtempSync(join(tmpdir(), "liveward-badge-"));
let server, chrome, ws;
try {
  server = http.createServer((req, res) => {
    const body = pages[req.url];
    res.statusCode = body ? 200 : 404;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", SITE_CSP);
    res.end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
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
  // The sandboxed site can't run script, so inspect it from the DevTools side.
  const inspect = async (path) => {
    await send("Page.enable");
    const loaded = new Promise((resolve) => {
      const on = (event) => {
        if (JSON.parse(event.data).method === "Page.loadEventFired") {
          ws.removeEventListener("message", on);
          resolve();
        }
      };
      ws.addEventListener("message", on);
    });
    await send("Page.navigate", { url: origin + path });
    await loaded;
    const { result } = await send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const badges = [...document.querySelectorAll("[data-liveward-badge]")];
        const visible = badges.filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(b).display !== "none";
        });
        return {
          badges: badges.length,
          visible: visible.length,
          inBody: visible.every((b) => b.parentElement === document.body),
          text: visible.map((b) => b.textContent),
          links: badges.filter((b) => b.closest("a") || b.querySelector("a")).length,
          customer: document.querySelector("[data-liveward-badge-note]")?.textContent ?? null,
          main: document.querySelector("main")?.textContent ?? null,
        };
      })()`,
    });
    return result.value;
  };

  const control = await inspect("/control");
  assert.equal(control.visible, 0, "negative control: the old insertion hides the badge");
  for (const name of Object.keys(CASES)) {
    const r = await inspect("/" + name);
    assert.deepEqual(
      r,
      {
        badges: 1,
        visible: 1,
        inBody: true,
        text: ["Made with Liveward"],
        links: 0,
        customer: "Customer note stays",
        main: "Hi",
      },
      name,
    );
  }
  console.log(
    `PASS: badge placement in Chromium — ${Object.keys(CASES).length} hostile documents transformed twice under the site CSP; one visible badge in the body, customer text kept, no link; negative control hid the badge`,
  );
} finally {
  ws?.close();
  if (chrome) {
    const closed = new Promise((resolve) => chrome.once("close", resolve));
    chrome.kill();
    await closed;
  }
  server?.close();
  rmSync(profile, { recursive: true, force: true });
}
