// Studio section editor in Chromium (#117 item 11). Local fixtures and the
// real Worker with mocked inference; no Cloudflare calls, no quota.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile as writeFixture } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import worker from "../src/worker.mjs";

const secret = "s".repeat(40);
const reply = JSON.stringify({
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: {
        title: "Corner Cafe",
        body: "Small-batch coffee on Main Street.",
        ctaLabel: "Visit us",
        ctaTarget: "contact",
      },
    },
    {
      id: "menu",
      kind: "menu",
      fields: { title: "Menu", body: "Espresso, pour-over and pastries." },
    },
    {
      id: "contact",
      kind: "contact",
      fields: { title: "Find us", body: "1 Main St, open 7 to 3." },
    },
  ],
});
const claimedActions = new Set();
const DB = {
  prepare(sql) {
    // Single-use rewrite action claims ("!section-action:<id>").
    if (sql.includes("DO NOTHING RETURNING count"))
      return {
        bind: (key) => ({
          all: async () => {
            const fresh = !claimedActions.has(key);
            claimedActions.add(key);
            return { success: true, results: fresh ? [{ count: 1 }] : [] };
          },
        }),
      };
    return {
      bind(day, key, neurons) {
        return {
          all: async () => ({
            success: true,
            results: [
              { day, count: 1 },
              { day: key, count: neurons },
            ],
          }),
        };
      },
    };
  },
};
const env = {
  PILOT_TOKEN: secret,
  DB,
  SECTION_GENERATION: "on",
  SECTION_REFINE: "on",
  AI: {
    // Section plans get the JSON reply; the HTML path gets a plain page.
    run: async (id, options) => ({
      choices: [
        {
          message: {
            content: /You edit one section/.test(options.messages[0].content)
              ? JSON.stringify({ body: "Warm espresso and weekend brunch." })
              : /editable sections/.test(options.messages[0].content)
                ? reply
                : '<!doctype html><html lang="en"><head><title>Cafe</title></head><body><main><h1>Corner Cafe</h1><p>Coffee.</p></main></body></html>',
          },
          finish_reason: "stop",
        },
      ],
    }),
  },
};
const requests = [];
const assets = new Map();
for (const name of [
  "index.html",
  "style.css",
  "app.js",
  "design.js",
  "content-csp.js",
  "reference-visual.js",
  "starter-previews.js",
  "section-editor.js",
  "photo-swap.js",
  "feature-labels.js",
  "curated-detection.js",
  "curated-photos.js",
  "curated-photos-data.js",
  "studio-public-auth.js",
]) {
  assets.set("/" + name, await readFile(new URL("../public/" + name, import.meta.url)));
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/health" || url.pathname === "/api/model-default") {
      const response = await worker.fetch(new Request("https://studio.test" + url.pathname), env);
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      requests.push({ path: url.pathname, body: JSON.parse(body) });
      const response = await worker.fetch(
        new Request("https://studio.test" + url.pathname, {
          method: req.method,
          headers: { ...req.headers, accept: "application/json" },
          body,
        }),
        env,
      );
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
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
const dir = await mkdtemp(join(tmpdir(), "liveward-section-editor-"));
const importFile = join(dir, "import.html");
await writeFixture(
  importFile,
  "<!doctype html><html><head><title>i</title></head><body><main><h1>Imported</h1></main></body></html>",
);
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
async function open() {
  await send("Page.navigate", { url: origin + "/?t=" + Date.now() });
  await waitFor(
    () => evaluate('document.querySelector("#sectionOption")?.hidden === false'),
    "Studio did not offer editable sections",
  );
}
const srcdoc = () => evaluate('document.querySelector("#preview").srcdoc');
const code = () => evaluate('document.querySelector("#code").value');
const sectionStatus = () => evaluate('document.querySelector("#sectionStatus").textContent');
const idle = () =>
  waitFor(() => evaluate('!document.querySelector("#generate").disabled'), "Studio stayed busy");
async function typeField(field, value) {
  await evaluate(
    '(()=>{const f=document.querySelector("#sectionField-' +
      field +
      '");f.value=' +
      JSON.stringify(value) +
      ';f.dispatchEvent(new Event("input"));})()',
  );
}
async function click(id) {
  await evaluate('document.querySelector("#' + id + '").click()');
}
async function generate(editable) {
  const before = requests.length;
  await evaluate(
    '(()=>{document.querySelector("#token").value=' +
      JSON.stringify(secret) +
      ';const p=document.querySelector("#prompt");p.value="A corner cafe";p.dispatchEvent(new Event("input"));document.querySelector("#editableSections").checked=' +
      editable +
      ';document.querySelector("#generate").click();})()',
  );
  await waitFor(() => requests.length > before, "No generate request");
  await waitFor(
    () => evaluate('/Website generated/.test(document.querySelector("#status").textContent)'),
    "Generation did not finish",
  ).catch(async (e) => {
    throw Error(
      e.message + ": " + (await evaluate('document.querySelector("#status").textContent')),
    );
  });
  await idle();
  return requests.at(-1).body;
}
try {
  await waitFor(() => endpoint, "Chromium debugging endpoint did not start: " + stderr);
  const targets = await fetch(endpoint + "/json/list").then((r) => r.json());
  const page = targets.find((target) => target.type === "page");
  assert.ok(page, "Missing Chromium page");
  ws = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("WebSocket timeout")), 10000);
    ws.addEventListener("open", () => (clearTimeout(timer), resolve()), { once: true });
    ws.addEventListener("error", () => (clearTimeout(timer), reject(Error("WebSocket failed"))), {
      once: true,
    });
  });
  for (const width of [1440, 390]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await open();
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), true);

    // Library picks and editable sections can't be combined (Dot #122):
    // picking a feature by keyboard unticks and disables the section box
    // with a note; removing the last pick restores the person's choice.
    const option = () =>
      evaluate(
        '(()=>{const b=document.querySelector("#editableSections");return {checked:b.checked,disabled:b.disabled,note:document.querySelector("#sectionOptionNote").textContent};})()',
      );
    const space = async () => {
      for (const type of ["keyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", {
          type,
          key: " ",
          code: "Space",
          windowsVirtualKeyCode: 32,
          ...(type === "keyDown" ? { text: " " } : {}),
        });
    };
    const firstPick = 'document.querySelector("#featureLibraryList input")';
    const sent = requests.length;
    await evaluate(
      '(()=>{const t=document.querySelector("#optionsToggle");if(t.getAttribute("aria-expanded")!=="true")t.click();})()',
    );
    for (const preference of [true, false]) {
      await evaluate(
        '(()=>{const b=document.querySelector("#editableSections");if(b.checked!==' +
          preference +
          ")b.click();})()",
      );
      await evaluate(firstPick + ".focus()");
      await space();
      assert.equal(await evaluate(firstPick + ".checked"), true, "Space picks the feature");
      const locked = await option();
      assert.equal(locked.checked, false, "section box shows unticked with a pick");
      assert.equal(locked.disabled, true, "section box is disabled with a pick");
      assert.match(locked.note, /Not available with library features/);
      await space();
      assert.equal(await evaluate(firstPick + ".checked"), false, "Space removes the pick");
      assert.deepEqual(
        await option(),
        { checked: preference, disabled: false, note: "" },
        "removing the last pick restores the section choice",
      );
    }
    assert.equal(requests.length, sent, "choosing features never submits a generation");

    // Unticked: no structured flag and no editor.
    assert.equal("structured" in (await generate(false)), false, "unticked sends no flag");
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), true);

    // Ticked: editable sections and the editor list.
    assert.equal((await generate(true)).structured, true);
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), false);
    // The editor opens in the Sections tab of the editor stage, and says
    // applied changes are undoable revisions kept in this tab (Muse P2 5).
    assert.equal(await evaluate('document.querySelector("#editor").hidden'), false);
    assert.equal(
      await evaluate('document.querySelector("#tabSections").getAttribute("aria-selected")'),
      "true",
    );
    assert.equal(await evaluate('document.querySelector("#sectionsReadOnly").hidden'), true);
    assert.equal(
      await evaluate("document.activeElement?.dataset?.sectionId"),
      "hero",
      "focus lands on the first section after Generate",
    );
    assert.match(
      await evaluate('document.querySelector("#sectionEditor").textContent'),
      /draft revision you can undo.*stay in this tab/s,
    );
    const labels = await evaluate(
      '[...document.querySelectorAll("#sectionList button")].map(b=>b.textContent)',
    );
    assert.deepEqual(labels, ["Hero: Corner Cafe", "Menu: Menu", "Contact: Find us"]);
    const draft = await code();

    // Select: highlighted in the preview only, never in the draft.
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    assert.equal(
      await evaluate(
        'document.querySelector("#sectionList button[data-section-id=menu]").getAttribute("aria-pressed")',
      ),
      "true",
    );
    assert.match(await srcdoc(), /data-liveward-highlight>\[data-section-id="menu"\]/);
    // Focus stays on the re-rendered section button (Muse P2 1).
    assert.equal(await evaluate("document.activeElement?.dataset?.sectionId"), "menu");
    assert.match(await sectionStatus(), /^Menu is outlined in the preview/);
    assert.doesNotMatch(await code(), /data-liveward-highlight/);
    assert.equal(await evaluate('document.querySelector("#sectionPreview").disabled'), true);
    assert.equal(await evaluate('document.querySelector("#sectionApply").disabled'), true);

    // Preview then Cancel: the draft is unchanged.
    await typeField("title", "Our menu");
    assert.equal(await evaluate('document.querySelector("#sectionPreview").disabled'), false);
    await click("sectionPreview");
    await waitFor(async () => /Previewing your change/.test(await sectionStatus()), "No preview");
    assert.match(await srcdoc(), /Our menu/);
    assert.equal(
      await evaluate("document.activeElement?.id"),
      "sectionApply",
      "focus moves to Apply",
    );
    assert.equal(await code(), draft, "preview does not change the draft");
    assert.equal(requests.at(-1).path, "/api/sections/preview");
    assert.deepEqual(requests.at(-1).body.changes, { title: "Our menu" });
    // Typing after a preview clears it and says so (Muse P2 5).
    await typeField("title", "Our menu!");
    assert.match(await sectionStatus(), /preview was cleared/);
    await click("sectionCancel");
    assert.equal(await evaluate("document.activeElement?.id"), "sectionField-title");
    assert.doesNotMatch(await srcdoc(), /Our menu/);
    assert.equal(await code(), draft);
    assert.equal(
      await evaluate('document.querySelector("#sectionField-title").value'),
      "Menu",
      "cancel restores the field",
    );

    // Clearing a heading alone: dirty (Cancel available), Preview refused
    // with a field message; with a valid body edit too, still no partial
    // Preview; Cancel restores the original (LW122 ChatGPT 1).
    const disabled = (id) => evaluate('document.querySelector("#' + id + '").disabled');
    await typeField("title", "");
    assert.equal(await disabled("sectionPreview"), true, "blank heading blocks preview");
    assert.equal(await disabled("sectionCancel"), false, "cancel available for a cleared field");
    assert.match(await sectionStatus(), /Heading can't be empty/);
    // The error is tied to its field (Muse P2 4).
    assert.deepEqual(
      await evaluate(
        '(()=>{const f=document.querySelector("#sectionField-title");return [f.getAttribute("aria-invalid"),f.getAttribute("aria-describedby")];})()',
      ),
      ["true", "sectionField-title-count sectionStatus"],
    );
    // Fixing the problem clears its message (LW122 Muse P2-4).
    await typeField("title", "Menu again");
    assert.equal(await sectionStatus(), "Ready to preview your change.");
    await typeField("title", "");
    await typeField("body", "A valid new body.");
    assert.equal(await disabled("sectionPreview"), true, "no partial preview");
    assert.equal(await disabled("sectionApply"), true);
    await click("sectionCancel");
    assert.equal(await evaluate('document.querySelector("#sectionField-title").value'), "Menu");
    assert.equal(
      await evaluate('document.querySelector("#sectionField-body").value'),
      "Espresso, pour-over and pastries.",
    );
    assert.equal(await code(), draft, "cancel leaves the draft unchanged");
    assert.equal(await disabled("sectionCancel"), true);

    // A long paste is kept and counted, never cut (Muse P2 4).
    await typeField("title", "x".repeat(170));
    assert.equal(await evaluate('document.querySelector("#sectionField-title").value.length'), 170);
    assert.equal(
      await evaluate('document.querySelector("#sectionField-title-count").textContent'),
      "170 / 160",
    );
    assert.match(await sectionStatus(), /Heading is too long: keep it to 160 characters/);
    assert.equal(await disabled("sectionPreview"), true);
    await click("sectionCancel");

    // Switching sections with unsaved edits says they were discarded (Muse P2 2).
    await typeField("body", "Not kept");
    await evaluate(
      'document.querySelector("#sectionList button[data-section-id=contact]").click()',
    );
    assert.match(await sectionStatus(), /^Unsaved changes to Menu were discarded\./);
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    assert.equal(
      await evaluate('document.querySelector("#sectionField-body").value'),
      "Espresso, pour-over and pastries.",
    );

    // Invalid text: typed message, draft unchanged.
    await typeField("title", "<b>Menu</b>");
    await click("sectionPreview");
    await waitFor(async () => /must not .* use < or >/.test(await sectionStatus()), "No error");
    assert.equal(await code(), draft);
    assert.equal(await evaluate('document.querySelector("#sectionApply").disabled'), true);

    // Preview then Apply: the draft changes, the other sections do not.
    await typeField("title", "Our menu");
    await typeField("body", "Espresso & pastries.");
    await click("sectionPreview");
    await waitFor(async () => /Previewing your change/.test(await sectionStatus()), "No preview");
    await click("sectionApply");
    const applied = await code();
    assert.match(applied, /Our menu/);
    assert.match(applied, /Espresso &amp; pastries\./);
    assert.doesNotMatch(applied, /data-liveward-highlight/);
    const hero = /<section[^>]*data-section-id="hero"[\s\S]*?<\/section>/;
    assert.equal(applied.match(hero)[0], draft.match(hero)[0], "other sections unchanged");
    assert.match(await sectionStatus(), /applied as draft revision \d+\. Undo reverts it/);
    assert.equal(await evaluate("document.activeElement?.dataset?.sectionId"), "menu");
    assert.equal(
      await evaluate(
        'document.querySelector("#sectionList button[data-section-id=menu]").textContent',
      ),
      "Menu: Our menu",
    );

    // AI rewrite of one section: preview first, then Apply.
    assert.equal(await evaluate('document.querySelector("#sectionAi").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#sectionRefine").disabled'), true);
    await evaluate(
      '(()=>{const t=document.querySelector("#sectionInstruction");t.value="Warmer, mention brunch";t.dispatchEvent(new Event("input"));})()',
    );
    const beforeAi = await code();
    await click("sectionRefine");
    await waitFor(
      async () => /AI suggested a new text/.test(await sectionStatus()),
      "No AI preview",
    );
    assert.equal(requests.at(-1).path, "/api/sections/refine");
    assert.equal(requests.at(-1).body.sectionId, "menu");
    assert.match(requests.at(-1).body.actionId, /^[0-9a-f-]{36}$/, "one action id per click");
    assert.match(await srcdoc(), /weekend brunch/);
    assert.equal(await code(), beforeAi, "AI preview does not change the draft");
    // The suggested text is readable in the panel (LW123 Muse P2-4).
    assert.equal(await evaluate('document.querySelector("#sectionSuggestion").hidden'), false);
    assert.match(
      await evaluate('document.querySelector("#sectionSuggestionFields").textContent'),
      /Warm espresso and weekend brunch\./,
    );
    // While that candidate awaits Apply or Cancel, Rewrite is disabled and
    // a forced second call sends nothing (LW123 ChatGPT 1).
    assert.equal(await disabled("sectionRefine"), true, "rewrite disabled while pending");
    const pendingCount = requests.length;
    await evaluate(
      '(()=>{const b=document.querySelector("#sectionRefine");b.disabled=false;b.click();})()',
    );
    await delay(200);
    assert.equal(requests.length, pendingCount, "no second refine request or charge");
    assert.match(await srcdoc(), /weekend brunch/, "first candidate still previewed");
    await click("sectionApply");
    const aiApplied = await code();
    assert.match(aiApplied, /Warm espresso and weekend brunch\./);
    assert.match(aiApplied, /Our menu/, "earlier manual edit kept");
    assert.equal(await evaluate('document.querySelector("#sectionSuggestion").hidden'), true);

    // CTA target: a select of this page's sections.
    await evaluate('document.querySelector("#sectionList button[data-section-id=hero]").click()');
    const options = await evaluate(
      '[...document.querySelector("#sectionField-ctaTarget").options].map(o=>o.value)',
    );
    assert.deepEqual(options, ["", "menu", "contact"], "no self-target option");

    // Layout: the editor fits the viewport; desktop and mobile preview toggle.
    const box = await evaluate(
      '(()=>{const b=document.querySelector("#sectionEditor").getBoundingClientRect();return {left:b.left,right:b.right,width:b.width};})()',
    );
    assert.ok(box.width > 0 && box.left >= 0 && box.right <= width + 1, "editor fits");
    await click("mobile");
    assert.equal(
      await evaluate('document.querySelector("#preview").classList.contains("mobile")'),
      true,
    );
    if (process.env.SCREENSHOT_DIR) {
      await evaluate('document.querySelector("#sectionEditor").scrollIntoView()');
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(process.env.SCREENSHOT_DIR, "section-editor-" + width + ".png"),
        Buffer.from(shot.data, "base64"),
      );
    }
    await click("desktop");

    // Uncommitted HTML edits block a section preview until committed or
    // discarded, so one change never silently replaces another.
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    await typeField("body", "Unsaved words");
    const beforeBlocked = requests.length;
    await evaluate(
      '(()=>{const c=document.querySelector("#code");c.value=c.value.replace("Our menu","Hand edit");c.dispatchEvent(new Event("input"));})()',
    );
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), false);
    await click("sectionPreview");
    assert.match(await sectionStatus(), /Commit or discard your HTML edits/);
    assert.equal(requests.length, beforeBlocked, "no request while HTML edits are uncommitted");
    // Committing the HTML edit (blur) is a change outside the editor: section
    // editing ends, and says unsaved section edits were lost (Muse P2 2).
    await evaluate('document.querySelector("#code").dispatchEvent(new Event("change"))');
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), true);
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /Section editing is off.*unsaved section edits were discarded/,
    );
    // Undo walks back through the HTML edit and both applied section changes.
    await click("undoButton");
    assert.equal(await code(), aiApplied, "undo reverts the HTML edit");
    await click("undoButton");
    assert.doesNotMatch(await code(), /weekend brunch/, "undo reverts the AI rewrite");
    await click("undoButton");
    assert.equal(await code(), draft, "undo reverts the manual section change");
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#sectionsReadOnly").hidden'), false);
    // An outside change that discards unsaved section edits says so, even
    // when the action writes its own status (LW122 Muse P2-2).
    await generate(true);
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    await typeField("body", "Never applied");
    await click("undoButton");
    assert.equal(await evaluate('document.querySelector("#sectionEditor").hidden'), true);
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /unsaved section edits were discarded/,
    );
    // An action that finishes after an await (importing a file) still shows
    // the discard notice beside its own message (LW122 Muse P2, 22a14fc).
    await generate(true);
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    await typeField("body", "Lost on import");
    const { root } = await send("DOM.getDocument");
    const { nodeId } = await send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "#import",
    });
    await send("DOM.setFileInputFiles", { nodeId, files: [importFile] });
    await waitFor(
      () => evaluate('document.querySelector("#status").textContent.startsWith("HTML imported.")'),
      "import did not finish",
    );
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /HTML imported\. Section editing is off.*unsaved section edits were discarded/,
    );
    // The notice is used once: the next status is the action's own.
    await evaluate('document.querySelector("#sample").click()');
    assert.equal(await evaluate('document.querySelector("#status").textContent'), "Sample loaded.");
    // Starting a new website says so in its own words (LW122 Muse P2, Dec 15).
    await generate(true);
    await evaluate('document.querySelector("#sectionList button[data-section-id=menu]").click()');
    await typeField("body", "Lost on new website");
    await click("newProjectButton");
    assert.match(
      await evaluate('document.querySelector("#status").textContent'),
      /^Started a new website\..*Section editing ended when you started a new website/,
    );
    console.log(
      "PASS: Studio section editor — list, highlight, preview, cancel, apply, typed errors, CTA targets, AI rewrite preview and apply, HTML-edit block and close, undo, discard notices (sync, after an import, new website), library picks lock the section option by keyboard at " +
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
