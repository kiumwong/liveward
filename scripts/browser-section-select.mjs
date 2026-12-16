// Real Chromium check for the #180 selection bridge (src/section-select.mjs).
// The select preview runs in an opaque sandbox (allow-scripts, no
// allow-same-origin), as Dot's disposition requires. Checks: a real click and
// Enter post exactly { type, nonce, revisionId, sectionId } to the parent;
// the CTA link does not navigate; an injected script without the nonce does
// not run; the plain renderer output runs no script at all.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { renderRevision } from "../src/section-render.mjs";
import { renderSelectPreview } from "../src/section-select.mjs";

const revision = {
  id: "rev-sel",
  sectionContractVersion: 1,
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Fresh tea", body: "Daily", ctaLabel: "Menu", ctaTarget: "menu" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Scones" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
};
const nonce = "Test_nonce-0123456789abcd";
const preview = renderSelectPreview(revision, nonce);
const hostile = preview.html.replace(
  "</body>",
  "<script>parent.postMessage({hostile:true},'*')</script></body>",
);
const plain = renderRevision(revision).html.replace(
  "</body>",
  "<script>parent.postMessage({plain:true},'*')</script></body>",
);
const parentPage = (name) => `<!doctype html><html><body style="margin:0">
<iframe id="f" sandbox="allow-scripts" style="width:900px;height:1400px;border:0"></iframe>
<script type="module">
import { validSelectMessage } from "/section-select.js";
window.__raw = []; window.__accepted = [];
const f = document.getElementById("f");
addEventListener("message", (e) => {
  window.__raw.push(e.data);
  const id = validSelectMessage(e, { frameWindow: f.contentWindow, nonce: ${JSON.stringify(nonce)}, revisionId: "rev-sel", sectionIds: new Set(["hero", "menu", "contact"]) });
  if (id) window.__accepted.push(id);
});
f.srcdoc = await fetch("/${name}").then((r) => r.text());
window.__ready = true;
</script></body></html>`;
const { readFileSync } = await import("node:fs");
const pages = new Map([
  ["/select", preview.html],
  ["/hostile", hostile],
  ["/plain", plain],
  ["/parent-select", parentPage("select")],
  ["/parent-hostile", parentPage("hostile")],
  ["/parent-plain", parentPage("plain")],
  [
    "/section-select.js",
    readFileSync(new URL("../public/section-select.js", import.meta.url), "utf8"),
  ],
]);
const profile = mkdtempSync(join(tmpdir(), "lw-select-"));
let server, chrome, ws;
try {
  server = http.createServer((req, res) => {
    const text = pages.get(req.url);
    res.statusCode = text ? 200 : 404;
    res.setHeader(
      "Content-Type",
      req.url.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8",
    );
    res.end(text ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    // Keep the opaque-sandbox frame in this page's process so its execution
    // context is visible to this CDP session (not an out-of-process frame).
    "--disable-site-isolation-trials",
    "--disable-features=IsolateOrigins,site-per-process",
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
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1000,
    height: 1500,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Runtime.enable");
  const contexts = [];
  ws.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    if (data.method === "Runtime.executionContextCreated") contexts.push(data.params.context);
    if (data.method === "Runtime.executionContextDestroyed") {
      const i = contexts.findIndex((c) => c.id === data.params.executionContextId);
      if (i >= 0) contexts.splice(i, 1);
    }
  });
  const open = async (path) => {
    contexts.length = 0;
    await send("Page.navigate", { url: origin + path });
    for (let i = 0; !(await evaluate("window.__ready === true").catch(() => false)); i++) {
      if (i > 100) throw Error("parent did not load " + path);
      await delay(50);
    }
    await delay(300);
  };
  // The opaque-sandbox frame's default context: any default context that
  // is not the parent page's main frame.
  const frameContext = async () => {
    const { frameTree } = await send("Page.getFrameTree");
    const main = frameTree.frame.id;
    const ctx = contexts.filter((c) => c.auxData?.isDefault && c.auxData.frameId !== main).at(-1);
    if (!ctx) throw Error("no frame context");
    return ctx.id;
  };
  const inFrame = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      contextId: await frameContext(),
      returnByValue: true,
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  const clickAt = async (selector) => {
    const box = await inFrame(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+Math.min(r.height/2,20)};})()`,
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        x: box.x,
        y: box.y,
        button: "left",
        clickCount: 1,
      });
    await delay(150);
  };

  await open("/parent-select");
  assert.equal(
    await inFrame(
      'document.querySelectorAll("[data-section-id][tabindex=\\"0\\"][role=button]").length',
    ),
    3,
  );
  assert.equal(
    await inFrame('document.querySelector("#menu").getAttribute("aria-label")'),
    "Edit section: Menu",
  );
  await clickAt("#menu h2");
  assert.deepEqual(await evaluate("window.__raw"), [
    { type: "liveward-section-select", nonce, revisionId: "rev-sel", sectionId: "menu" },
  ]);
  assert.deepEqual(await evaluate("window.__accepted"), ["menu"]);
  // The CTA link selects its section and does not navigate the frame.
  await clickAt("#hero a");
  assert.deepEqual(await evaluate("window.__accepted"), ["menu", "hero"]);
  assert.equal(await inFrame("location.hash"), "", "CTA did not navigate");
  // Keyboard: focus a section and press Enter.
  await inFrame('document.querySelector("#contact").focus()');
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
  await delay(150);
  assert.deepEqual(await evaluate("window.__accepted"), ["menu", "hero", "contact"]);
  // Space selects too, without scrolling the page.
  await inFrame('document.querySelector("#menu").focus()');
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", {
      type,
      key: " ",
      code: "Space",
      windowsVirtualKeyCode: 32,
    });
  await delay(150);
  assert.deepEqual(await evaluate("window.__accepted"), ["menu", "hero", "contact", "menu"]);
  assert.equal(await inFrame("scrollY"), 0, "Space did not scroll");
  // Tab moves section to section: the hero's CTA link is not an extra stop.
  await inFrame('document.querySelector("#hero").focus()');
  const order = [];
  for (let i = 0; i < 2; i++) {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: "Tab",
        code: "Tab",
        windowsVirtualKeyCode: 9,
      });
    order.push(await inFrame("document.activeElement.id || document.activeElement.tagName"));
  }
  assert.deepEqual(order, ["menu", "contact"]);

  await open("/parent-hostile");
  await clickAt("#menu h2");
  assert.deepEqual(
    await evaluate("window.__raw.filter((m) => m && m.hostile)"),
    [],
    "non-nonce script blocked",
  );
  assert.deepEqual(await evaluate("window.__accepted"), ["menu"]);

  await open("/parent-plain");
  await delay(200);
  assert.deepEqual(await evaluate("window.__raw"), [], "plain renderer output runs no script");

  console.log(
    "PASS: section select bridge in an opaque sandbox — click, CTA without navigation, Enter, Space, section-only Tab order, nonce-only script, plain output inert",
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
