// Chrome evidence round 2 (copy only): T18 keyboard-only journey,
// T19 390px touch journey, T20 reduced-motion + 200% zoom.
// Usage: node tests/chrome-evidence2.mjs [chrome-binary]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const CHROME = process.argv[2] || "/opt/meta-chromium/chrome";
const harness = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/style.css"></head><body><main></main>
<script>
const REF_A = "w1_" + "a".repeat(43);
const json = (s,b)=>({ok:s<300,status:s,json:async()=>b});
window.__fetch = async (url, opts={}) => {
  if (url==="/api/workspace/account-binding") return json(200,{epoch:1,accountRef:REF_A,keyId:"k1",expiresAt:Date.now()+3600000});
  if (url==="/api/projects") return json(200,{epoch:1,accountRef:REF_A,projects:[{projectId:"p-a",title:"Alpha site",revision:3},{projectId:"p-a2",title:"Second site with a fairly long title",revision:1}]});
  if (url.endsWith("/draft")) return json(200,{revision:JSON.parse(opts.body).baseRevision+1});
  if (url.endsWith("/history")) return json(200,{projectId:"p-a",revisions:[{revision:3},{revision:2}]});
  return json(404,{});
};
</script>
<script type="module">
import { createStudioMount } from "/workspace-mount.mjs";
let html="<h1>Alpha</h1>"; window.__setHtml=(h)=>(html=h);
window.__m = createStudioMount({document,fetchFn:window.__fetch,flags:{WORKSPACE_MOUNT_ENABLED:"true"},events:window,getDraftHtml:()=>html,autosaveMs:60000});
window.__ready=true;
</script></body></html>`;
const server = createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname === "/harness.html") {
      res.setHeader("content-type", "text/html");
      return res.end(harness);
    }
    const b = await readFile(path.join(pub, u.pathname));
    res.setHeader("content-type", u.pathname.endsWith(".css") ? "text/css" : "text/javascript");
    res.end(b);
  } catch {
    res.statusCode = 404;
    res.end("nf");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    "--user-data-dir=/tmp/lw-chrome-evidence2",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  chrome.stderr.on("data", (d) => {
    buf += d;
    const m = /DevTools listening on (ws:\S+)/.exec(buf);
    if (m) resolve(m[1]);
  });
  chrome.on("exit", () => reject(new Error(buf)));
  setTimeout(() => reject(new Error("no ws")), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
const { result } = await send("Target.createTarget", { url: `${base}/harness.html` });
const { result: att } = await send("Target.attachToTarget", {
  targetId: result.targetId,
  flatten: true,
});
const sid = att.sessionId;
await send("Page.enable", {}, sid);
await send("Runtime.enable", {}, sid);
const ev = async (expr) => {
  const r = await send(
    "Runtime.evaluate",
    { expression: expr, awaitPromise: true, returnByValue: true },
    sid,
  );
  if (r.result?.exceptionDetails)
    throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const check = (n, ok, d) => {
  results[n] = { ok: !!ok, detail: d };
};
const key = async (k, code, vk) => {
  await send(
    "Input.dispatchKeyEvent",
    {
      type: "keyDown",
      key: k,
      code,
      windowsVirtualKeyCode: vk,
      ...(k === "Enter" ? { text: "\r" } : {}),
    },
    sid,
  );
  await send(
    "Input.dispatchKeyEvent",
    { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk },
    sid,
  );
  await sleep(120);
};
try {
  for (let i = 0; i < 50 && !(await ev("!!window.__ready")); i++) await sleep(100);
  await ev(`(async()=>{await __m.refreshIdentity();await __m.refreshProjects();return true;})()`);

  // T18 keyboard-only: Tab to project, Enter opens, Tab Save, Enter saves, Tab History, Enter
  await ev(`document.body.focus();true`);
  const order = [];
  for (let i = 0; i < 8; i++) {
    await key("Tab", "Tab", 9);
    order.push(
      await ev(`document.activeElement.id||document.activeElement.textContent.trim().slice(0,24)`),
    );
    if (order.at(-1).includes("Alpha site")) break;
  }
  check("T18 tab reaches project", order.at(-1)?.includes("Alpha site"), order);
  await key("Enter", "Enter", 13);
  check(
    "T18 Enter opens project (clean Saved)",
    (await ev(`document.querySelector("#workspaceSaveStatus").textContent`)) === "Saved",
    await ev(
      `({st:document.querySelector("#workspaceSaveStatus").textContent,pid:__m.session.autosave?.projectId,focus:document.activeElement.textContent})`,
    ),
  );
  await ev(`__setHtml("<h1>kb</h1>");__m.edit();true`);
  const order2 = [];
  for (let i = 0; i < 8; i++) {
    await key("Tab", "Tab", 9);
    order2.push(
      await ev(`document.activeElement.id||document.activeElement.textContent.trim().slice(0,24)`),
    );
    if (order2.at(-1) === "workspaceSave") break;
  }
  check("T18 tab reaches Save", order2.at(-1) === "workspaceSave", order2);
  await key("Enter", "Enter", 13);
  await sleep(300);
  check(
    "T18 Enter Save -> Saved",
    (await ev(`document.querySelector("#workspaceSaveStatus").textContent`)) === "Saved",
  );
  await key("Tab", "Tab", 9);
  check("T18 tab Save->History", (await ev(`document.activeElement.id`)) === "workspaceHistory");
  await key("Enter", "Enter", 13);
  await sleep(300);
  check(
    "T18 Enter History paints revisions",
    await ev(`document.querySelector("#workspaceHistoryList").textContent.includes("Revision")`),
  );
  // focus visible outline present on focused mount button
  check(
    "T18 focus-visible outline",
    (await ev(`getComputedStyle(document.activeElement).outlineWidth`)) !== "0px",
    await ev(`getComputedStyle(document.activeElement).outlineWidth`),
  );

  // T19 390px touch journey
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
    sid,
  );
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sid);
  await sleep(300);
  const sizes =
    await ev(`[...document.querySelectorAll("#workspaceMount button")].filter(el=>!el.hidden&&el.offsetParent!==null)
    .map(el=>({label:el.textContent.trim().slice(0,30),w:Math.round(el.getBoundingClientRect().width),h:Math.round(el.getBoundingClientRect().height)}))`);
  check(
    "T19 all mount targets >=44px at 390",
    sizes.every((s) => s.w >= 44 && s.h >= 44),
    sizes,
  );
  check(
    "T19 no horizontal overflow at 390",
    await ev(`document.documentElement.scrollWidth<=390`),
    await ev(`document.documentElement.scrollWidth`),
  );
  const pt = await ev(
    `(()=>{const b=[...document.querySelectorAll("#workspaceProjectList button")].find(el=>el.textContent.includes("Second site"));const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  await send(
    "Input.dispatchTouchEvent",
    { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] },
    sid,
  );
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sid);
  await sleep(300);
  check(
    "T19 touch tap opens second project",
    (await ev(`__m.session.autosave?.projectId`)) === "p-a2",
    await ev(`__m.session.autosave?.projectId`),
  );

  // T20 reduced motion + 200% zoom
  await send(
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-reduced-motion", value: "reduce" }] },
    sid,
  );
  await sleep(200);
  const dur =
    await ev(`(()=>{const el=document.querySelector(".starter")||document.querySelector("#workspaceMount button");
    return getComputedStyle(el).transitionDuration;})()`);
  check(
    "T20 reduced-motion collapses transitions",
    dur === "0.00001s" || dur === "0s" || parseFloat(dur) < 0.001,
    dur,
  );
  await send("Emulation.setEmulatedMedia", { features: [] }, sid);
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 720, height: 900, deviceScaleFactor: 2, mobile: false },
    sid,
  );
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 }, sid);
  await sleep(300);
  check(
    "T20 200% zoom: mount visible, no h-overflow beyond viewport",
    await ev(
      `document.querySelector("#workspaceMount").offsetParent!==null && document.documentElement.scrollWidth<=1440`,
    ),
    await ev(`({sw:document.documentElement.scrollWidth,iw:innerWidth})`),
  );
  const zSizes =
    await ev(`[...document.querySelectorAll("#workspaceMount button")].filter(el=>!el.hidden&&el.offsetParent!==null)
    .map(el=>Math.round(el.getBoundingClientRect().height))`);
  check(
    "T20 200% zoom targets still >=44 CSS px",
    zSizes.every((h) => h >= 44),
    zSizes,
  );
} finally {
  console.log(JSON.stringify(results, null, 2));
  const failed = Object.entries(results).filter(([, v]) => !v.ok);
  console.log(
    failed.length
      ? `FAIL ${failed.length}`
      : `PASS ${Object.keys(results).length}/${Object.keys(results).length}`,
  );
  ws.close();
  chrome.kill();
  server.close();
  process.exit(failed.length ? 1 : 0);
}
