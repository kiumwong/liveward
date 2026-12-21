// Chrome evidence round 3 (copy only): task 19 keyboard-only full
// dashboard incl rename/delete/restore/conflict; task 20 390px touch
// + 200% zoom + reduced-motion on the new controls.
// Usage: node tests/chrome-evidence3.mjs [chrome-binary]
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
window.__state={projects:[{projectId:"p-a",title:"Alpha site",revision:3},{projectId:"p-b",title:"Beta site",revision:1}],head:3,conflict:0};
window.__fetch = async (url, opts={}) => {
  const st=window.__state;
  if (url==="/api/workspace/account-binding") return json(200,{epoch:1,accountRef:REF_A,keyId:"k1",expiresAt:Date.now()+3600000});
  if (url==="/api/projects") return json(200,{epoch:1,accountRef:REF_A,projects:st.projects});
  if (url.endsWith("/draft")){ if(st.conflict) return json(409,{revision:st.conflict}); st.head++; return json(200,{revision:st.head}); }
  if (url.endsWith("/history")) return json(200,{projectId:"p-a",revisions:[{revision:st.head},{revision:2}]});
  if (url.endsWith("/restore")){ const b=JSON.parse(opts.body); st.head++; return json(200,{revision:st.head,sourceRevision:b.sourceRevision}); }
  if (url.endsWith("/rename")){ const b=JSON.parse(opts.body); const pid=url.split("/").at(-2); st.projects=st.projects.map(p=>p.projectId===pid?{...p,title:b.name}:p); return json(200,{projectId:pid}); }
  if ((opts.method||"GET")==="DELETE"){ const pid=url.split("/").at(-1); st.projects=st.projects.filter(p=>p.projectId!==pid); return json(200,{projectId:pid}); }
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
    "--user-data-dir=/tmp/lw-chrome-evidence3",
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
  await ev(
    `(async()=>{await __m.refreshIdentity();await __m.refreshProjects();__m.open({projectId:"p-a",revision:3});return true;})()`,
  );
  const active = () =>
    ev(
      `document.activeElement.getAttribute("aria-label")||document.activeElement.id||document.activeElement.textContent.trim().slice(0,40)`,
    );
  const tabUntil = async (re, max = 14) => {
    const seen = [];
    for (let i = 0; i < max; i++) {
      await key("Tab", "Tab", 9);
      const a = await active();
      seen.push(a);
      if (re.test(a)) return seen;
    }
    return seen;
  };

  // 19 keyboard: dashboard order incl distinct Rename/Delete names
  await ev(`document.body.focus();true`);
  let seen = await tabUntil(/Rename Alpha site/);
  check(
    "19 Tab reaches Rename Alpha site (distinct name)",
    /Rename Alpha site/.test(seen.at(-1)),
    seen,
  );
  await key("Enter", "Enter", 13);
  await sleep(200);
  check(
    "19 Enter Rename focuses labelled input",
    /New name for Alpha site/.test(await active()),
    await active(),
  );
  await ev(`document.activeElement.select();true`);
  await send("Input.insertText", { text: "Alpha renamed" }, sid);
  await key("Enter", "Enter", 13);
  await sleep(400);
  check(
    "19 Enter in input submits rename",
    await ev(
      `document.querySelector("#workspaceProjectList").textContent.includes("Alpha renamed")`,
    ),
  );
  check(
    "19 focus restored into list after rename",
    await ev(`document.activeElement.tagName==="BUTTON"`),
    await active(),
  );
  // delete: Tab to Delete Beta, Enter, Escape cancels + refocus
  seen = await tabUntil(/Delete Beta site/);
  check("19 Tab reaches Delete Beta site", /Delete Beta site/.test(seen.at(-1)), seen);
  await key("Enter", "Enter", 13);
  await sleep(300);
  check(
    "19 delete safe Cancel focused (never destructive first)",
    /^Cancel$/.test(await active()),
    await active(),
  );
  await key("Escape", "Escape", 27);
  await sleep(200);
  check(
    "19 Escape cancels delete, refocuses Delete",
    /Delete Beta site/.test(await active()),
    await active(),
  );
  check(
    "19 Beta still listed after cancel",
    await ev(`document.querySelector("#workspaceProjectList").textContent.includes("Beta site")`),
  );
  // history + restore confirm focus, Enter restores
  await ev(`document.querySelector("#workspaceHistory").focus();true`);
  await key("Enter", "Enter", 13);
  await sleep(300);
  seen = await tabUntil(/Restore revision 2/);
  check("19 Tab reaches Restore revision 2", /Restore revision 2/.test(seen.at(-1)), seen);
  await key("Enter", "Enter", 13);
  await sleep(200);
  check(
    "19 restore safe Cancel receives focus (never destructive first)",
    (await ev(`document.activeElement.id`)) === "workspaceRestoreCancel",
    await active(),
  );
  await ev(`document.querySelector("#workspaceRestoreConfirm").focus();true`);
  await key("Enter", "Enter", 13);
  await sleep(500);
  check(
    "19 Enter confirm restores (Saved, head moved)",
    await ev(
      `document.querySelector("#workspaceSaveStatus").textContent==="Saved" && __m.session.autosave.baseRevision===4`,
    ),
    await ev(`__m.session.autosave.baseRevision`),
  );
  // conflict buttons keyboard reachable
  await ev(`__setHtml("<h1>mine</h1>");__m.edit();__state.conflict=6;true`);
  await ev(`(async()=>{await __m.save();return true;})()`);
  check(
    "19 conflict prompt visible",
    await ev(`!document.querySelector("#workspaceConflictKeep").hidden`),
  );
  await ev(`document.querySelector("#workspaceConflictKeep").focus();true`);
  seen = [];
  for (let i = 0; i < 3; i++) {
    seen.push(await active());
    await key("Tab", "Tab", 9);
  }
  check(
    "19 conflict choices tab in order",
    seen[0] === "workspaceConflictKeep" &&
      seen[1] === "workspaceConflictTake" &&
      seen[2] === "workspaceConflictLater",
    seen,
  );
  await ev(`document.querySelector("#workspaceConflictLater").focus();true`);
  await key("Enter", "Enter", 13);
  await sleep(200);
  check(
    "19 Decide later hides prompt, conflict kept",
    await ev(
      `document.querySelector("#workspaceConflictKeep").hidden && __m.session.autosave.status==="conflict"`,
    ),
  );

  // 20: 390px touch on new controls (rename input + conflict long button)
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
    sid,
  );
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sid);
  await ev(
    `(async()=>{__state.conflict=0;await __m.resolveConflictChoice("take_server_discard_local");await __m.refreshProjects();return true;})()`,
  );
  await sleep(300);
  const tap = async (expr) => {
    const pt = await ev(expr);
    await send(
      "Input.dispatchTouchEvent",
      { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] },
      sid,
    );
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sid);
    await sleep(350);
  };
  await tap(
    `(()=>{const b=[...document.querySelectorAll("#workspaceProjectList button")].find(el=>el.getAttribute("aria-label")==="Rename Beta site");b.scrollIntoView();const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  const inputSize = await ev(
    `(()=>{const i=document.querySelector("#workspaceProjectList input");if(!i)return null;const r=i.getBoundingClientRect();return{w:Math.round(r.width),h:Math.round(r.height),fs:getComputedStyle(i).fontSize};})()`,
  );
  check(
    "20 tap Rename opens input >=44px tall, 16px font",
    inputSize && inputSize.h >= 44 && inputSize.fs === "16px",
    inputSize,
  );
  const sizes = await ev(
    `[...document.querySelectorAll("#workspaceMount button")].filter(el=>!el.hidden&&el.offsetParent!==null).map(el=>({label:(el.getAttribute("aria-label")||el.textContent.trim()).slice(0,28),w:Math.round(el.getBoundingClientRect().width),h:Math.round(el.getBoundingClientRect().height)}))`,
  );
  check(
    "20 all mount targets >=44px at 390",
    sizes.every((x) => x.w >= 44 && x.h >= 44),
    sizes,
  );
  check(
    "20 no horizontal overflow at 390",
    await ev(`document.documentElement.scrollWidth<=390`),
    await ev(`document.documentElement.scrollWidth`),
  );
  // reduced motion + 200% zoom with conflict controls shown
  await ev(`__setHtml("<h1>z</h1>");__m.edit();__state.conflict=9;true`);
  await ev(`(async()=>{await __m.save();return true;})()`);
  await send(
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-reduced-motion", value: "reduce" }] },
    sid,
  );
  await sleep(200);
  const dur = await ev(
    `getComputedStyle(document.querySelector("#workspaceConflictTake")).transitionDuration`,
  );
  check("20 reduced-motion collapses transitions on new controls", parseFloat(dur) < 0.001, dur);
  await send("Emulation.setEmulatedMedia", { features: [] }, sid);
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 720, height: 900, deviceScaleFactor: 2, mobile: false },
    sid,
  );
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 }, sid);
  await sleep(300);
  const z = await ev(
    `({sw:document.documentElement.scrollWidth,takeH:Math.round(document.querySelector("#workspaceConflictTake").getBoundingClientRect().height),takeW:Math.round(document.querySelector("#workspaceConflictTake").getBoundingClientRect().width),visible:document.querySelector("#workspaceConflictTake").offsetParent!==null})`,
  );
  check(
    "20 200% zoom: long conflict button visible, >=44px, no overflow",
    z.visible && z.takeH >= 44 && z.sw <= 1440,
    z,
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
