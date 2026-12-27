// Loopback-only browser + real local Workerd/D1 acceptance fixture.
// The fixture mounts the save controller, not the production Studio UI.
// No production traffic, AI inference, real accounts or user uploads.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare } from "miniflare";
import { digestToken } from "../src/auth/session.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

const authority = "https://studio.example.invalid";
const now = 1_800_000_000_000;
const tokens = {
  desktop: "A".repeat(43),
  phone: "C".repeat(42) + "A",
  renewed: "D".repeat(42) + "A",
  foreign: "B".repeat(42) + "A",
  replay: "F".repeat(42) + "A",
  exit: "G".repeat(42) + "A",
  exitRenewed: "H".repeat(42) + "A",
};
const payload = "<html><body><h1>Exact workspace 🍵</h1></body></html>";
const updatedPayload = "<html><body><h1>Updated workspace 🍵</h1></body></html>";
const root = await mkdtemp(join(tmpdir(), "liveward-workspace-browser-db-"));
const mf = new Miniflare({
  resourcePersistencePath: join(root, "data"),
  unsafeDevRegistryPath: join(root, "registry"),
  workers: [
    {
      config: {
        name: "workspace-browser-roundtrip",
        compatibilityDate: "2025-05-05",
        env: { DB: { type: "d1", id: "workspace-browser-roundtrip" } },
        manifest: {
          mainModule: "index.mjs",
          modules: {
            "index.mjs": {
              type: "esm",
              contents: "export default{fetch(){return new Response()}}",
            },
          },
        },
      },
    },
  ],
  cf: false,
});
const db = await mf.getD1Database("DB");
await db.batch(
  [...googleAccountSchema, ...workspaceSchema, ...sectionRevisionSchema].map((sql) =>
    db.prepare(sql),
  ),
);
for (const account of ["fixture-owner", "fixture-other"]) {
  await db
    .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
    .bind(account, account)
    .run();
}
for (const [device, token] of Object.entries(tokens)) {
  await db
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .bind(
      await digestToken(token),
      device === "foreign" ? "fixture-other" : "fixture-owner",
      now + 60000,
    )
    .run();
}
const store = createD1WorkspaceStore(db);
const revisions = createRevisionStore(db);
const created = await store.create({
  sessionDigest: await digestToken(tokens.desktop),
  now,
  operationId: crypto.randomUUID(),
  title: "Fixture site",
  brief: "Synthetic only",
});
assert.equal(created.status, "ok");
const projectId = created.project.id;
const handle = createWorkspaceHttp({
  mode: "test",
  studioOrigin: authority,
  store,
  revisions,
  clock: () => now,
});
const modules = new Map();
for (const name of [
  "studio-client-mode.mjs",
  "studio-save-client.mjs",
  "studio-journal.mjs",
  "document.mjs",
  "studio-binding-controller.mjs",
  "studio-buffer.mjs",
]) {
  modules.set("/" + name, await readFile(new URL("../src/workspace/" + name, import.meta.url)));
}
const ui = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local workspace acceptance</title><style>body{font:16px sans-serif;margin:16px}
textarea{display:block;width:100%;box-sizing:border-box;height:160px}button{margin:4px}</style></head>
<body><h1>Workspace fixture</h1><label for="draft">Draft HTML</label><textarea id="draft"></textarea>
<button id="save">Save</button><button id="check">Check save status</button><button id="reopen">Reopen</button>
<button id="exit">Leave private workspace</button>
<p role="status" id="status">ready</p><script type="module" src="/fixture.mjs"></script></body></html>`;
const fixture = `
import {createStudioSaveClient} from "/studio-save-client.mjs";
import {createWorkspaceJournal} from "/studio-journal.mjs";
const projectId = ${JSON.stringify(projectId)};
const journal = createWorkspaceJournal({indexedDB,name:"lw-test-roundtrip",mode:"test"});
// Drop one successful response at the client transport boundary. Closing a
// TCP connection is not deterministic: Chromium can transparently replay it.
const replayMode=new URLSearchParams(location.search).get("device")==="replay";
let loseAck=!replayMode;
let droppedAck=0;
let appPosts=0;
const transport=async(path,init)=>{
  if(init.method==="POST")document.body.dataset.appPosts=String(++appPosts);
  const response=await fetch(path,init);
  if(replayMode&&init.method==="POST"&&response.status===200){
    const first=await response.clone().json();
    const second=await fetch(path,init);
    const repeated=await second.clone().json();
    if(second.status!==200||first.revisionId!==repeated.revisionId||first.draftVersion!==repeated.draftVersion)
      throw Error("Transport replay did not return the original receipt");
    document.body.dataset.replayed="true";
    return second;
  }
  if(loseAck&&init.method==="POST"&&response.status===200){
    loseAck=false;
    await response.arrayBuffer();
    droppedAck++;
    document.body.dataset.droppedAck=String(droppedAck);
    throw Error("Synthetic lost acknowledgment");
  }
  return response;
};
let sessionActive=true;
const client = createStudioSaveClient({mode:"test",journal,transport,
  contextIsCurrent:()=>sessionActive,
  allowTransfer:html=>html===(replayMode?${JSON.stringify(updatedPayload)}:${JSON.stringify(payload)})});
const draft=document.querySelector("#draft"), status=document.querySelector("#status");
let baseRevisionId=null,draftVersion=0;
// Local fixture only: hide bytes immediately even when network or storage
// is unavailable. Server revocation is a separate action in the test harness.
function leave(reason){
  sessionActive=false;
  draft.value="";baseRevisionId=null;draftVersion=0;
  for(const id of ["draft","save","check","reopen","exit"])document.querySelector("#"+id).disabled=true;
  status.textContent=reason;
}
function show(result){
  if(!sessionActive)return;
  if(result.status==="session_ended"||result.status==="session_changed")leave(result.status);
  else status.textContent=result.status;
}
document.querySelector("#exit").onclick=()=>leave("left_locally");
document.querySelector("#save").onclick=async()=>{
  const result=await client.save({projectId,baseRevisionId,draftVersion,html:draft.value});
  show(result);
};
document.querySelector("#check").onclick=async()=>{
  const result=await client.check(projectId);
  show(result);
};
document.querySelector("#reopen").onclick=async()=>{
  const result=await client.reopen(projectId);
  if(sessionActive&&result.status==="ok"){
    baseRevisionId=result.project.revisionId;draftVersion=result.project.draftVersion;
    draft.value=result.project.revision.html;
  }
  show(result);
};
document.body.dataset.ready="true";
`;
const bindingUi = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><label for="private-draft">Private draft</label><textarea id="private-draft" hidden disabled></textarea>
<iframe id="private-preview" title="Private preview" sandbox="" hidden></iframe>
<p id="binding-status" role="status">hidden</p><script type="module" src="/binding-fixture.mjs"></script></body></html>`;
const bindingFixture = `
import {createStudioBindingController,connectStudioBindingLifecycle} from "/studio-binding-controller.mjs";
const draft = document.querySelector("#private-draft");
const preview = document.querySelector("#private-preview");
const status = document.querySelector("#binding-status");
const projectId = ${JSON.stringify(projectId)};
const sample = ${JSON.stringify(payload)};
let pendingRead;
const controller = createStudioBindingController({
  mode:"test",
  readBinding:()=>new Promise(resolve=>{pendingRead=resolve;}),
  hide:()=>{
    draft.value="";draft.hidden=true;draft.disabled=true;
    preview.removeAttribute("srcdoc");preview.hidden=true;
    status.textContent="hidden";
  }
});
function display(html){
  draft.value=html;draft.hidden=false;draft.disabled=false;
  preview.srcdoc=html;preview.hidden=false;
}
const signal=new BroadcastChannel("lw-fixture-signout");
const lifecycle=connectStudioBindingLifecycle({
  mode:"test",controller,page:window,visibility:document,signoutSignal:signal,
  onBinding:handle=>{
    const saved=handle.read(projectId);
    if(saved.status==="ok")display(saved.draft.html);
    status.textContent="authenticated";
  }
});
window.startBinding=()=>{void lifecycle.refresh();};
window.finishBinding=async(owner,ttl)=>{
  const finish=pendingRead;
  pendingRead=null;
  finish({status:"authenticated",accountRef:"w1_"+owner.repeat(43),expiresAt:new Date(Date.now()+ttl).toISOString()});
  // Drain the controller and adapter promise reactions before checking DOM.
  await new Promise(resolve=>setTimeout(resolve,0));
  return status.textContent;
};
window.retainBindingDraft=()=>{
  const current=controller.current();
  if(!current)return "session_changed";
  const result=current.retain({projectId,baseRevisionId:null,draftVersion:0,html:sample});
  if(result.status==="retained"){display(sample);}
  return result.status;
};
window.broadcastFixtureSignout=()=>{
  const frame=document.createElement("iframe");
  frame.hidden=true;frame.src="/binding-signal";document.body.append(frame);
};
document.body.dataset.bindingReady="true";
`;

let postCount = 0;
let confirmedPosts = 0;
const responses = [];
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/binding-fixture") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(bindingUi);
      return;
    }
    if (url.pathname === "/binding-fixture.mjs") {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      res.end(bindingFixture);
      return;
    }
    if (url.pathname === "/binding-signal") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(
        '<!doctype html><script>const c=new BroadcastChannel("lw-fixture-signout");c.postMessage("signout");</script>',
      );
      return;
    }
    if (url.pathname === "/" && Object.hasOwn(tokens, url.searchParams.get("device"))) {
      const device = url.searchParams.get("device");
      res.writeHead(200, {
        "content-type": "text/html",
        "cache-control": "no-store",
        "set-cookie": "fixture_session=" + tokens[device] + "; HttpOnly; SameSite=Strict; Path=/",
      });
      res.end(ui);
      return;
    }
    if (url.pathname === "/fixture.mjs" || modules.has(url.pathname)) {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      res.end(url.pathname === "/fixture.mjs" ? fixture : modules.get(url.pathname));
      return;
    }
    if (!url.pathname.startsWith("/api/projects/") || !["GET", "POST"].includes(req.method)) {
      res.writeHead(404);
      res.end();
      return;
    }
    // This adapter exists only in the fixture, not in production. It maps
    // loopback to the configured synthetic HTTPS authority for the real guard.
    const token = /(?:^|; *)fixture_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (!Object.values(tokens).includes(token)) {
      responses.push([req.method, 401]);
      res.writeHead(401);
      res.end();
      return;
    }
    if (
      req.method === "POST" &&
      (req.headers.origin !== origin || req.headers["sec-fetch-site"] !== "same-origin")
    ) {
      responses.push([req.method, 403]);
      res.writeHead(403);
      res.end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await handle(
      new Request(authority + url.pathname + url.search, {
        method: req.method,
        headers: {
          Cookie: "__Host-liveward_session=" + token,
          Origin: authority,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": req.headers["content-type"] ?? "",
          "X-Liveward-Mutation": req.headers["x-liveward-mutation"] ?? "",
        },
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    responses.push([req.method, response.status]);
    if (req.method === "POST") {
      postCount++;
      if (response.status === 200) confirmedPosts++;
    }
    res.writeHead(response.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(await response.text());
  } catch {
    responses.push([req.method, 500]);
    res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const dir = await mkdtemp(join(tmpdir(), "liveward-workspace-roundtrip-"));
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
  let navigation = 0;
  async function open(device, width) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    const query = "?device=" + device + "&navigation=" + ++navigation;
    await send("Page.navigate", { url: origin + "/" + query });
    await waitFor(
      () =>
        evaluate(
          "location.search === " +
            JSON.stringify(query) +
            " && document.body.dataset.ready === 'true'",
        ).catch(() => false),
      "Fixture did not load: " + device,
    );
  }
  async function click(id, expected) {
    // Await the exact async handler rather than polling a stale prior status.
    await evaluate(
      "(async()=>{const s=document.querySelector('#status');s.textContent='working';" +
        "await document.querySelector(" +
        JSON.stringify("#" + id) +
        ").onclick();return s.textContent})()",
    );
    const actual = await evaluate("document.querySelector('#status').textContent");
    assert.equal(
      actual,
      expected,
      JSON.stringify({ action: id, actual, postCount, confirmedPosts, responses }),
    );
  }
  await open("desktop", 1440);
  await click("reopen", "empty");
  assert.equal(
    await evaluate(
      "(document.querySelector('#draft').value=" +
        JSON.stringify(payload) +
        ")===" +
        JSON.stringify(payload),
    ),
    true,
  );
  await click("save", "outcome_unconfirmed");
  assert.equal(postCount, 1);
  assert.equal(confirmedPosts, 1);
  assert.equal(await evaluate("document.body.dataset.droppedAck"), "1");
  assert.equal(await evaluate("document.body.dataset.appPosts"), "1");
  const committed = await store.readCurrent({
    sessionDigest: await digestToken(tokens.desktop),
    now,
    projectId,
  });
  assert.equal(committed.status, "ok");
  assert.equal(committed.project.draftVersion, 1);
  assert.equal(committed.project.revision.html, payload);
  for (const table of ["workspace_revisions", "workspace_draft_operations"]) {
    const count = await db.prepare("SELECT count(*) AS n FROM " + table).first();
    assert.equal(count.n, 1);
  }
  await click("save", "pending_operation");
  assert.equal(postCount, 1);
  assert.equal(await evaluate("document.querySelector('#draft').value"), payload);
  await db
    .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
    .bind(await digestToken(tokens.desktop))
    .run();
  await click("check", "session_ended");
  assert.equal(await evaluate("document.querySelector('#draft').value"), "");
  assert.equal(await evaluate("document.querySelector('#save').disabled"), true);
  await open("renewed", 1440);
  await click("check", "confirmed");
  assert.equal(postCount, 1);
  await click("reopen", "ok");
  assert.equal(await evaluate("document.querySelector('#draft').value"), payload);

  // A new session and fresh browser storage: no local document or journal
  // can account for the exact mobile reopen. The real D1 revision must.
  await db
    .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
    .bind(await digestToken(tokens.renewed))
    .run();
  await send("Page.navigate", { url: "about:blank" });
  await waitFor(
    () => evaluate("location.href === 'about:blank'").catch(() => false),
    "Fixture did not close before clearing storage",
  );
  await send("Storage.clearDataForOrigin", {
    origin,
    storageTypes: "indexeddb,local_storage",
  });
  await open("phone", 390);
  assert.equal(await evaluate("document.querySelector('#draft').value"), "");
  await click("check", "no_pending_operation");
  await click("reopen", "ok");
  assert.equal(await evaluate("document.querySelector('#draft').value"), payload);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));

  await open("foreign", 390);
  await click("reopen", "not_found");
  assert.equal(await evaluate("document.querySelector('#draft').value"), "");
  assert.equal(postCount, 1);
  assert.equal(confirmedPosts, 1);
  for (const table of ["workspace_revisions", "workspace_draft_operations"]) {
    const count = await db.prepare("SELECT count(*) AS n FROM " + table).first();
    assert.equal(count.n, 1);
  }
  console.log("PASS: local browser + D1 save, lost ack, fresh mobile reopen and foreign denial");

  // Separate deterministic transport-replay case: one controller dispatch,
  // two identical HTTP POSTs, one additional immutable revision and receipt.
  await open("replay", 1440);
  await click("reopen", "ok");
  assert.equal(await evaluate("document.querySelector('#draft').value"), payload);
  await evaluate("document.querySelector('#draft').value = " + JSON.stringify(updatedPayload));
  await click("save", "confirmed");
  assert.equal(await evaluate("document.body.dataset.appPosts"), "1");
  assert.equal(await evaluate("document.body.dataset.replayed"), "true");
  assert.equal(postCount, 3);
  assert.equal(confirmedPosts, 3);
  const replayed = await store.readCurrent({
    sessionDigest: await digestToken(tokens.replay),
    now,
    projectId,
  });
  assert.equal(replayed.status, "ok");
  assert.equal(replayed.project.draftVersion, 2);
  assert.equal(replayed.project.revision.html, updatedPayload);
  for (const table of ["workspace_revisions", "workspace_draft_operations"]) {
    const count = await db.prepare("SELECT count(*) AS n FROM " + table).first();
    assert.equal(count.n, 2);
  }
  await click("check", "no_pending_operation");
  assert.equal(postCount, 3);
  console.log("PASS: one application save, two transport sends, one new revision and receipt");

  // Explicit local exit must remain possible with a committed but unconfirmed
  // save. It hides draft bytes, keeps the metadata journal, never auto-resends,
  // and only a renewed owner session may recover the original receipt.
  await open("exit", 1440);
  await click("reopen", "ok");
  await evaluate("document.querySelector('#draft').value = " + JSON.stringify(payload));
  await click("save", "outcome_unconfirmed");
  assert.equal(postCount, 4);
  await click("exit", "left_locally");
  assert.equal(await evaluate("document.querySelector('#draft').value"), "");
  assert.equal(await evaluate("document.querySelector('#check').disabled"), true);
  assert.equal(await evaluate("document.querySelector('#save').disabled"), true);
  assert.equal(postCount, 4);
  await db
    .prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?")
    .bind(await digestToken(tokens.exit))
    .run();
  await open("foreign", 390);
  await click("check", "not_found");
  assert.equal(await evaluate("document.querySelector('#draft').value"), "");
  assert.equal(postCount, 4);
  await open("exitRenewed", 1440);
  await click("check", "confirmed");
  await click("reopen", "ok");
  assert.equal(await evaluate("document.querySelector('#draft').value"), payload);
  assert.equal(postCount, 4);
  assert.equal(confirmedPosts, 4);
  for (const table of ["workspace_revisions", "workspace_draft_operations"]) {
    const count = await db.prepare("SELECT count(*) AS n FROM " + table).first();
    assert.equal(count.n, 3);
  }
  console.log("PASS: uncertain-save exit, foreign denial, renewed owner recovery");
  // Separate browser lifecycle fixture: synthetic verified bindings, native
  // timer + real textarea/sandbox removal, no production authentication.
  for (const width of [1440, 390]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await send("Page.navigate", { url: origin + "/binding-fixture?width=" + width });
    await waitFor(
      () =>
        evaluate(
          "location.pathname === '/binding-fixture' && location.search === '?width=" +
            width +
            "' && document.body?.dataset.bindingReady === 'true'",
        ).catch(() => false),
      "Binding fixture did not load",
    );
    const hidden = () =>
      evaluate(
        "document.querySelector('#private-draft').value === '' && document.querySelector('#private-draft').hidden && document.querySelector('#private-draft').disabled && document.querySelector('#private-preview').hidden && !document.querySelector('#private-preview').hasAttribute('srcdoc')",
      );
    const visible = () =>
      evaluate(
        "!document.querySelector('#private-draft').hidden && !document.querySelector('#private-preview').hidden && document.querySelector('#private-draft').value === " +
          JSON.stringify(payload) +
          " && document.querySelector('#private-preview').getAttribute('srcdoc') === " +
          JSON.stringify(payload),
      );
    await evaluate("window.startBinding()");
    assert.equal(await evaluate("window.finishBinding('A', 2000)"), "authenticated");
    assert.equal(await evaluate("window.retainBindingDraft()"), "retained");
    assert.equal(await visible(), true);
    // Real browser timer (no fake clock). No user operation triggers hiding.
    await waitFor(hidden, "Private DOM did not hide on verified binding expiry");
    await evaluate("window.startBinding()");
    assert.equal(await evaluate("window.finishBinding('A', 60000)"), "authenticated");
    assert.equal(await visible(), true);
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
    assert.equal(await hidden(), true, "Pagehide left private DOM in the cached page");
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
    assert.equal(await hidden(), true, "Unresolved page restore left private DOM visible");
    assert.equal(await evaluate("window.finishBinding('B', 60000)"), "authenticated");
    assert.equal(await hidden(), true, "Foreign binding reopened prior private data");
    await evaluate("window.startBinding()");
    assert.equal(await evaluate("window.finishBinding('A', 60000)"), "authenticated");
    assert.equal(await visible(), true);
    // The injected sender is a separate same-origin iframe, not the preview.
    await evaluate("window.broadcastFixtureSignout()");
    await waitFor(hidden, "Cross-context signout did not clear private DOM");
    assert.equal(await evaluate("window.retainBindingDraft()"), "session_changed");
    await evaluate("window.startBinding()");
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
    assert.equal(await evaluate("window.finishBinding('A', 60000)"), "hidden");
    assert.equal(await hidden(), true, "Stale binding after pagehide revealed private data");
    assert.equal(postCount, 4, "Lifecycle fixture must never send a project mutation");
    console.log(
      "PASS: verified binding expiry, restored-page fencing and cross-context signout at " + width,
    );
  }
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await mf.dispose();
  await rm(root, { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
}
