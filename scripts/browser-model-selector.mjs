// Real Studio selector regression. Local fixtures only; no Cloudflare calls.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import worker from "../src/worker.mjs";
import { inspectSnapshot } from "../src/references.mjs";

const gemma = "@cf/google/gemma-4-26b-a4b-it";
const qwen = "@cf/qwen/qwen2.5-coder-32b-instruct";
const assets = new Map();
for (const name of [
  "index.html",
  "style.css",
  "app.js",
  "design.js",
  "reference-visual.js",
  "starter-previews.js",
  "feature-labels.js",
  "curated-photos.js",
  "photo-swap.js",
  "curated-photos-data.js",
  "content-csp.js",
  "studio-public-auth.js",
]) {
  assets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
// Inspire feature picker fixture: a small-business page analysed by the real
// snapshot inspector, so the Studio receives genuine detected features.
const pickerPage = `<!doctype html><html><body>
<section class="hero"><h1>Bistro</h1><img src="/a.jpg" alt=""></section>
<section id="menu"><h2>Menu</h2><ul><li>Toast $8</li><li>Eggs $12</li><li>Pancakes $11</li><li>Coffee $4</li></ul></section>
<section><h2>Reserve</h2><iframe src="https://widgets.opentable.com/x"></iframe></section>
<section><h2>Questions</h2><details><summary>A</summary>a</details><details><summary>B</summary>b</details><details><summary>C</summary>c</details></section>
</body></html>`;
const pickerEvidence = await inspectSnapshot("https://bistro.example/", pickerPage);
let lastGenerateBody = null;
let lastPickerMarker = null;
// Publish mock: each publish mints a NEW public URL (like the real worker),
// so a second publish is a second release, not an update of the first.
let publishCount = 0;
let unpublishCount = 0;
let refineCount = 0;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/model-default") {
      const mode = new URL(req.headers.referer || "http://localhost").searchParams.get("mode");
      const model = mode === "bad" ? "unsupported" : mode === "qwen" ? qwen : gemma;
      const response = await worker.fetch(new Request(url), { AI_MODEL: model });
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
      return;
    }
    if (url.pathname === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ configured: true, version: "test" }));
      return;
    }
    // Mock AI for creation checks: no live inference, no quota consumed.
    // A request carrying html is a refinement; otherwise it is a creation.
    // A prompt containing "[slow]" simulates a delayed response, so the
    // busy guards and result fencing can be exercised.
    if (url.pathname === "/api/generate" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      lastGenerateBody = body;
      if (JSON.stringify(body).includes("[slow]")) await delay(700);
      // Each refinement returns distinct HTML: a real model never returns
      // byte-identical output for a different instruction, and the app only
      // mints a new revision when the HTML actually changes.
      refineCount += 1;
      // A picker request (ticked features) gets a page with a marker unique
      // to this request, so the preview check proves this page rendered.
      const pickerMarker = body.references?.[0]?.borrow?.length
        ? "Picker page " + refineCount + "-" + Date.now()
        : null;
      if (pickerMarker) lastPickerMarker = pickerMarker;
      const html = pickerMarker
        ? `<!doctype html><html><head><title>Picker</title></head><body><main><h1 id="picker-marker">${pickerMarker}</h1></main></body></html>`
        : body.html
          ? `<!doctype html><html><head><title>Refined ${refineCount}</title></head><body>Refined site ${refineCount}</body></html>`
          : "<!doctype html><html><head><title>Generated</title></head><body>Generated site</body></html>";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ html, model: "mock", quality: { total: 0 } }));
      return;
    }
    if (url.pathname === "/api/references" && req.method === "POST") {
      for await (const chunk of req) void chunk;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ evidence: pickerEvidence, projectionStatus: "unavailable" }));
      return;
    }
    if (url.pathname === "/api/publish" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (JSON.stringify(body).includes("[slow]")) await delay(700);
      publishCount += 1;
      // Canonical worker acknowledgment: terminal status 201 with a
      // randomUUID-shaped release ID at /s/<id> on the exact request
      // origin, like the real worker (url.origin). The Studio confirms
      // only that documented status plus body on its own origin (HTTP
      // loopback here is the explicitly local fixture) and treats any
      // other status, host or port as an unknown outcome.
      const releaseId =
        "00000000-0000-4000-8000-0000000000" + String(publishCount).padStart(2, "0");
      res.writeHead(201, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: releaseId,
          url: "http://" + req.headers.host + "/s/" + releaseId,
        }),
      );
      return;
    }
    if (url.pathname === "/api/unpublish" && req.method === "POST") {
      unpublishCount += 1;
      // Documented removal acknowledgment: 200 plus {removed: true}.
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ removed: true }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/auth/google/public/status") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (assets.has(path)) {
      const type = path.endsWith(".js")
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
const dir = await mkdtemp(join(tmpdir(), "liveward-selector-"));
const chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
  "--headless",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-background-networking",
  // Keep the sandboxed srcdoc preview in the page's process so the picker
  // check can read and measure it through Page.getFrameTree. The sandbox
  // itself is unchanged; this raw-CDP harness does not lay out the
  // out-of-process frame (Playwright with the same Chrome does).
  "--disable-features=IsolateSandboxedIframes",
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
async function open(mode, label) {
  await send("Page.navigate", { url: origin + "/?mode=" + mode });
  await waitFor(
    () =>
      evaluate(
        "location.search === " +
          JSON.stringify("?mode=" + mode) +
          ' && document.querySelector("#model")?.options[0].textContent === ' +
          JSON.stringify(label),
      ),
    "Studio did not render the expected label: " + label,
  );
}
async function setValue(selector, value) {
  await evaluate(
    "(()=>{const el=document.querySelector(" +
      JSON.stringify(selector) +
      "); el.value=" +
      JSON.stringify(value) +
      '; el.dispatchEvent(new Event("input",{bubbles:true})); return el.value;})()',
  );
}
async function creationChecks(width) {
  await open("gemma", "Default · Gemma 4 26B");
  await waitFor(
    () => evaluate("document.querySelectorAll('#gallery .starter').length === 12"),
    "Gallery did not render 12 starter cards",
  );
  // Search filters the gallery.
  await setValue("#search", "flor");
  assert.equal(await evaluate("document.querySelectorAll('#gallery .starter').length"), 1);
  assert.match(await evaluate("document.querySelector('#galleryCount').textContent"), /1 template/);
  await setValue("#search", "");
  assert.equal(await evaluate("document.querySelectorAll('#gallery .starter').length"), 12);
  // A short brief triggers one clarifying question; it can be dismissed.
  await setValue("#prompt", "cafe");
  assert.equal(await evaluate("document.querySelector('#clarification').hidden"), false);
  await evaluate("document.querySelector('#clarificationDismiss').click()");
  assert.equal(await evaluate("document.querySelector('#clarification').hidden"), true);
  // A starter fills an editable brief.
  await setValue("#prompt", "");
  await evaluate("document.querySelectorAll('#gallery .starter')[0].click()");
  assert.match(
    await evaluate("document.querySelector('#prompt').value"),
    /independent café and bakery/,
  );
  // Replacing a non-empty brief asks first and preserves it until confirmed.
  await evaluate("document.querySelectorAll('#gallery .starter')[6].click()");
  assert.equal(await evaluate("document.querySelector('#galleryReplace').hidden"), false);
  const briefBefore = await evaluate("document.querySelector('#prompt').value");
  await evaluate("document.querySelector('#galleryReplaceCancel').click()");
  assert.equal(await evaluate("document.querySelector('#prompt').value"), briefBefore);
  await evaluate("document.querySelectorAll('#gallery .starter')[6].click()");
  await evaluate("document.querySelector('#galleryReplaceConfirm').click()");
  assert.match(await evaluate("document.querySelector('#prompt').value"), /floral studio website/);
  // V0.5.2 honesty: publish entry disabled, session-only copy present.
  assert.equal(await evaluate("document.querySelector('#reviewButton').disabled"), true);
  assert.match(await evaluate("document.body.textContent"), /Temporary workspace/);
  assert.doesNotMatch(await evaluate("document.body.textContent"), /My projects|invite required/);
  // Pilot-token creation through the mocked generate endpoint.
  await setValue("#token", "test-token");
  assert.equal(await evaluate("document.querySelector('#generate').disabled"), false);
  await evaluate("document.querySelector('#generate').click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 1 (this session)'",
      ),
    "Draft revision 1 (this session) did not appear after generate",
  );
  assert.equal(await evaluate("document.querySelector('#editor').hidden"), false);
  // Refinement produces a candidate; review is blocked until Apply/Discard.
  await evaluate("document.querySelector('#tabRefine').click()");
  await setValue("#refineInput", "Make the hero warmer.");
  await evaluate("document.querySelector('#refine').click()");
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Refinement candidate did not appear",
  );
  assert.match(await evaluate("document.querySelector('#code').value"), /Generated site/);
  await evaluate("document.querySelector('#reviewButton').click()");
  assert.equal(await evaluate("document.querySelector('#reviewStage').hidden"), true);
  await evaluate("document.querySelector('#candidateDiscard').click()");
  assert.equal(await evaluate("document.querySelector('#candidatePanel').hidden"), true);
  assert.match(await evaluate("document.querySelector('#code').value"), /Generated site/);
  await evaluate("document.querySelector('#refine').click()");
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Second refinement candidate did not appear",
  );
  await evaluate("document.querySelector('#candidateApply').click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 2 (this session)'",
      ),
    "Draft revision 2 (this session) did not appear after applying the candidate",
  );
  assert.match(await evaluate("document.querySelector('#code').value"), /Refined site/);
  // V0.5.2 publish boundary: disabled after generate/refine/Apply, handlers
  // cannot open review/dialog, and no publish request reaches the server.
  for (const id of ["reviewButton", "flowReview", "publish", "publishConfirm"]) {
    assert.equal(await evaluate(`document.querySelector('#${id}').disabled`), true, id);
  }
  await evaluate("document.querySelector('#reviewButton').click()");
  await evaluate("document.querySelector('#flowReview').click()");
  await evaluate("document.querySelector('#publish').click()");
  await evaluate("document.querySelector('#publishConfirm').click()");
  assert.equal(await evaluate("document.querySelector('#reviewStage').hidden"), true);
  assert.equal(await evaluate("document.querySelector('#publishDialog').hidden"), true);
  assert.equal(publishCount, 0);
  assert.equal(unpublishCount, 0);
  // Preview toggle: aria-pressed and a visible viewport label.
  await evaluate("document.querySelector('#mobile').click()");
  assert.equal(
    await evaluate("document.querySelector('#mobile').getAttribute('aria-pressed')"),
    "true",
  );
  assert.equal(
    await evaluate("document.querySelector('#viewportLabel').textContent"),
    "Viewing mobile preview",
  );
  await evaluate("document.querySelector('#desktop').click()");
  assert.equal(
    await evaluate("document.querySelector('#viewportLabel').textContent"),
    "Viewing desktop preview",
  );
  assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
  console.log(
    "PASS: Creation landing, clarification, candidate gate and publish boundary at " + width,
  );
}
// Inspire picker end to end: add a site, the detected features render as
// labelled checkboxes, ticks and the note reach /api/generate, the preview
// renders, and the group fits the viewport.
async function featurePickerChecks(width) {
  await open("gemma", "Default · Gemma 4 26B");
  await setValue("#token", "test-token");
  await evaluate("document.querySelector('#newProjectButton')?.click()");
  if (await evaluate("document.querySelector('#options').hidden"))
    await evaluate("document.querySelector('#optionsToggle').click()");
  if (!(await evaluate("document.querySelector('#clearReferences').disabled")))
    await evaluate("document.querySelector('#clearReferences').click()");
  await setValue("#referenceUrl", "https://bistro.example/");
  await setValue("#referenceTrait", "the menu and booking");
  await evaluate(
    "(()=>{const c=document.querySelector('#referenceConsent'); if(!c.checked) c.click();})()",
  );
  await evaluate("document.querySelector('#addReference').click()");
  await waitFor(
    () => evaluate("!!document.querySelector('.reference-features')"),
    "Features to borrow did not render after adding a site",
  );
  const group = await evaluate(
    '(()=>{const g=document.querySelector(".reference-features"); const note=document.getElementById(g.getAttribute("aria-describedby")); return {labels:[...g.querySelectorAll("label")].map(l=>l.textContent.trim()), legend:g.querySelector("legend").textContent, note:note?.textContent ?? "", overflow:document.documentElement.scrollWidth > innerWidth, minHeight:Math.min(...[...g.querySelectorAll("label")].map(l=>l.getBoundingClientRect().height))};})()',
  );
  assert.equal(group.legend, "Features to borrow");
  assert.deepEqual(group.labels, [
    "Big photo at the top",
    "Menu or price list",
    "Online booking section",
    "Common questions (FAQ) with expandable answers",
  ]);
  assert.match(group.note, /design requests/);
  assert.match(group.note, /Forms are layout only/);
  assert.equal(group.overflow, false);
  assert.ok(group.minHeight >= 32, "feature rows too short to tap: " + group.minHeight);
  await evaluate(
    '(()=>{const boxes=[...document.querySelectorAll(".reference-features input")]; boxes[1].click(); boxes[2].click();})()',
  );
  lastGenerateBody = null;
  await setValue("#prompt", "A brunch cafe with a short menu and table booking by phone.");
  await evaluate("document.querySelector('#generate').click()");
  await waitFor(() => lastGenerateBody, "Generate request was not sent");
  const reference = lastGenerateBody.references[0];
  assert.deepEqual(reference.borrow, ["menu-list", "booking-embed"]);
  assert.equal(reference.trait, "the menu and booking");
  await waitFor(
    () => evaluate("document.querySelector('#editor').hidden === false"),
    "Editor did not open after generating with ticked features",
  );
  const marker = lastPickerMarker;
  assert.ok(marker, "picker mock did not issue a marker");
  // Bring the preview on screen as a user would before measuring it.
  await evaluate('document.querySelector("#preview").scrollIntoView({block:"start"})');
  // Require this request's marker to be rendered and visible in the preview.
  const probe =
    '(()=>{const el=document.getElementById("picker-marker"); if(!el) return null; const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return {text:el.textContent, visible:r.width>0&&r.height>0&&st.visibility==="visible"&&st.display!=="none"&&Number(st.opacity)>0};})()';
  const shown = await waitFor(async () => {
    const { frameTree } = await send("Page.getFrameTree");
    for (const child of frameTree.childFrames ?? []) {
      const { executionContextId } = await send("Page.createIsolatedWorld", {
        frameId: child.frame.id,
      });
      const { result } = await send("Runtime.evaluate", {
        contextId: executionContextId,
        returnByValue: true,
        expression: probe,
      });
      if (result.value?.text === marker && result.value.visible) return result.value;
    }
    return null;
  }, "Preview did not show this Generate request's page");
  assert.equal(shown.text, marker);
  const frameVisible = await evaluate(
    '(()=>{const f=document.querySelector("#preview"); const r=f.getBoundingClientRect(); return r.width>0&&r.height>0&&getComputedStyle(f).visibility==="visible";})()',
  );
  assert.equal(frameVisible, true);
  console.log(
    "PASS: Inspire feature picker — detected features, ticks and note sent, this request's page visible in the preview at " +
      width,
  );
}
async function projectChecks(width) {
  // Runs after creationChecks in the same page: draft rev 2, one release
  // (/s/<release-id>). Covers the LW59 review findings in a real browser.
  const draftState = () => evaluate("document.querySelector('#draftState').textContent");

  // 1. Refine/Apply again: boundary still holds, no release is created.
  await evaluate("document.querySelector('#tabRefine').click()");
  await setValue("#refineInput", "Make the hero warmer still.");
  await evaluate("document.querySelector('#refine').click()");
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Refinement candidate did not appear",
  );
  await evaluate("document.querySelector('#candidateApply').click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 3 (this session)'",
      ),
    "Draft revision 3 (this session) did not appear",
  );
  for (const id of ["reviewButton", "flowReview", "publish", "publishConfirm"]) {
    assert.equal(await evaluate(`document.querySelector('#${id}').disabled`), true, id);
  }
  await evaluate("document.querySelector('#reviewButton').click()");
  assert.equal(await evaluate("document.querySelector('#reviewStage').hidden"), true);
  assert.equal(publishCount, 0);
  assert.equal(unpublishCount, 0);
  assert.match(await draftState(), /Draft revision 3 \(this session\)/);

  // 2. Monotonic revision IDs: undo to rev 2, new edit mints rev 4.

  await evaluate("document.querySelector('#undoButton').click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 2 (this session)'",
      ),
    "Undo to revision 2 did not happen",
  );
  await evaluate("document.querySelector('#showCode').click()");
  await evaluate(
    `(()=>{const el=document.querySelector("#code"); el.value='<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>'; el.dispatchEvent(new Event("input",{bubbles:true})); el.dispatchEvent(new Event("change",{bubbles:true})); return true;})()`,
  );
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 4 (this session)'",
      ),
    "New edit after undo did not mint revision 4",
  );
  assert.equal(publishCount, 0);
  assert.equal(unpublishCount, 0);
  await evaluate("document.querySelector('#showPreview').click()");

  // 3. A typed-only brief survives a project switch and reopen.
  await evaluate("document.querySelector('#projectsButton').click()");
  await evaluate("document.querySelector('#newProjectButton').click()");
  await setValue("#prompt", "A typed-only brief for a bike shop.");
  await evaluate("document.querySelector('#projectsButton').click()");
  assert.equal(await evaluate("document.querySelectorAll('#projectsList .card').length"), 2);
  await evaluate("document.querySelectorAll('#projectsList .card button')[0].click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 4 (this session)'",
      ),
    "Main project did not reopen with revision 4",
  );
  await evaluate("document.querySelector('#projectsButton').click()");
  await evaluate("document.querySelectorAll('#projectsList .card button')[2].click()");
  assert.equal(
    await evaluate("document.querySelector('#prompt').value"),
    "A typed-only brief for a bike shop.",
  );

  // 4. A candidate and pending refinement text survive a switch.
  await evaluate("document.querySelector('#projectsButton').click()");
  await evaluate("document.querySelectorAll('#projectsList .card button')[0].click()");
  await waitFor(
    () =>
      evaluate(
        "document.querySelector('#draftState').textContent === 'Draft revision 4 (this session)'",
      ),
    "Main project did not reopen for the candidate check",
  );
  await evaluate("document.querySelector('#tabRefine').click()");
  await setValue("#refineInput", "Make the hero warmer.");
  await evaluate("document.querySelector('#refine').click()");
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Candidate did not appear before the switch",
  );
  await evaluate("document.querySelector('#projectsButton').click()");
  await evaluate("document.querySelectorAll('#projectsList .card button')[2].click()");
  assert.equal(
    await evaluate("document.querySelector('#prompt').value"),
    "A typed-only brief for a bike shop.",
  );
  await evaluate("document.querySelector('#projectsButton').click()");
  await evaluate("document.querySelectorAll('#projectsList .card button')[0].click()");
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Candidate did not survive the project switch",
  );
  assert.equal(
    await evaluate("document.querySelector('#draftState').textContent"),
    "Draft revision 4 (this session)",
  );
  assert.equal(
    await evaluate("document.querySelector('#refineInput').value"),
    "Make the hero warmer.",
  );
  await evaluate("document.querySelector('#candidateDiscard').click()");
  assert.equal(await evaluate("document.querySelector('#candidatePanel').hidden"), true);

  // 5. Delayed refinement: project controls are disabled while busy, a
  // navigation click is a no-op, and the result lands in the right project.
  await setValue("#refineInput", "Make it warmer. [slow]");
  await evaluate("document.querySelector('#refine').click()");
  assert.equal(await evaluate("document.querySelector('#projectsButton').disabled"), true);
  assert.equal(await evaluate("document.querySelector('#newProjectButton').disabled"), true);
  await evaluate("document.querySelector('#newProjectButton').click()");
  assert.equal(await evaluate("document.querySelector('#projectsView').hidden"), true);
  assert.equal(
    await evaluate("document.querySelector('#draftState').textContent"),
    "Draft revision 4 (this session)",
  );
  await waitFor(
    () => evaluate("document.querySelector('#candidatePanel').hidden === false"),
    "Delayed refinement candidate did not appear",
  );
  assert.equal(
    await evaluate("document.querySelector('#draftState').textContent"),
    "Draft revision 4 (this session)",
  );
  await evaluate("document.querySelector('#candidateDiscard').click()");

  // 6. Publish handlers remain blocked after busy reset.
  await evaluate("document.querySelector('#publish').click()");
  await evaluate("document.querySelector('#publishConfirm').click()");
  assert.equal(await evaluate("document.querySelector('#publishDialog').hidden"), true);
  assert.equal(publishCount, 0);
  assert.equal(unpublishCount, 0);

  // 7. Deleting the current project needs confirmation, never resurrects it,
  // and never unpublishes: the releases stay listed for the other project.
  await evaluate("document.querySelector('#projectsButton').click()");
  const cards = () => evaluate("document.querySelectorAll('#projectsList .card').length");
  assert.equal(await cards(), 2);
  await evaluate(
    "(()=>{const b=[...document.querySelectorAll('#projectsList .card button')].find(x=>x.textContent==='Delete'); b.click(); return true;})()",
  );
  assert.match(
    await evaluate("document.querySelector('#status').textContent"),
    /does not unpublish anything/,
  );
  assert.equal(await cards(), 2);
  await evaluate(
    "(()=>{const b=[...document.querySelectorAll('#projectsList .card button')].find(x=>x.textContent==='Click again to confirm delete'); b.click(); return true;})()",
  );
  assert.equal(await cards(), 1);
  assert.equal(await evaluate("document.querySelector('#landing').hidden"), false);
  assert.equal(await evaluate("document.querySelector('#prompt').value"), "");

  // 8. Reopen the remaining project: its typed-only brief is intact.
  await evaluate("document.querySelectorAll('#projectsList .card button')[0].click()");
  assert.equal(
    await evaluate("document.querySelector('#prompt').value"),
    "A typed-only brief for a bike shop.",
  );
  assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
  // No publish or unpublish request reached the server at any point.
  assert.equal(publishCount, 0, "publish POSTs");
  assert.equal(unpublishCount, 0, "unpublish POSTs");
  console.log(
    "PASS: Publish boundary, monotonic revisions, project switching keeps pending work, busy guards and delete confirmation at " +
      width,
  );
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
    await open("gemma", "Default · Gemma 4 26B");
    // The model selector lives in the collapsible inspiration options.
    await evaluate("document.querySelector('#optionsToggle').click()");
    await waitFor(
      () => evaluate("document.querySelector('#options').hidden === false"),
      "Inspiration options did not open",
    );
    const state = await evaluate(
      '(()=>{const s=document.querySelector("#model"); const b=s.getBoundingClientRect(); return {values:[...s.options].map(o=>o.value),value:s.value,label:s.labels[0].textContent,left:b.left,right:b.right,width:b.width,viewport:innerWidth};})()',
    );
    assert.deepEqual(state.values, ["auto", "gemma", "qwen", "glm", "gpt"]);
    assert.equal(state.value, "auto");
    assert.equal(state.label, "AI model");
    assert.equal(state.viewport, width);
    assert.ok(state.width > 0 && state.left >= 0 && state.right <= width + 1);
    await evaluate('document.querySelector("#model").focus()');
    assert.equal(await evaluate("document.activeElement.id"), "model");
    const key = { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    assert.equal(await evaluate('document.querySelector("#model").value'), "gemma");
    await open("qwen", "Default · Qwen 2.5 Coder");
    await open("bad", "Default · Unavailable");
    assert.equal(await evaluate('document.querySelector("#model").options.length'), 5);
    await open("gemma", "Default · Gemma 4 26B");
    await creationChecks(width);
    await projectChecks(width);
    await featurePickerChecks(width);
    console.log("PASS: Studio selector, keyboard, configured default and recovery at " + width);
  }
} finally {
  ws?.close();
  chrome.kill();
  await closed;
  server.close();
  await rm(dir, { recursive: true, force: true });
}
