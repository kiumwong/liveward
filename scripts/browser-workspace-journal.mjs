// Real browser IndexedDB regression for the unmounted workspace journal.
// Only a loopback fixture, synthetic identifiers and metadata; no inference.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const journalModules = new Map();
for (const name of [
  "studio-client-mode.mjs",
  "studio-journal.mjs",
  "studio-bound-journal.mjs",
  "studio-bound-client.mjs",
  "studio-bound-transport.mjs",
  "studio-save-client.mjs",
  "studio-binding-controller.mjs",
  "studio-buffer.mjs",
  "document.mjs",
]) {
  journalModules.set(
    "/" + name,
    await readFile(new URL("../src/workspace/" + name, import.meta.url)),
  );
}
const server = http.createServer((req, res) => {
  const path = req.url === "/journal.mjs" ? "/studio-journal.mjs" : req.url;
  if (journalModules.has(path)) {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    res.end(journalModules.get(path));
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
      () =>
        evaluate(
          "location.href === " +
            JSON.stringify(origin + "/") +
            " && document.readyState === 'complete'",
        ).catch(() => false),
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
  // Real IndexedDB account-scoped journal on the same origin. Same project
  // ID intentionally reused across accounts to prove local partitioning.
  const scopedSetup = `
    const {createStudioBindingController}=await import("/studio-binding-controller.mjs");
    const {captureBoundWorkspaceJournal}=await import("/studio-bound-journal.mjs");
    let owner="A";
    const controller=createStudioBindingController({mode:"test",hide:()=>{},
      readBinding:async()=>({status:"authenticated",accountRef:"w1_"+owner.repeat(43),
        expiresAt:new Date(Date.now()+60000).toISOString()})});
    const switchTo=async x=>{owner=x;await controller.refresh()};
    const capture=()=>captureBoundWorkspaceJournal({mode:"test",controller,indexedDB,name:"lw-test-bound-recovery"});
    const record={projectId:"11111111-1111-4111-8111-111111111111",
      operationId:"22222222-2222-4222-8222-222222222222",baseRevisionId:null,
      draftVersion:0,contentHash:"a".repeat(64)};
    const other="33333333-3333-4333-8333-333333333333";
  `;
  const scoped = await evaluate(`(async()=>{
    ${scopedSetup}
    await switchTo("A");
    const a=await capture(), second=await capture();
    const winners=await Promise.all([a.reserve({...record,html:"private"}),second.reserve(record)]);
    const saved=await a.read(record.projectId);
    await switchTo("B");
    let staleRejected=false;
    try{await a.read(record.projectId)}catch{staleRejected=true}
    const b=await capture();
    const foreign=await b.read(record.projectId);
    const foreignClear=await b.clear(record.projectId,record.operationId);
    const bReserved=await b.reserve({...record,operationId:other});
    await switchTo("A");
    const fresh=await capture();
    const sameOwner=await fresh.read(record.projectId);
    await fresh.close();
    controller.dispose();
    return {winners,saved,staleRejected,foreign,foreignClear,bReserved,sameOwner};
  })()`);
  assert.deepEqual(scoped.winners.sort(), [false, true]);
  assert.equal(scoped.saved.operationId, "22222222-2222-4222-8222-222222222222");
  assert.equal(Object.hasOwn(scoped.saved, "html"), false);
  assert.equal(scoped.staleRejected, true);
  assert.equal(scoped.foreign, null);
  assert.equal(scoped.foreignClear, false);
  assert.equal(scoped.bReserved, true);
  assert.deepEqual(scoped.sameOwner, scoped.saved);
  await openFixture();
  const scopedRestored = await evaluate(`(async()=>{
    ${scopedSetup}
    await switchTo("B");
    const b=await capture();
    const restoredB=await b.read(record.projectId);
    const clearedB=await b.clear(record.projectId,other);
    await switchTo("A");
    const a=await capture();
    const restoredA=await a.read(record.projectId);
    const clearedA=await a.clear(record.projectId,record.operationId);
    await a.close();controller.dispose();
    return {restoredB,clearedB,restoredA,clearedA};
  })()`);
  assert.equal(scopedRestored.restoredB.operationId, "33333333-3333-4333-8333-333333333333");
  assert.equal(scopedRestored.clearedB, true);
  assert.deepEqual(scopedRestored.restoredA, scoped.saved);
  assert.equal(scopedRestored.clearedA, true);
  console.log(
    "PASS: actual IndexedDB owner isolation, stale lease refusal, same-owner recovery and reload",
  );
  const denied = await evaluate(`(async()=>{
    ${scopedSetup}
    const {captureBoundWorkspaceClient}=await import("/studio-bound-client.mjs");
    await switchTo("A");
    const prefix="lw-test-storage-version";
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("liveward:workspace-journal:v1:w1_"+"A".repeat(43)));
    const name=prefix+"-owner-"+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
    // Real IndexedDB VersionError: existing newer schema must not be
    // overwritten or silently replaced by an in-memory journal.
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open(name,2);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    db.close();
    const calls=[];
    const lease=await captureBoundWorkspaceClient({mode:"test",controller,indexedDB,name:prefix,
      allowTransfer:()=>true,transport:async(path,init)=>{
        calls.push(init.method);
        return Response.json({project:{id:record.projectId,revisionId:null,draftVersion:0,revision:null}});
      }});
    const editor=document.createElement("textarea");editor.value="<html><body>Local</body></html>";
    const save=await lease.client.save({projectId:record.projectId,baseRevisionId:null,draftVersion:0,html:editor.value});
    const check=await lease.client.check(record.projectId);
    const callsBeforeReopen=calls.slice();
    const reopen=await lease.client.reopen(record.projectId);
    await lease.close();controller.dispose();
    const version=await new Promise((resolve,reject)=>{
      const req=indexedDB.open(name);req.onsuccess=()=>{resolve(req.result.version);req.result.close()};req.onerror=()=>reject(req.error);
    });
    return {save,check,callsBeforeReopen,calls,reopen:reopen.status,editor:editor.value,version};
  })()`);
  assert.deepEqual(denied.save, { status: "storage_unavailable" });
  assert.deepEqual(denied.check, { status: "storage_unavailable" });
  assert.deepEqual(denied.callsBeforeReopen, []);
  assert.deepEqual(denied.calls, ["GET"]);
  assert.equal(denied.reopen, "empty");
  assert.equal(denied.editor, "<html><body>Local</body></html>");
  assert.equal(denied.version, 2);
  console.log(
    "PASS: real IndexedDB VersionError refuses untracked Save/Check and preserves local edits and schema",
  );
  const getterDenied = await evaluate(`(async()=>{
    ${scopedSetup}
    const {captureBoundWorkspaceClient}=await import("/studio-bound-client.mjs");
    await switchTo("A");
    let reads=0;const calls=[];
    const lease=await captureBoundWorkspaceClient({mode:"test",controller,name:"lw-test-getter-denial",
      readIndexedDB:()=>{reads++;throw new DOMException("Synthetic denied getter","SecurityError")},
      allowTransfer:()=>true,transport:async(path,init)=>{
        calls.push(init.method);
        return Response.json({project:{id:record.projectId,revisionId:null,draftVersion:0,revision:null}});
      }});
    const editor=document.createElement("textarea");editor.value="<html><body>Local edits</body></html>";
    const save=await lease.client.save({projectId:record.projectId,baseRevisionId:null,draftVersion:0,html:editor.value});
    const check=await lease.client.check(record.projectId);
    const reopen=await lease.client.reopen(record.projectId);
    await lease.close();controller.dispose();
    return {save,check,reopen:reopen.status,reads,calls,editor:editor.value};
  })()`);
  assert.deepEqual(getterDenied, {
    save: { status: "storage_unavailable" },
    check: { status: "storage_unavailable" },
    reopen: "empty",
    reads: 1,
    calls: ["GET"],
    editor: "<html><body>Local edits</body></html>",
  });
  console.log("PASS: simulated browser IndexedDB getter denial fails closed before save or check");
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
