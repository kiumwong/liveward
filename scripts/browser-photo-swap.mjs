// Real Chromium check of the photo editor in the Studio (#117 item 12, #165):
// curated swap, remove/undo and own-photo replace through the editor, with
// the legacy swap rows hidden while the editor is on. The in-page credits
// footer must follow the photos throughout: swap updates the credit,
// remove and own-photo replace drop the departing photo's credit line,
// and Undo restores the exact prior document, footer included.
// Local fixtures only: the generate API is stubbed with a resolved cafe page.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveCuratedPhotos } from "../public/curated-photos.js";
import {
  historicalStudioSource,
  historicalStudioMarkup,
} from "../tests/fixtures/historical-studio-source.mjs";

const assets = new Map();
const publicDir = new URL("../public/", import.meta.url);
// This is the historical bearer/API fixture, not the public joined workspace.
// Keep the production bootstrap fail-closed; only this loopback harness uses
// the same historical transformation as the model/feature-picker tests.
for (const entry of await readdir(publicDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const bytes = await readFile(new URL(entry.name, publicDir));
  assets.set(
    "/" + entry.name,
    entry.name === "app.js"
      ? Buffer.from(historicalStudioSource(bytes.toString("utf8")))
      : entry.name === "index.html"
        ? Buffer.from(historicalStudioMarkup(bytes.toString("utf8")))
        : bytes,
  );
}
const cafe = resolveCuratedPhotos(
  '<!doctype html><html><head><title>Ember</title></head><body><h1>Ember bakery cafe</h1><img data-slot="hero" class="hero"><img data-slot="product-1"></body></html>',
).html;
const refineBodies = [];
let generationCount = 0;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ configured: true, version: "test" }));
      return;
    }
    if (url.pathname === "/api/model-default") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "m", label: "Gemma 4 26B" }));
      return;
    }
    if (url.pathname === "/api/auth/google/public/status") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    if (url.pathname === "/api/generate") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.setHeader("content-type", "application/json");
      if (body.html) {
        // A refinement: echo the draft it was given with one visible change.
        refineBodies.push(raw);
        const html = body.html.replace("</body>", '<p id="refined">Refined</p></body>');
        res.end(JSON.stringify({ html, model: "mock", quality: { total: 0 } }));
        return;
      }
      generationCount++;
      res.end(JSON.stringify({ html: cafe, model: "mock", quality: { total: 0 } }));
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (assets.has(path)) {
      const type =
        path.endsWith(".js") || path.endsWith(".mjs")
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
const dir = await mkdtemp(join(tmpdir(), "liveward-photo-swap-"));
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
  const fileChooserEvents = [];
  ws.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    if (data.method === "Page.fileChooserOpened") fileChooserEvents.push(data.params);
  });
  for (const width of [1440, 390]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await send("Page.navigate", { url: origin + "/" });
    await waitFor(
      () => evaluate('document.readyState === "complete" && !!document.querySelector("#generate")'),
      "Studio did not load",
    );
    // Editor on (#165): the legacy curated-swap rows and bare upload are
    // hidden duplicates; the editor mount is the one photo experience.
    assert.equal(await evaluate('document.querySelector("#photoSwap").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#legacyPhotoUpload").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#lwPhotoEditorMount").hidden'), false);
    const previousGenerationCount = generationCount;
    await evaluate(
      '(()=>{document.querySelector("#token").value="x".repeat(40);const p=document.querySelector("#prompt");p.value="A bakery cafe";p.dispatchEvent(new Event("input"));})()',
    );
    assert.equal(
      await evaluate('document.querySelector("#generate").disabled'),
      false,
      "Historical fixture did not enable mocked Generate",
    );
    await evaluate('document.querySelector("#generate").click()');
    await waitFor(
      () => generationCount > previousGenerationCount,
      "Historical fixture did not send its mock generation request",
    );
    await waitFor(
      () =>
        evaluate(
          '!document.querySelector("#lwPhotoEditorMount").hidden && !!document.querySelector("#lwPhotoAdd") && document.querySelectorAll("#lwPhotoThumbs .lwThumb").length === 2',
        ),
      "Photo editor did not appear with the generated photos",
    );
    // LW58: photo controls live in the Photos tab; open it before layout checks.
    await evaluate(
      '(()=>{document.querySelector("#tabPhotos").click();const o=document.querySelector("#lwPhotoSheetOpen");if(o&&o.getClientRects().length)o.click();const d=document.querySelector("#lwPhotoDialogOpen");if(d&&d.getClientRects().length&&!document.querySelector("#lwPhotoDialog")?.open)d.click();})()',
    );
    const visibility = await evaluate(
      '({mount:document.querySelector("#lwPhotoEditorMount").getClientRects().length>0,add:document.querySelector("#lwPhotoAdd").getClientRects().length>0,legacy:document.querySelector("#legacyPhotoUpload").getClientRects().length,swap:document.querySelector("#photoSwap").getClientRects().length})',
    );
    assert.equal(visibility.mount, true, "editor mount visible");
    assert.equal(visibility.add, true, "Add a photo visible");
    assert.equal(visibility.legacy, 0, "legacy bare upload hidden");
    assert.equal(visibility.swap, 0, "legacy swap rows hidden");
    const before = await evaluate(
      '({picker:[...document.querySelectorAll("#lwPhotoPick option")].map(o=>({value:o.value,label:o.textContent})),library:[...document.querySelectorAll("#lwPhotoLibrary option")].map(o=>o.value),thumbs:document.querySelectorAll("#lwPhotoThumbs .lwThumb").length,thumbSrc:document.querySelector("#lwPhotoThumbs .lwThumb img")?.src??"",addText:document.querySelector("#lwPhotoAdd").textContent})',
    );
    assert.deepEqual(
      before.picker.map((o) => o.value),
      ["hero", "product-1"],
    );
    assert.equal(before.picker[0].label, "Main photo");
    assert.deepEqual(before.library, ["", "dessert-cafe.product-2", "dessert-cafe.product-3"]);
    assert.equal(before.thumbs, 2);
    assert.match(before.thumbSrc, /^data:image\/webp;base64,/, "thumbnail of the current photo");
    assert.equal(before.addText, "Add a photo");
    // Direct V8 Media panel (#165): six categories, Website placements,
    // Library browse/search/destination staged preview, caption, reorder,
    // truthful AI/Brand planned panels, Unused empty state. Cancel and
    // staged preview write nothing; Apply to draft is the only write.
    await evaluate(
      '(()=>{const c=document.querySelector("#lwPhotoSheetClose");if(c)c.click();})()',
    );
    await delay(100);
    const mediaTabs = await evaluate(
      '[...document.querySelectorAll("#lwMediaTabs button")].map(b=>b.textContent)',
    );
    assert.deepEqual(mediaTabs, ["Website", "Uploads", "Library", "AI images", "Brand", "Unused"]);
    assert.match(
      await evaluate('document.querySelector("#lwMediaBody").textContent'),
      /2 image placements · Select one to edit/,
    );
    assert.equal(
      await evaluate('document.querySelectorAll("#lwMediaBody .lwMediaTile").length'),
      2,
      "Website placement tiles",
    );
    const codeBeforeMedia = await evaluate('document.querySelector("#code").value');
    await evaluate('document.querySelector("[data-media-tab=Library]").click()');
    await evaluate(
      '(()=>{const s=document.querySelector("#lwMediaSearch");s.value="cake";s.dispatchEvent(new Event("input",{bubbles:true}));})()',
    );
    await waitFor(
      () => evaluate('document.querySelectorAll("#lwMediaBody .lwMediaTile").length === 2'),
      "Library search did not narrow to the cake photo",
    );
    await evaluate(
      '[...document.querySelectorAll("#lwMediaBody .lwMediaTile")].find(t=>t.title==="cake").click()',
    );
    await waitFor(
      () => evaluate('!!document.querySelector("#lwMediaDestination")'),
      "Library destination picker did not open",
    );
    await evaluate(
      '(()=>{const b=[...document.querySelectorAll("#lwMediaBody button")].find(x=>x.textContent==="Preview placement");b.click();})()',
    );
    await waitFor(
      () => evaluate('document.querySelector("#lwPhotoAlt").value.includes("cake")'),
      "Preview placement did not stage the library photo in the editor",
    );
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      codeBeforeMedia,
      "staged Preview placement writes nothing before Apply",
    );
    await evaluate('document.querySelector("#lwPhotoCancel").click()');
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      codeBeforeMedia,
      "Cancel after Preview placement writes nothing",
    );
    await evaluate('document.querySelector("#lwPhotoSheetClose").click()');
    await delay(100);
    // Caption through the Website tile, then reorder, then Undo both.
    await evaluate('document.querySelector("[data-media-tab=Website]").click()');
    await evaluate('document.querySelector("#lwMediaBody .lwMediaTile").click()');
    await waitFor(
      () => evaluate('!!document.querySelector("#lwPhotoCaption")'),
      "Caption field missing in editor",
    );
    await evaluate(
      '(()=>{const c=document.querySelector("#lwPhotoCaption");c.value="Fresh from the oven";c.dispatchEvent(new Event("input",{bubbles:true}));})()',
    );
    await evaluate('document.querySelector("#lwPhotoApply").click()');
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#code").value.includes("<figcaption>Fresh from the oven</figcaption>")',
        ),
      "Caption did not persist into the draft HTML on Apply to draft",
    );
    await evaluate('document.querySelector("#lwPhotoSheetClose").click()');
    await delay(100);
    await evaluate(
      '(()=>{const b=[...document.querySelectorAll("#lwMediaBody button")].find(x=>x.getAttribute("aria-label")?.startsWith("Move later"));b.click();})()',
    );
    await waitFor(
      () =>
        evaluate(
          '[...document.querySelectorAll("#lwPhotoPick option")].map(o=>o.value).join(",") === "product-1,hero"',
        ),
      "Move later did not reorder placements",
    );
    await evaluate('document.querySelector("#lwMediaBody .lwMediaTile").click()');
    await evaluate('document.querySelector("#lwPhotoUndo").click()');
    await evaluate('document.querySelector("#lwPhotoUndo").click()');
    await waitFor(
      () =>
        evaluate('document.querySelector("#code").value === ' + JSON.stringify(codeBeforeMedia)),
      "Undo did not restore the exact pre-Media document",
    );
    await evaluate('document.querySelector("#lwPhotoSheetClose").click()');
    await delay(100);
    for (const [tab, pattern] of [
      ["AI images", /planned, not available yet/],
      ["Brand", /Logo and favicon editing is planned/],
      ["Unused", /No unused uploads\./],
      ["Uploads", /Stored in this tab only/],
    ]) {
      await evaluate(`document.querySelector("[data-media-tab='${tab}']").click()`);
      assert.match(
        await evaluate('document.querySelector("#lwMediaBody").textContent'),
        pattern,
        tab + " panel wording",
      );
    }
    // Panel-local feedback is visible in the panel (not only announced),
    // tab switches keep focus on the chosen tab, and the rights check
    // happens before the file picker opens.
    await evaluate('document.querySelector("[data-media-tab=Brand]").click()');
    assert.equal(
      await evaluate("document.activeElement?.dataset?.mediaTab"),
      "Brand",
      "tab switch keeps focus on the chosen Media tab",
    );
    await evaluate('document.querySelector("[data-brand-tile=Logo]").click()');
    assert.match(
      await evaluate('document.querySelector("#lwMediaStatus").textContent'),
      /Logo isn't available yet/,
      "Brand feedback is visible in the Media panel",
    );
    assert.ok(
      await evaluate('document.querySelector("#lwMediaStatus").getClientRects().length > 0'),
      "Media status line is rendered visibly",
    );
    await evaluate('document.querySelector("[data-media-tab=Uploads]").click()');
    await evaluate(
      '(()=>{const b=[...document.querySelectorAll("#lwMediaBody button")].find(x=>x.textContent==="Upload image");b.click();})()',
    );
    assert.match(
      await evaluate('document.querySelector("#lwMediaStatus").textContent'),
      /Confirm you have the right/,
      "rights refusal is visible before any file is picked",
    );
    assert.equal(
      await evaluate("document.activeElement?.id"),
      "lwMediaRights",
      "rights refusal focuses the rights checkbox",
    );
    await evaluate('document.querySelector("[data-media-tab=Website]").click()');
    // Reopen the editor for the journeys below.
    await evaluate(
      '(()=>{const o=document.querySelector("#lwPhotoSheetOpen");if(o&&o.getClientRects().length)o.click();const d=document.querySelector("#lwPhotoDialogOpen");if(d&&d.getClientRects().length&&!document.querySelector("#lwPhotoDialog")?.open)d.click();})()',
    );
    await delay(100);
    // Layout: the editor controls fit the viewport.
    const box = await evaluate(
      '(()=>{const b=document.querySelector("#lwPhotoLibrary").getBoundingClientRect();return {left:b.left,right:b.right,width:b.width}})()',
    );
    assert.ok(box.width > 0 && box.left >= 0 && box.right <= width + 1, JSON.stringify(box));
    // Breakpoint transfer + folded sheet (#328 Dot hold): crossing from
    // the desktop dialog to phone width with a dirty staged draft must
    // hand the same draft to the operable phone sheet (never strand or
    // cancel it), crossing back reopens it in the dialog, and folding
    // the sheet makes every clipped control unreachable by keyboard
    // until Expand restores it.
    if (width === 1440) {
      assert.equal(
        await evaluate('document.querySelector("#lwPhotoDialog").open'),
        true,
        "desktop dialog open before crossing",
      );
      await evaluate(
        '(()=>{const s=document.querySelector("#lwPhotoLibrary");s.value="dessert-cafe.product-2";s.dispatchEvent(new Event("change"));})()',
      );
      await waitFor(
        () => evaluate('document.querySelector("#lwPhotoAlt").value.includes("cake")'),
        "Staged library draft did not preview before crossing",
      );
      const dirty = await evaluate(
        '({alt:document.querySelector("#lwPhotoAlt").value,preview:document.querySelector("#lwPhotoPreview").src,code:document.querySelector("#code").value})',
      );
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await waitFor(
        () =>
          evaluate(
            '!document.querySelector("#lwPhotoDialog").open && document.querySelector("#lwPhotoEditor").dataset.sheet === "open" && document.querySelector("#lwPhotoEditor").getAttribute("role") === "dialog"',
          ),
        "Crossing to phone did not transfer the dialog session to the sheet",
      );
      const onPhone = await evaluate(
        '({alt:document.querySelector("#lwPhotoAlt").value,preview:document.querySelector("#lwPhotoPreview").src,code:document.querySelector("#code").value,focus:document.activeElement.id,sheetVisible:document.querySelector("#lwPhotoEditor").getClientRects().length>0})',
      );
      assert.equal(onPhone.alt, dirty.alt, "dirty draft description survives crossing to phone");
      assert.equal(onPhone.preview, dirty.preview, "dirty draft preview survives crossing");
      assert.equal(onPhone.code, dirty.code, "crossing neither applies nor cancels the draft");
      assert.equal(onPhone.sheetVisible, true, "phone sheet is shown and operable");
      assert.equal(
        onPhone.focus,
        "lwPhotoTitle",
        "focus lands on the sheet title after breakpoint transfer",
      );
      // Fold: clipped controls below the head must leave tab order.
      await evaluate('document.querySelector("#lwPhotoSheetFold").click()');
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoEditor").dataset.folded === "true" && document.querySelector("#lwPhotoSheetFold").textContent === "Expand"',
          ),
        "Sheet did not fold",
      );
      const clippedIds = [
        "lwPhotoPick",
        "lwPhotoAdd",
        "lwPhotoLibrary",
        "lwPhotoAlt",
        "lwPhotoUpload",
        "lwPhotoApply",
        "lwPhotoCancel",
        "lwPhotoRemove",
      ];
      const inertReach = await evaluate(
        `(()=>{const ids=${JSON.stringify(clippedIds)};return ids.map(id=>{let n=document.getElementById(id);let inert=false;while(n){if(n.inert)inert=true;n=n.parentElement}return {id,inert}})} )()`,
      );
      for (const entry of inertReach)
        assert.equal(entry.inert, true, entry.id + " is inert while folded");
      await evaluate('document.querySelector("#lwPhotoSheetFold").focus()');
      const tabbed = [];
      for (let i = 0; i < 12; i++) {
        await send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        tabbed.push(await evaluate("document.activeElement.id || document.activeElement.tagName"));
      }
      for (const id of tabbed)
        assert.ok(!clippedIds.includes(id), "Tab reached clipped control " + id + " while folded");
      // Expand restores reachability with the draft untouched, then
      // crossing back reopens the same draft in the desktop dialog.
      await evaluate('document.querySelector("#lwPhotoSheetFold").click()');
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoEditor").dataset.folded === "false" && !document.querySelector("#lwPhotoPick").inert',
          ),
        "Expand did not restore the sheet body",
      );
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitFor(
        () => evaluate('document.querySelector("#lwPhotoDialog").open'),
        "Crossing back to desktop did not reopen the dialog",
      );
      const backOnDesktop = await evaluate(
        '({alt:document.querySelector("#lwPhotoAlt").value,preview:document.querySelector("#lwPhotoPreview").src,code:document.querySelector("#code").value})',
      );
      assert.equal(backOnDesktop.alt, dirty.alt, "draft survives crossing back to desktop");
      assert.equal(backOnDesktop.preview, dirty.preview, "preview survives crossing back");
      assert.equal(backOnDesktop.code, dirty.code, "document untouched by both crossings");
      await evaluate('document.querySelector("#lwPhotoCancel").click()');
      await evaluate('document.querySelector("#lwPhotoSheetClose").click()');
      await waitFor(
        () => evaluate('!document.querySelector("#lwPhotoDialog").open'),
        "Dialog did not close after the crossing check",
      );
      console.log(
        "PASS: photo dialog breakpoint transfer preserves dirty draft; folded sheet clipped controls unreachable by Tab",
      );
    }
    // Project isolation (#291 P0): the editor is a singleton that survives
    // project switches, so a pending Add/Replace draft, the rights tick, or
    // an in-flight upload from one website must never appear on, or apply
    // to, another — including a second website whose HTML is byte-identical.
    // Project A is the generated cafe page above; project B is generated
    // from the same mock, so both documents are exactly the same string.
    const isoPng = join(dir, "isolation-photo.png");
    await writeFile(
      isoPng,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const setIsoUploadFile = async () => {
      const { root } = await send("DOM.getDocument", { depth: -1 });
      const { nodeId } = await send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: "#lwPhotoUpload",
      });
      assert.ok(nodeId, "Missing editor upload input");
      await send("DOM.setFileInputFiles", { nodeId, files: [isoPng] });
    };
    const openPhotosPanel = async () => {
      await evaluate(
        '(()=>{document.querySelector("#tabPhotos").click();const o=document.querySelector("#lwPhotoSheetOpen");if(o&&o.getClientRects().length)o.click();const d=document.querySelector("#lwPhotoDialogOpen");if(d&&d.getClientRects().length&&!document.querySelector("#lwPhotoDialog")?.open)d.click();})()',
      );
    };
    const openProjectCard = async (index) => {
      await evaluate('document.querySelector("#projectsButton").click()');
      await waitFor(
        () =>
          evaluate(
            'document.querySelectorAll("#projectsList .card").length >= 2 && !document.querySelector("#projectsView").hidden',
          ),
        "Project list did not open",
      );
      await evaluate(
        `document.querySelectorAll("#projectsList .card")[${index}].querySelector("button").click()`,
      );
      await waitFor(
        () => evaluate('document.querySelectorAll("#lwPhotoThumbs .lwThumb").length === 2'),
        "Opened project did not render its photos",
      );
      await openPhotosPanel();
    };
    const editorSnapshot = () =>
      evaluate(
        '({code:document.querySelector("#code").value,adding:window.__lwPhotoEditor.state().adding,pendingAdd:window.__lwPhotoEditor.state().pendingAdd,rights:document.querySelector("#lwPhotoRights").checked,alt:document.querySelector("#lwPhotoAlt").value,preview:document.querySelector("#lwPhotoPreview").src,uploadFiles:document.querySelector("#lwPhotoUpload").files.length,live:document.querySelector("#lwPhotoLive").textContent,applyDisabled:document.querySelector("#lwPhotoApply").disabled,uploadDisabled:document.querySelector("#lwPhotoUpload").disabled,ariaBusy:document.querySelector("#lwPhotoEditor").getAttribute("aria-busy"),selectedId:window.__lwPhotoEditor.state().selectedId})',
      );
    const assertIsolated = async (label, stagedPreview, codeBefore) => {
      const snap = await editorSnapshot();
      assert.equal(snap.code, codeBefore, label + ": document untouched");
      assert.equal(snap.adding, false, label + ": Add mode cleared");
      assert.equal(snap.pendingAdd, false, label + ": no pending Add draft");
      assert.equal(snap.rights, false, label + ": rights tick cleared");
      assert.doesNotMatch(snap.alt, /Private/, label + ": private description cleared");
      assert.notEqual(snap.preview, stagedPreview, label + ": private preview cleared");
      assert.equal(snap.uploadFiles, 0, label + ": chosen file cleared");
      assert.equal(snap.applyDisabled, false, label + ": editor usable on the new website");
      await evaluate('document.querySelector("#lwPhotoApply").click()');
      const codeAfterApply = await evaluate('document.querySelector("#code").value');
      assert.doesNotMatch(
        codeAfterApply,
        /Private/,
        label + ": Apply cannot insert the other website's photo",
      );
      if (stagedPreview)
        assert.ok(
          !codeAfterApply.includes(stagedPreview),
          label + ": Apply cannot embed the other website's upload",
        );
      assert.equal(
        await evaluate('document.querySelectorAll("#lwPhotoThumbs .lwThumb").length'),
        2,
        label + ": Apply adds no photo to this website",
      );
    };
    const sameHtml = await evaluate('document.querySelector("#code").value');
    // Create project B with byte-identical HTML (same mock generation).
    await evaluate('document.querySelector("#projectsButton").click()');
    await waitFor(
      () => evaluate('!document.querySelector("#projectsView").hidden'),
      "Project list did not open for project B setup",
    );
    await evaluate('document.querySelector("#newProjectButton").click()');
    await evaluate(
      '(()=>{document.querySelector("#token").value="x".repeat(40);const p=document.querySelector("#prompt");p.value="A bakery cafe";p.dispatchEvent(new Event("input"));})()',
    );
    const generationsBeforeB = generationCount;
    await evaluate('document.querySelector("#generate").click()');
    await waitFor(() => generationCount > generationsBeforeB, "Project B generation was not sent");
    await waitFor(
      () => evaluate('document.querySelectorAll("#lwPhotoThumbs .lwThumb").length === 2'),
      "Project B photos did not render",
    );
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      sameHtml,
      "project B HTML is byte-identical to project A",
    );
    await openPhotosPanel();
    // Stage an un-applied Add on B, then switch to A (identical HTML).
    await evaluate('document.querySelector("#lwPhotoAdd").click()');
    await evaluate('document.querySelector("#lwPhotoRights").checked = true');
    await setIsoUploadFile();
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#lwPhotoLive").textContent.includes("Photo ready") && window.__lwPhotoEditor.state().pendingAdd',
        ),
      "Staged Add did not reach its preview on project B",
    );
    await evaluate(
      '(()=>{const a=document.querySelector("#lwPhotoAlt");a.value="Private B photo";a.dispatchEvent(new Event("input"));})()',
    );
    const stagedAddPreview = (await editorSnapshot()).preview;
    assert.match(stagedAddPreview, /^data:image\//, "staged Add preview is the private upload");
    await openProjectCard(0);
    await assertIsolated("Add B->A same-HTML", stagedAddPreview, sameHtml);
    // Stage an un-applied Replace on A, then switch to B (identical HTML).
    await evaluate('document.querySelector("#lwPhotoRights").checked = true');
    await setIsoUploadFile();
    await waitFor(
      () =>
        evaluate('document.querySelector("#lwPhotoLive").textContent.includes("Apply to add it")'),
      "Staged Replace did not reach its preview on project A",
    );
    await evaluate(
      '(()=>{const a=document.querySelector("#lwPhotoAlt");a.value="Private replace photo";a.dispatchEvent(new Event("input"));})()',
    );
    const stagedReplacePreview = (await editorSnapshot()).preview;
    assert.match(stagedReplacePreview, /^data:image\//, "staged Replace preview is the upload");
    await openProjectCard(1);
    await assertIsolated("Replace A->B same-HTML", stagedReplacePreview, sameHtml);
    // In-flight upload on B that finishes after switching to A must be
    // discarded, not staged onto A. Decode is delayed deterministically.
    await evaluate(
      "(()=>{window.__lwOrigCreateImageBitmap=window.createImageBitmap;window.createImageBitmap=(...args)=>new Promise((resolve,reject)=>setTimeout(()=>window.__lwOrigCreateImageBitmap(...args).then(resolve,reject),800));})()",
    );
    try {
      await evaluate('document.querySelector("#lwPhotoAdd").click()');
      await evaluate('document.querySelector("#lwPhotoRights").checked = true');
      await setIsoUploadFile();
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoLive").textContent.includes("Preparing your photo")',
          ),
        "Delayed upload did not start preparing",
      );
      await openProjectCard(0);
      await delay(1200);
      const snap = await editorSnapshot();
      assert.doesNotMatch(snap.live, /Photo ready/, "stale upload completion stays silent on A");
      await assertIsolated("Async Add B->A same-HTML", "", sameHtml);
    } finally {
      await evaluate(
        "(()=>{if(window.__lwOrigCreateImageBitmap)window.createImageBitmap=window.__lwOrigCreateImageBitmap;delete window.__lwOrigCreateImageBitmap;})()",
      );
    }
    console.log("PASS: photo editor project isolation (Add/Replace/async, same-HTML) at " + width);
    // Native Media picker fence (#334, Dot Jan 1): the Uploads file picker
    // is opened with a real pointer click and the browser's own file
    // chooser is held open while the project switches. Delivering the
    // chosen file after A->B, and after switching away and back, must add
    // no session upload and commit nothing; delivering it in the same
    // project adds exactly one upload and still commits nothing.
    await send("Page.enable");
    await send("Page.setInterceptFileChooserDialog", { enabled: true });
    try {
      const openMediaPicker = async (label) => {
        await evaluate(
          '(()=>{const c=document.querySelector("#lwPhotoSheetClose");if(c&&c.getClientRects().length)c.click();document.querySelector("#tabPhotos").click();})()',
        );
        await delay(100);
        await evaluate(
          '[...document.querySelectorAll("#lwMediaTabs button")].find(b=>b.textContent==="Uploads").click()',
        );
        await waitFor(
          () => evaluate('!!document.querySelector("#lwMediaUpload")'),
          label + ": Uploads panel did not render",
        );
        await evaluate(
          '(()=>{const r=document.querySelector("#lwMediaRights");r.checked=true;r.dispatchEvent(new Event("change",{bubbles:true}));})()',
        );
        const rect = await evaluate(
          '(()=>{const b=[...document.querySelectorAll("#lwMediaBody button")].find(x=>x.textContent==="Upload image");b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()',
        );
        const before = fileChooserEvents.length;
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: rect.x,
          y: rect.y,
          button: "left",
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: rect.x,
          y: rect.y,
          button: "left",
          clickCount: 1,
        });
        await waitFor(
          () => fileChooserEvents.length > before,
          label + ": native file chooser did not open",
        );
      };
      const deliverPickerFile = async () => {
        const chooser = fileChooserEvents[fileChooserEvents.length - 1];
        assert.ok(chooser?.backendNodeId, "File chooser event has no input node");
        await send("DOM.setFileInputFiles", {
          backendNodeId: chooser.backendNodeId,
          files: [isoPng],
        });
        await delay(700);
      };
      const assertNoMediaUpload = async (label) => {
        assert.equal(
          await evaluate("window.__lwPhotoEditor.state().sessionUploads"),
          0,
          label + ": no session upload from the stale picker",
        );
        assert.equal(
          await evaluate('document.querySelector("#code").value'),
          sameHtml,
          label + ": document untouched",
        );
      };
      // Picker opened on A, file delivered after switching to B.
      await openMediaPicker("Media picker A->B");
      await openProjectCard(1);
      await deliverPickerFile();
      await assertNoMediaUpload("Media picker A->B");
      // Picker opened on B, file delivered after B->A->B (switch-back).
      await openMediaPicker("Media picker B->A->B");
      await openProjectCard(0);
      await openProjectCard(1);
      await deliverPickerFile();
      await assertNoMediaUpload("Media picker B->A->B");
      // Same project: exactly one session upload, no commit.
      await openMediaPicker("Media picker same project");
      await deliverPickerFile();
      await waitFor(
        () => evaluate("window.__lwPhotoEditor.state().sessionUploads === 1"),
        "Same-project Media upload did not add one session upload",
      );
      assert.equal(
        await evaluate('document.querySelector("#code").value'),
        sameHtml,
        "Same-project Media upload commits nothing until placed",
      );
      console.log(
        "PASS: native Media picker project fence (switch, switch-back, same) at " + width,
      );
      // Restore project A for the sections below, as the isolation block
      // left it; switching also clears the session upload just added.
      await openProjectCard(0);
    } finally {
      await send("Page.setInterceptFileChooserDialog", { enabled: false });
    }
    // Cancel / new selection invalidation (#291, Dot Dec 31): Cancel stays
    // enabled while an upload is preparing, so cancelling — or starting a
    // new Add / choosing another photo or library photo — must invalidate
    // the in-flight resize and release the busy state at once. A cancelled
    // import must never repopulate a later preview (Cancel then a fresh
    // Add has the same mode, slot id "__add" and HTML, so only the
    // sequence fence can tell them apart). Decode is delayed as above.
    const delayDecode = () =>
      evaluate(
        "(()=>{window.__lwOrigCreateImageBitmap=window.createImageBitmap;window.createImageBitmap=(...args)=>new Promise((resolve,reject)=>setTimeout(()=>window.__lwOrigCreateImageBitmap(...args).then(resolve,reject),800));})()",
      );
    const restoreDecode = () =>
      evaluate(
        "(()=>{if(window.__lwOrigCreateImageBitmap)window.createImageBitmap=window.__lwOrigCreateImageBitmap;delete window.__lwOrigCreateImageBitmap;})()",
      );
    const startDelayedUpload = async (label) => {
      await evaluate('document.querySelector("#lwPhotoRights").checked = true');
      await setIsoUploadFile();
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoLive").textContent.includes("Preparing your photo") && document.querySelector("#lwPhotoUpload").disabled',
          ),
        label + ": delayed upload did not start preparing",
      );
    };
    const assertBusyReleased = async (label) => {
      const snap = await editorSnapshot();
      assert.equal(snap.uploadDisabled, false, label + ": upload input released at once");
      assert.equal(snap.ariaBusy, null, label + ": aria-busy released at once");
      assert.equal(snap.code, sameHtml, label + ": document untouched");
      return snap;
    };
    await delayDecode();
    try {
      // Ordinary Cancel of an in-flight Replace. (Catalog photos are
      // data URIs too, so staged-vs-not is an exact preview comparison.)
      const replacePreviewBefore = (await editorSnapshot()).preview;
      await startDelayedUpload("Cancel Replace");
      await evaluate('document.querySelector("#lwPhotoCancel").click()');
      let snap = await assertBusyReleased("Cancel Replace");
      assert.match(snap.live, /Photo preview cancelled/, "Cancel Replace: cancel announced");
      await delay(1200);
      snap = await editorSnapshot();
      assert.match(snap.live, /Photo preview cancelled/, "Cancel Replace: late completion silent");
      assert.equal(snap.preview, replacePreviewBefore, "Cancel Replace: no staged upload");
      assert.equal(snap.uploadFiles, 0, "Cancel Replace: chosen file cleared");
      assert.equal(snap.code, sameHtml, "Cancel Replace: document still untouched");
      // Cancel an in-flight Add, then immediately start a new Add: the
      // cancelled import must not stage into the fresh Add draft.
      await evaluate('document.querySelector("#lwPhotoAdd").click()');
      await startDelayedUpload("Cancel Add then restart");
      await evaluate('document.querySelector("#lwPhotoCancel").click()');
      snap = await assertBusyReleased("Cancel Add");
      assert.match(snap.live, /Add a photo cancelled/, "Cancel Add: cancel announced");
      assert.equal(snap.adding, false, "Cancel Add: Add mode cleared");
      await evaluate('document.querySelector("#lwPhotoAdd").click()');
      await delay(1200);
      snap = await editorSnapshot();
      assert.equal(snap.adding, true, "Restart Add: still in the new Add");
      assert.equal(snap.pendingAdd, false, "Restart Add: cancelled import did not repopulate");
      assert.doesNotMatch(snap.live, /Photo ready/, "Restart Add: late completion silent");
      assert.equal(snap.code, sameHtml, "Restart Add: document untouched");
      // The restarted Add still works: choosing the photo again stages it.
      await startDelayedUpload("Restart Add re-choose");
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoLive").textContent.includes("Photo ready") && window.__lwPhotoEditor.state().pendingAdd',
          ),
        "Restart Add: re-chosen photo did not stage",
      );
      await evaluate('document.querySelector("#lwPhotoCancel").click()');
      snap = await editorSnapshot();
      assert.equal(snap.adding, false, "Restart Add: staged Add cancelled cleanly");
      assert.equal(snap.code, sameHtml, "Restart Add: cancel left document untouched");
      // New selection: choosing another photo mid-Replace invalidates it.
      const firstSlot = snap.selectedId;
      await startDelayedUpload("Picker change");
      await evaluate(
        '(()=>{const p=document.querySelector("#lwPhotoPick");p.selectedIndex=1;p.dispatchEvent(new Event("change"));})()',
      );
      snap = await assertBusyReleased("Picker change");
      assert.notEqual(snap.selectedId, firstSlot, "Picker change: other photo selected");
      const pickerPreview = snap.preview;
      await delay(1200);
      snap = await editorSnapshot();
      assert.match(snap.live, /Editing /, "Picker change: late completion silent");
      assert.equal(snap.preview, pickerPreview, "Picker change: no staged upload");
      assert.equal(snap.code, sameHtml, "Picker change: document still untouched");
      await evaluate(
        '(()=>{const p=document.querySelector("#lwPhotoPick");p.selectedIndex=0;p.dispatchEvent(new Event("change"));})()',
      );
      // New selection: choosing a library photo mid-Replace supersedes it.
      await startDelayedUpload("Library choice");
      await evaluate(
        '(()=>{const s=document.querySelector("#lwPhotoLibrary");s.value="dessert-cafe.product-2";s.dispatchEvent(new Event("change"));})()',
      );
      snap = await assertBusyReleased("Library choice");
      assert.match(snap.live, /Library photo chosen/, "Library choice: choice announced");
      const libraryPreview = snap.preview;
      await delay(1200);
      snap = await editorSnapshot();
      assert.match(snap.live, /Library photo chosen/, "Library choice: late completion silent");
      assert.equal(snap.preview, libraryPreview, "Library choice: upload did not overwrite");
      assert.equal(snap.code, sameHtml, "Library choice: document still untouched");
      await evaluate('document.querySelector("#lwPhotoCancel").click()');
    } finally {
      await restoreDecode();
      await evaluate('document.querySelector("#lwPhotoRights").checked = false');
    }
    console.log(
      "PASS: photo editor Cancel/new Add/new selection invalidate in-flight upload at " + width,
    );
    // Curated swap through the editor: choosing a library photo previews
    // only; nothing on the page changes until Apply.
    await evaluate(
      '(()=>{const s=document.querySelector("#lwPhotoLibrary");s.value="dessert-cafe.product-2";s.dispatchEvent(new Event("change"));})()',
    );
    await waitFor(
      () => evaluate('document.querySelector("#lwPhotoAlt").value.includes("cake")'),
      "Library choice did not preview its description",
    );
    const previewOnly = await evaluate(
      '({code:document.querySelector("#code").value,live:document.querySelector("#lwPhotoLive").textContent,altPromptHidden:document.querySelector("#lwPhotoAltPrompt").hidden})',
    );
    assert.match(previewOnly.code, /Croissant Coffee/, "page unchanged before Apply");
    assert.doesNotMatch(previewOnly.code, /Illustrative stock photo: cake/);
    assert.match(previewOnly.live, /Library photo chosen/);
    assert.equal(previewOnly.altPromptHidden, false, "stale-description prompt shown");
    await evaluate('document.querySelector("#lwPhotoApply").click()');
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#code").value.includes("Illustrative stock photo: cake")',
        ),
      "Apply did not swap the photo",
    );
    const after = await evaluate(
      '({live:document.querySelector("#lwPhotoLive").textContent,code:document.querySelector("#code").value,credits:document.querySelector("#curatedStatus").textContent,saveState:document.querySelector("#lwPhotoSaveState").textContent})',
    );
    assert.match(after.live, /Photo change applied/);
    assert.equal(
      await evaluate('document.querySelector("#lwPhotoLive").getAttribute("aria-live")'),
      "polite",
    );
    assert.match(after.code, /alt="Illustrative stock photo: cake"/);
    assert.match(after.credits, /cake/);
    assert.doesNotMatch(after.credits, /Croissant Coffee/);
    // In-page credits footer: the swapped-in photo is credited, the
    // swapped-out photo's credit line is gone from the saved HTML.
    assert.match(after.code, /\u201ccake\u201d/, "footer credits the swapped-in photo");
    assert.doesNotMatch(after.code, /Croissant Coffee/, "swapped-out credit dropped");
    assert.equal(after.saveState, "Unsaved changes");
    // The sandboxed preview (opaque origin) gets the swapped document.
    const srcdoc = await evaluate('document.querySelector("#preview").srcdoc');
    assert.match(srcdoc, /Illustrative stock photo: cake/);
    assert.doesNotMatch(srcdoc, /Illustrative stock photo: Croissant Coffee/);
    // Remove the second photo through the editor.
    const removeSecond = async () => {
      await evaluate(
        '(()=>{const s=document.querySelector("#lwPhotoPick");s.value="product-1";s.dispatchEvent(new Event("change"));})()',
      );
      await evaluate('document.querySelector("#lwPhotoRemove").click()');
      await waitFor(
        () => evaluate('document.querySelectorAll("#lwPhotoThumbs .lwThumb").length === 1'),
        "Remove did not re-render",
      );
    };
    const codeBeforeRemove = await evaluate('document.querySelector("#code").value');
    await removeSecond();
    // The removed photo's credit line leaves with it; the remaining
    // photo's credit stays. Whole-document matching: neither the alt nor
    // a stale footer line may keep the removed title in the saved HTML.
    const codeAfterRemove = await evaluate('document.querySelector("#code").value');
    assert.doesNotMatch(codeAfterRemove, /Homemade cookies/, "removed photo and credit gone");
    assert.match(codeAfterRemove, /\u201ccake\u201d/, "remaining photo still credited");
    assert.match(
      await evaluate('document.querySelector("#lwPhotoLive").textContent'),
      /removed from the page/,
    );
    assert.equal(await evaluate("document.activeElement.id"), "lwPhotoPick", "focus on picker");
    assert.equal(await evaluate('document.querySelector("#lwPhotoUndo").disabled'), false);
    // Undo brings the removed photo back exactly, then remove it again.
    await evaluate('document.querySelector("#lwPhotoUndo").click()');
    await waitFor(
      () => evaluate('document.querySelectorAll("#lwPhotoThumbs .lwThumb").length === 2'),
      "Undo did not restore the photo",
    );
    assert.match(
      await evaluate('document.querySelector("#code").value'),
      /alt="Illustrative stock photo: Homemade cookies"/,
    );
    // Undo restores the exact prior document, credits footer included.
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      codeBeforeRemove,
      "undo restores photo and credits exactly",
    );
    assert.match(
      await evaluate('document.querySelector("#lwPhotoLive").textContent'),
      /Photo change undone/,
    );
    await removeSecond();
    // Own-photo replace: the rights confirmation comes first, then the
    // upload previews (page unchanged) until alt is decided and Apply runs.
    const ownPhotoBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==";
    const png = join(dir, "own-photo.png");
    await writeFile(png, Buffer.from(ownPhotoBase64, "base64"));
    const setUploadFile = async () => {
      const { root } = await send("DOM.getDocument", { depth: -1 });
      const { nodeId } = await send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: "#lwPhotoUpload",
      });
      assert.ok(nodeId, "Missing editor upload input");
      await send("DOM.setFileInputFiles", { nodeId, files: [png] });
    };
    const applyOwnPhoto = async () => {
      await setUploadFile();
      await waitFor(
        () =>
          evaluate(
            'document.querySelector("#lwPhotoLive").textContent.includes("Apply to add it")',
          ),
        "Upload did not reach its preview",
      );
      const staged = await evaluate(
        '({code:document.querySelector("#code").value,preview:document.querySelector("#lwPhotoPreview").src,alt:document.querySelector("#lwPhotoAlt").value,altPromptHidden:document.querySelector("#lwPhotoAltPrompt").hidden})',
      );
      assert.match(staged.code, /Illustrative stock photo: cake/, "page unchanged pre-Apply");
      assert.match(staged.preview, /^data:image\//, "uploaded photo previewed");
      assert.equal(staged.alt, "", "old description cleared, not carried over");
      assert.equal(staged.altPromptHidden, false);
      await evaluate('document.querySelector("#lwPhotoAltClear").click()');
      await evaluate(
        '(()=>{const a=document.querySelector("#lwPhotoAlt");a.value="Our front counter";a.dispatchEvent(new Event("input"));})()',
      );
      await evaluate('document.querySelector("#lwPhotoApply").click()');
      await waitFor(
        () => evaluate('document.querySelector("#code").value.includes("Our front counter")'),
        "Apply did not replace the photo with the upload",
      );
      return evaluate(
        '({code:document.querySelector("#code").value,mountHidden:document.querySelector("#lwPhotoEditorMount").hidden,legacyHidden:document.querySelector("#legacyPhotoUpload").hidden,credits:document.querySelector("#curatedStatus").textContent,live:document.querySelector("#lwPhotoLive").textContent})',
      );
    };
    assert.equal(await evaluate('document.querySelector("#lwPhotoRights").checked'), false);
    await setUploadFile();
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#lwPhotoLive").textContent.includes("right to use photos")',
        ),
      "Upload without rights confirmation was not refused",
    );
    assert.equal(await evaluate("document.activeElement.id"), "lwPhotoRights");
    assert.match(
      await evaluate('document.querySelector("#code").value'),
      /Illustrative stock photo: cake/,
      "refused upload changed nothing",
    );
    await evaluate('document.querySelector("#lwPhotoRights").checked = true');
    // First upload: Apply must not silently decide the old description.
    await setUploadFile();
    await waitFor(
      () =>
        evaluate('document.querySelector("#lwPhotoLive").textContent.includes("Apply to add it")'),
      "Upload did not reach its preview",
    );
    await evaluate('document.querySelector("#lwPhotoApply").click()');
    assert.match(
      await evaluate('document.querySelector("#lwPhotoLive").textContent'),
      /keep or clear the previous description/,
    );
    assert.equal(await evaluate("document.activeElement.id"), "lwPhotoAltKeep");
    assert.match(
      await evaluate('document.querySelector("#code").value'),
      /Illustrative stock photo: cake/,
      "blocked Apply changed nothing",
    );
    await evaluate('document.querySelector("#lwPhotoCancel").click()');
    const codeBeforeUpload = await evaluate('document.querySelector("#code").value');
    assert.match(codeBeforeUpload, /\u201ccake\u201d/, "curated credit present pre-upload");
    let uploaded = await applyOwnPhoto();
    // Metadata strip: the upload is re-encoded from pixels, so the exact
    // original bytes (and any EXIF/text chunks in them) never reach the page.
    const uploadedSrc = uploaded.code.match(/src="(data:image\/[^"]+)"/)?.[1] ?? "";
    assert.match(uploaded.code, /alt="Our front counter"/);
    assert.match(uploadedSrc, /^data:image\/(webp|jpeg|png);base64,/);
    assert.notEqual(uploadedSrc, "data:image/png;base64," + ownPhotoBase64);
    assert.doesNotMatch(uploaded.code, new RegExp(ownPhotoBase64.replace(/[+/]/g, "\\$&")));
    assert.doesNotMatch(uploaded.code, /Illustrative stock photo: cake/);
    // No curated photos remain, so no credits footer may remain either,
    // and the upload must not keep the replaced photo's stock markers.
    assert.doesNotMatch(uploaded.code, /liveward-photo-credits/, "credits footer gone");
    assert.doesNotMatch(uploaded.code, /Illustrative stock photos/, "no stale credit line");
    assert.doesNotMatch(uploaded.code, /data-slot=/, "upload keeps no stock slot marker");
    assert.doesNotMatch(uploaded.code, /data-liveward-asset=/, "upload keeps no catalog id");
    assert.equal(uploaded.mountHidden, false, "editor stays for Undo");
    assert.equal(uploaded.legacyHidden, true, "legacy upload stays hidden");
    assert.equal(uploaded.credits, "");
    assert.match(uploaded.live, /Photo change applied/);
    // Undo the upload: the curated photo and its credit return. Then upload
    // again so the refinement placeholder check below covers an own photo.
    await evaluate('document.querySelector("#lwPhotoUndo").click()');
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("#code").value.includes("Illustrative stock photo: cake")',
        ),
      "Undo did not restore the curated photo",
    );
    assert.match(await evaluate('document.querySelector("#curatedStatus").textContent'), /cake/);
    // Undo restores the exact pre-upload document, credit line included.
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      codeBeforeUpload,
      "undo restores curated photo and credit exactly",
    );
    uploaded = await applyOwnPhoto();
    assert.doesNotMatch(uploaded.code, /liveward-photo-credits/, "re-upload drops footer again");
    const uploadedCode = uploaded.code;
    const ownSrc = uploadedCode.match(/src="(data:image\/[^"]+)"/)?.[1] ?? "";
    assert.ok(ownSrc, "re-uploaded photo embedded");
    // Phone sheet: close it so the refinement controls behind it are live.
    await evaluate(
      '(()=>{const c=document.querySelector("#lwPhotoSheetClose");if(c.getClientRects().length)c.click();})()',
    );
    // A whole-site refinement never sends the photo (LW121 ChatGPT): the
    // model gets a placeholder, and the photo and its alt text come back in
    // the preview, survive Cancel, and are in the applied draft.
    const refineOnce = async () => {
      const beforeRefine = refineBodies.length;
      await evaluate(
        '(()=>{const r=document.querySelector("#refineInput");r.value="Make it warmer.";r.dispatchEvent(new Event("input"));document.querySelector("#refine").click();})()',
      );
      await waitFor(() => refineBodies.length > beforeRefine, "No refine request was sent");
      await waitFor(
        () => evaluate('document.querySelector("#candidatePanel").hidden === false'),
        "Refinement candidate did not appear",
      );
      return refineBodies.at(-1);
    };
    let outbound = await refineOnce();
    assert.doesNotMatch(outbound, /base64,/, "no image bytes leave the browser");
    assert.match(outbound, /liveward-local-1/);
    assert.match(outbound, /Our front counter/, "alt text is kept for the model");
    const preview = await evaluate('document.querySelector("#preview").srcdoc');
    assert.match(preview, /alt="Our front counter"/);
    assert.ok(preview.includes(ownSrc), "preview restores the exact re-encoded photo");
    assert.match(preview, /Refined/);
    assert.doesNotMatch(preview, /liveward-local/);
    await evaluate('document.querySelector("#candidateDiscard").click()');
    assert.equal(
      await evaluate('document.querySelector("#code").value'),
      uploadedCode,
      "Cancel keeps the original draft",
    );
    outbound = await refineOnce();
    assert.doesNotMatch(outbound, /base64,/);
    await evaluate('document.querySelector("#candidateApply").click()');
    const applied = await evaluate('document.querySelector("#code").value');
    assert.match(applied, /alt="Our front counter"/);
    assert.ok(applied.includes(ownSrc), "applied draft keeps the exact re-encoded photo");
    assert.match(applied, /id="refined"/);
    assert.doesNotMatch(applied, /liveward-local/);
    await evaluate('document.querySelector("#undoButton").click()');
    assert.equal(await evaluate('document.querySelector("#code").value'), uploadedCode);
    // The refinement was an external change, so the editor reset its own
    // Undo stack rather than resurrecting a pre-refinement document.
    assert.equal(await evaluate('document.querySelector("#lwPhotoUndo").disabled'), true);
    console.log(
      "PASS: photo editor curated swap (preview, Apply), remove and undo, and own-photo upload (rights, alt decision, metadata re-encode, undo; credits footer follows the photos and Undo restores it exactly; refinement sends a placeholder, never the photo, and restores it on preview and apply) in the Studio at " +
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
