// Headless-Chrome mounted evidence (Dec 21, local only).
// Serves ../public + a harness page with a mocked same-origin API
// (shared state in localStorage so two real tabs share one mock
// account), drives Chrome over CDP: real Back/Forward, two-tab
// account switch during a held Save, 390px touch-target measurement,
// keyboard Tab order, storage-denied UI. No live inference/network.
// Usage: node tests/chrome-evidence.mjs [chrome-binary]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const CHROME = process.argv[2] || "/opt/meta-chromium/chrome";

const harness = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/style.css"></head><body>
<main>
<div id="featureLibrary"><div class="feature-library-list" id="featureLibraryList">
<label><input type="checkbox"> Hero</label><label><input type="checkbox"> Gallery</label>
<label><input type="checkbox"> Contact</label></div></div>
</main>
<script>
window.__pageshow = [];
addEventListener("pageshow", (e) => { window.__pageshow.push({ persisted: e.persisted });
  try { localStorage.setItem("pageshow-log", JSON.stringify(window.__pageshow)); } catch {} });
const REF_A = "w1_" + "a".repeat(43), REF_B = "w1_" + "b".repeat(43);
if (!localStorage.getItem("srv")) localStorage.setItem("srv", JSON.stringify({
  identity: { epoch: 1, accountRef: REF_A, keyId: "k1", expiresAt: Date.now() + 3600000 } }));
const srv = () => JSON.parse(localStorage.getItem("srv"));
window.__gates = {};
window.__hold = (n) => { window.__gates[n] = {}; window.__gates[n].p = new Promise(r => window.__gates[n].release = r); };
window.__release = (n) => { window.__gates[n]?.release(); delete window.__gates[n]; };
window.__switch = () => { const s = srv();
  s.identity = { epoch: s.identity.epoch + 1, accountRef: REF_B, keyId: "k1", expiresAt: Date.now() + 3600000 };
  localStorage.setItem("srv", JSON.stringify(s)); };
window.__failSave = false;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
window.__fetch = async (url, opts = {}) => {
  const s = srv();
  if (url === "/api/workspace/account-binding") return json(200, { ...s.identity });
  const ref = opts.headers?.["X-Liveward-Account-Ref"];
  const bound = () => ref === s.identity.accountRef ? null : json(409, { error: "session_changed" });
  if (url === "/api/projects") return bound() ?? json(200, { epoch: s.identity.epoch, accountRef: s.identity.accountRef,
    projects: s.identity.accountRef === REF_A
      ? [{ projectId: "p-a", title: "Alpha site", revision: 3 }]
      : [{ projectId: "p-b", title: "Beta site", revision: 1 }] });
  if (url.endsWith("/draft")) { await window.__gates.save?.p;
    if (window.__failSave) throw new Error("network down");
    return bound() ?? json(200, { revision: JSON.parse(opts.body).baseRevision + 1 }); }
  if (url.endsWith("/history")) { await window.__gates.history?.p;
    return bound() ?? json(200, { projectId: "p-a", revisions: [{ revision: 3 }, { revision: 2 }] }); }
  return json(404, {});
};
</script>
<script type="module">
import { createStudioMount } from "/workspace-mount.mjs";
let html = "<h1>Alpha</h1>";
window.__setHtml = (h) => (html = h);
window.__m = createStudioMount({ document, fetchFn: window.__fetch,
  flags: { WORKSPACE_MOUNT_ENABLED: "true" }, events: window,
  getDraftHtml: () => html, autosaveMs: 60000, receiptCheck: async () => ({ kind: "not_saved" }) });
window.__createMount = createStudioMount;
window.__ready = true;
</script></body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/harness.html") {
      res.setHeader("content-type", "text/html");
      return res.end(harness);
    }
    if (url.pathname === "/other.html") {
      res.setHeader("content-type", "text/html");
      return res.end("<!doctype html><title>other</title><p>other page</p>");
    }
    const file = path.join(pub, url.pathname);
    const body = await readFile(file);
    res.setHeader("content-type", url.pathname.endsWith(".css") ? "text/css" : "text/javascript");
    res.end(body);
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
    "--user-data-dir=/tmp/lw-chrome-evidence",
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
  chrome.on("exit", () => reject(new Error("chrome exited: " + buf)));
  setTimeout(() => reject(new Error("no DevTools ws: " + buf)), 15000);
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
async function tab(url) {
  const { result } = await send("Target.createTarget", { url });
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
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result?.result?.value;
  };
  const waitReady = async () => {
    for (let i = 0; i < 50; i++) {
      if (await ev("!!window.__ready")) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("not ready");
  };
  return { sid, ev, waitReady, send: (m, p) => send(m, p, sid) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const check = (name, ok, detail) => {
  results[name] = { ok: !!ok, detail };
};

try {
  const t1 = await tab(`${base}/harness.html`);
  await t1.waitReady();
  await t1.ev(`localStorage.removeItem("srv"); location.reload(); true`);
  await sleep(600);
  await t1.waitReady();
  await t1.ev(
    `(async () => { await __m.refreshIdentity(); await __m.refreshProjects(); return true; })()`,
  );
  check(
    "dashboard paints Alpha",
    await t1.ev(
      `document.querySelector("#workspaceProjectList").textContent.includes("Alpha site")`,
    ),
  );
  await t1.ev(`__m.open({projectId:"p-a",revision:3}); __setHtml("<h1>v2</h1>"); __m.edit(); true`);
  check(
    "dirty copy",
    (await t1.ev(`document.querySelector("#workspaceSaveStatus").textContent`)) ===
      "Unsaved changes",
  );
  await t1.ev(`__m.save()`);
  check(
    "saved copy after ack",
    (await t1.ev(`document.querySelector("#workspaceSaveStatus").textContent`)) === "Saved",
  );
  const hist = await t1.ev(
    `__m.history().then(h => h.stale + ":" + document.querySelector("#workspaceHistoryList").textContent)`,
  );
  check("history paints", hist.startsWith("false:") && hist.includes("Revision"), hist);

  // 390px touch targets + screenshot; 1440 sanity
  await t1.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(300);
  const sizes =
    await t1.ev(`[...document.querySelectorAll("#workspaceMount button, #featureLibrary .feature-library-list label")]
    .filter(el => !el.hidden && el.offsetParent !== null)
    .map(el => ({ label: el.textContent.trim(), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) }))`);
  check(
    "44px targets at 390",
    sizes.every((s) => s.w >= 44 && s.h >= 44),
    sizes,
  );
  const shot = await t1.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(
    new URL("../../studio-mounted-390-dec21.png", import.meta.url),
    Buffer.from(shot.result.data, "base64"),
  );
  await t1.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(200);
  check(
    "1440 mount visible",
    await t1.ev(`document.querySelector("#workspaceMount").offsetParent !== null`),
  );

  // keyboard Tab order through dashboard
  await t1.ev(`document.body.focus(); true`);
  const order = [];
  for (let i = 0; i < 12; i++) {
    await t1.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
    });
    await t1.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
    });
    await sleep(60);
    order.push(
      await t1.ev(
        `document.activeElement.id || document.activeElement.textContent.trim().slice(0,20)`,
      ),
    );
  }
  const idx = (s) => order.findIndex((o) => o.includes(s));
  check(
    "tab order project->Save->History",
    idx("Alpha") > -1 &&
      idx("Alpha") < idx("workspaceSave") &&
      idx("workspaceSave") < idx("workspaceHistory"),
    order,
  );

  // unknown-save copy in real DOM
  await t1.ev(`__setHtml("<h1>v3</h1>"); __m.edit(); window.__failSave = true; true`);
  await t1.ev(`__m.save().then(() => true)`);
  check(
    "unknown-save copy",
    (await t1.ev(`document.querySelector("#workspaceSaveStatus").textContent`)) ===
      "Check save status" && (await t1.ev(`!document.querySelector("#workspaceCheckSave").hidden`)),
  );
  await t1.ev(`window.__failSave = false; true`);
  await t1.ev(`__m.checkSaveStatus().then(() => true)`); // Dot gate: Check resolves receipt before any re-Save
  await t1.ev(`__m.save().then(() => true)`);
  check(
    "retry recovers to Saved",
    (await t1.ev(`document.querySelector("#workspaceSaveStatus").textContent`)) === "Saved",
  );

  // stale History held across Save (real timers/promises)
  await t1.ev(
    `__hold("history"); window.__heldH = __m.history(); __setHtml("<h1>v4</h1>"); __m.edit(); true`,
  );
  await t1.ev(`__m.save().then(() => true)`);
  await t1.ev(`__release("history"); true`);
  check(
    "stale history across save",
    (await t1.ev(`__heldH.then(h => h.stale && h.reason)`)) === "history_held_across_save",
  );

  // two real tabs: switch account in tab2 during held Save in tab1
  const t2 = await tab(`${base}/harness.html`);
  await t2.waitReady();
  await t1.ev(
    `__setHtml("<h1>v5</h1>"); __m.edit(); __hold("save"); window.__heldS = __m.save(); true`,
  );
  await sleep(200);
  await t2.ev(`__switch(); true`);
  await t2.ev(`__m.refreshIdentity().then(() => true)`); // announces via storage/BroadcastChannel
  await sleep(800);
  const tab1List = await t1.ev(`document.querySelector("#workspaceProjectList").textContent`);
  check(
    "tab1 repainted to Beta after tab2 switch",
    tab1List.includes("Beta site") && !tab1List.includes("Alpha"),
    tab1List.trim(),
  );
  await t1.ev(`__release("save"); true`);
  const heldReason = await t1.ev(`__heldS.then(r => r.reason)`);
  const tab1Status = await t1.ev(`document.querySelector("#workspaceSaveStatus").textContent`);
  check(
    "held save discarded, no fake Saved",
    heldReason === "identity_changed" && tab1Status !== "Saved",
    { heldReason, tab1Status },
  );

  // storage-denied UI in real DOM
  const denied =
    await t1.ev(`(() => { const d = document.createElement("div"); document.body.appendChild(d);
    const m = __createMount({ document: { documentElement: document.documentElement, body: d,
      createElement: (t) => document.createElement(t), querySelector: () => d },
      fetchFn: window.__fetch, flags: { WORKSPACE_MOUNT_ENABLED: "true" }, events: window,
      storage: { setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } }, channel: null });
    const note = d.querySelector("#workspaceStorageNote");
    return { denied: m.storageDenied, noteVisible: !note.hidden, note: note.textContent.slice(0, 60) }; })()`);
  check("storage-denied UI", denied.denied && denied.noteVisible, denied);

  // real Back/Forward: harness -> other -> back -> forward -> back
  await t1.ev(`localStorage.removeItem("pageshow-log"); true`);
  await t1.send("Page.navigate", { url: `${base}/other.html` });
  await sleep(700);
  const histNav = await t1.send("Page.getNavigationHistory", {});
  const entries = histNav.result.entries,
    cur = histNav.result.currentIndex;
  await t1.send("Page.navigateToHistoryEntry", { entryId: entries[cur - 1].id }); // Back
  await sleep(1200);
  const backState = await t1
    .ev(
      `({ url: location.pathname,
    list: document.querySelector("#workspaceProjectList")?.textContent ?? null,
    pageshow: JSON.parse(localStorage.getItem("pageshow-log") || "[]") })`,
    )
    .catch(() => null);
  check(
    "native Back returns + identity re-verified (Beta list, no Alpha)",
    backState &&
      backState.url === "/harness.html" &&
      backState.list?.includes("Beta") &&
      !backState.list?.includes("Alpha"),
    backState,
  );
  const histNav2 = await t1.send("Page.getNavigationHistory", {});
  await t1.send("Page.navigateToHistoryEntry", {
    entryId: histNav2.result.entries[histNav2.result.currentIndex + 1].id,
  }); // Forward
  await sleep(700);
  check("native Forward", (await t1.ev(`location.pathname`)) === "/other.html");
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
