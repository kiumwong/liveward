// Create visible-status / keyboard / SR-prep acceptance. Local only,
// mocked contract, no counted retry, no live inference. Serves the
// Slice M tree read-only (rebase push in progress elsewhere).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "/home/hatch/workspace/liveward/combined-test-dec23-1907et-work/tree/node_modules/playwright-core/index.mjs";
const here = path.dirname(new URL(import.meta.url).pathname);
const root = "/home/hatch/workspace/liveward/slice-y-dec25-1341et/tree/public";
const out = path.join(here, "evidence");
fs.mkdirSync(out, { recursive: true });
const results = [], defects = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); };
const defect = (name, present, detail = "") => { defects.push({ name, present: !!present, detail: String(detail) }); console.log((present ? "DEFECT " : "OK ") + name + (detail ? " — " + detail : "")); };
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/") p = "/index.html";
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": mime[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: "/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome" });

async function compose(p, mode) {
  await p.route("**/api/**", (r) => r.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  await p.emulateMedia({ reducedMotion: "reduce" });
  await p.addInitScript(() => { globalThis.__LW_R92_FE1_ENABLED__ = "true"; });
  await p.goto(base + "/");
  await p.waitForTimeout(250);
  return p.evaluate(async (mode) => {
    const { composeLandingPiece } = await import("/lw-landing-entry.mjs");
    window.__calls = { submit: 0, last: null }; window.__identity = { verified: true, accountRef: "mock-a", epoch: 1, expiresAt: "2027-01-01T00:00:00.000Z" };
    const seam = { ...globalThis.__LW_JOIN_SEAM__, lease: () => ({ projectId: "p1" }) };
    const joined = {
      identityHolder: { get: () => window.__identity },
      mount: { refreshProjects: async () => { if (mode === "refresh-fail") throw Error("refresh_failed"); const v=document.getElementById("projectsView"); v.hidden=false; if(!document.getElementById("workspaceMountTitle")){const t=document.createElement("h2");t.id="workspaceMountTitle";t.tabIndex=-1;t.textContent="My websites";v.prepend(t);} } },
      creationContract: {
        supportsSelectedTemplate: mode === "template-supported",
        quota: async () => {
          if (mode === "stale-quota") return { stale: true, known: true, view: { known: true, stale: true, generateRemaining: 2, refineRemaining: 3, resetAtUtc: "2026-12-25T00:00:00.000Z", copy: "Free allowance: 2 of 2 generations and 3 of 3 refinements left today." } };
          if (mode === "identity-quota") { window.__identity = { verified: true, accountRef: "mock-b", epoch: 2, expiresAt: "2027-01-01T00:00:00.000Z" }; } if (mode === "identity-refresh") { window.__identity = { verified: true, accountRef: "mock-a", epoch: 1, expiresAt: "2028-06-01T00:00:00.000Z", status: "refreshed" }; }
          return { view: { known: true, generateRemaining: 2, refineRemaining: 3, resetAtUtc: "2026-12-25T00:00:00.000Z" }, known: true };
        },
        resolveInspiration: async () => ({ status: "resolved", references: [], failedUrls: [] }),
        submit: async (input) => {
          window.__calls.submit++; window.__calls.last = input; if (mode === "identity-submit") window.__identity = { verified: true, accountRef: "mock-b", epoch: 2, expiresAt: "2027-01-01T00:00:00.000Z" };
          await new Promise((r) => setTimeout(r, 700));
          if (mode === "fail") return { status: "failed_counted", canApply: () => false };
          document.getElementById("editButton")?.click(); // canonical flow showStage(editor)
          return { status: "completed", html: "<h1>Crumb</h1>", projectId: "p1", canApply: () => true };
        },
      },
    };
    const piece = composeLandingPiece({ env: { R92_FE1_ENABLED: "true" }, joined, seam });
    return { mounted: piece.mounted, wired: piece.controllerWired };
  }, mode);
}

for (const [label, w, h] of [["1440", 1440, 1000], ["390", 390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage(); const errors=[]; p.on("pageerror",e=>errors.push(e.message));
  await p.route("**/api/**", r=>r.fulfill({status:404,contentType:"application/json",body:"{}"}));
  await p.emulateMedia({reducedMotion:"reduce"}); await p.goto(base+"/"); await p.waitForTimeout(250);
  const off=await p.evaluate(()=>({rootHidden:document.getElementById("lw-landing-root").hidden,legacyHidden:document.getElementById("landing").hidden,mounted:document.getElementById("lw-landing-root").dataset.lwLandingMounted||null}));
  check(label+" flag-off legacy only",off.rootHidden&&!off.legacyHidden&&!off.mounted,JSON.stringify(off));
  await p.evaluate(()=>document.getElementById("editButton")?.click()); await p.waitForTimeout(100);
  const offEditor=await p.evaluate(()=>({rootHidden:document.getElementById("lw-landing-root").hidden,legacyHidden:document.getElementById("landing").hidden,editorHidden:document.getElementById("editor").hidden}));
  check(label+" flag-off editor legacy regression",offEditor.rootHidden&&offEditor.legacyHidden&&!offEditor.editorHidden,JSON.stringify(offEditor));
  await p.evaluate(()=>document.getElementById("homeButton")?.click()); await p.waitForTimeout(100);
  const offHome=await p.evaluate(()=>({rootHidden:document.getElementById("lw-landing-root").hidden,legacyHidden:document.getElementById("landing").hidden,editorHidden:document.getElementById("editor").hidden}));
  check(label+" flag-off Home legacy regression",offHome.rootHidden&&!offHome.legacyHidden&&offHome.editorHidden,JSON.stringify(offHome));
  check(label+" flag-off no errors/overflow",errors.length===0&&await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),errors.join(";"));
  await p.screenshot({path:path.join(out,`flag-off-legacy-${label}.png`)});
  await ctx.close();
}
for (const [label, w, h] of [["1440", 1440, 1000], ["390", 390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  const p = await ctx.newPage();
  const errors = []; p.on("pageerror", (e) => errors.push(e.message));
  const c = await compose(p, "ok");
  check(label + " compose signed-in wired", c.mounted && c.wired, JSON.stringify(c));
  await p.waitForTimeout(150);
  // keyboard order from brief
  await p.focus("#lw-landing-brief");
  await p.keyboard.type("A bakery in Queens with online ordering.");
  const order = [];
  for (let i = 0; i < 14; i++) {
    await p.keyboard.press("Tab");
    order.push(await p.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.tagName));
  }
  check(label + " keyboard reaches Create from brief", order.includes("lw-landing-create"), order.join(" > "));
  check(label + " no focus trap / body loss", !order.includes("BODY"), order.join(","));
  fs.writeFileSync(path.join(out, `focus-order-${label}.json`), JSON.stringify(order, null, 2));
  // create flow via keyboard: focus create, Enter
  await p.focus("#lw-landing-create");
  const outline = await p.evaluate(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + "/" + s.outlineWidth; });
  await p.keyboard.press("Enter");
  await p.waitForTimeout(350);
  const consent = await p.evaluate(() => ({
    open: document.getElementById("lw-landing-consent-dialog").open,
    quota: document.getElementById("lw-landing-consent-quota").textContent,
    focus: document.activeElement.id,
  }));
  check(label + " consent opens, exact reset, safe focus", consent.open && /midnight UTC/.test(consent.quota), JSON.stringify(consent));
  await p.check("#lw-landing-consent-check");
  await p.click("#lw-landing-consent-continue");
  await p.waitForTimeout(250);
  const during = await p.evaluate(() => ({
    visible: document.getElementById("lw-landing-create-status").textContent,
    sr: document.getElementById("lw-landing-status").textContent,
    busy: document.getElementById("lw-landing-create").getAttribute("aria-busy"),
    disabled: document.getElementById("lw-landing-create").disabled,
  }));
  check(label + " creating status visible + aria-busy + disabled", /Creating your website/.test(during.visible) && during.busy === "true" && during.disabled, JSON.stringify(during));
  check(label + " single live announcement (sr node empty/not live)", during.visible && during.sr === "", JSON.stringify(during));
  await p.screenshot({ path: path.join(out, `create-creating-${label}.png`) });
  await p.waitForTimeout(900);
  const after = await p.evaluate(() => ({
    visible: document.getElementById("lw-landing-create-status").textContent,
    sr: document.getElementById("lw-landing-status").textContent,
    focus: document.activeElement.id,
    submit: window.__calls.submit,
    busy: document.getElementById("lw-landing-create").getAttribute("aria-busy"),
  }));
  check(label + " ready status, editor focus, submit once, busy cleared", /ready in the editor/.test(after.visible) && after.focus === "editorHeading" && after.submit === 1 && !after.busy, JSON.stringify(after));
  check(label + " never claims Saved", !/Saved/.test(after.visible), after.visible);
  const screens = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, legacyHidden: document.getElementById("landing").hidden, editorHidden: document.getElementById("editor").hidden }));
  check(label + " editor stage hides R9.2+legacy, shows editor", screens.rootHidden && screens.legacyHidden && !screens.editorHidden, JSON.stringify(screens));
  await p.evaluate(() => document.getElementById("homeButton")?.click());
  await p.waitForTimeout(150);
  const home = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, legacyHidden: document.getElementById("landing").hidden, editorHidden: document.getElementById("editor").hidden, focus: document.activeElement.id }));
  check(label + " Home returns to R9.2 only", !home.rootHidden && home.legacyHidden && home.editorHidden, JSON.stringify(home));
  check(label + " Home focus rescued to landing heading (not body)", home.focus === "lw-landing-heading", JSON.stringify(home));
  await p.evaluate(() => document.getElementById("lw-landing-my-websites")?.click());
  await p.waitForTimeout(150);
  const projects = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, legacyHidden: document.getElementById("landing").hidden, projectsHidden: document.getElementById("projectsView").hidden, editorHidden: document.getElementById("editor").hidden, focus: document.activeElement.id }));
  check(label + " projects stage hides R9.2+legacy", projects.rootHidden && projects.legacyHidden && !projects.projectsHidden, JSON.stringify(projects));
  check(label + " dashboard focus on workspace title, editor hidden", projects.focus === "workspaceMountTitle" && projects.editorHidden, JSON.stringify(projects));
  await p.evaluate(() => document.getElementById("homeButton")?.click());
  await p.waitForTimeout(150);
  const home2 = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, legacyHidden: document.getElementById("landing").hidden, projectsHidden: document.getElementById("projectsView").hidden, focus: document.activeElement.id }));
  check(label + " Home from projects returns R9.2 only", !home2.rootHidden && home2.legacyHidden && home2.projectsHidden, JSON.stringify(home2));
  check(label + " Home from dashboard focus rescued to landing heading", home2.focus === "lw-landing-heading", JSON.stringify(home2));
  await p.screenshot({ path: path.join(out, `preview-landing-${label}.png`) });
  await p.screenshot({ path: path.join(out, `create-ready-${label}.png`) });
  check(label + " no page errors / no overflow", errors.length === 0 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), errors.join(";"));
  console.log(label + " create outline when focused:", outline);
  await ctx.close();

  // failure path
  const ctx2 = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  const p2 = await ctx2.newPage();
  await compose(p2, "fail");
  await p2.waitForTimeout(150);
  await p2.fill("#lw-landing-brief", "A bakery in Queens.");
  await p2.click("#lw-landing-create");
  await p2.waitForTimeout(350);
  await p2.check("#lw-landing-consent-check");
  await p2.click("#lw-landing-consent-continue");
  await p2.waitForTimeout(1100);
  const fail = await p2.evaluate(() => ({
    visible: document.getElementById("lw-landing-create-status").textContent,
    focus: document.activeElement.id,
    brief: document.getElementById("lw-landing-brief").value,
  }));
  check(label + " failure status honest, focus back to Create, idea kept", /didn't generate/.test(fail.visible) && fail.focus === "lw-landing-create" && fail.brief.includes("bakery"), JSON.stringify(fail));
  await p2.screenshot({ path: path.join(out, `create-failed-${label}.png`) });
  await ctx2.close();
}

for (const [label, w, h] of [["1440", 1440, 1000], ["390", 390, 844]]) {
  // Template honesty: unsupported selection blocks pre-consent, clear path creates from prompt.
  let ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  let p = await ctx.newPage(); const errs=[]; p.on("pageerror",e=>errs.push(e.message));
  await compose(p, "ok"); await p.waitForTimeout(150);
  await p.evaluate(() => document.querySelectorAll(".lw-landing-template")[0]?.click());
  await p.waitForTimeout(100);
  const tpl = await p.evaluate(() => ({ status: document.getElementById("lw-landing-create-status").textContent, label: document.querySelectorAll(".lw-landing-template")[0]?.textContent, brief: document.getElementById("lw-landing-brief").value.length }));
  check(label + " template unsupported disclosed on select", /isn't applied by Create yet/.test(tpl.status) && /not applied yet/.test(tpl.label) && tpl.brief > 20, JSON.stringify(tpl));
  await p.click("#lw-landing-create"); await p.waitForTimeout(150);
  const blocked = await p.evaluate(() => ({ open: document.getElementById("lw-landing-consent-dialog").open, status: document.getElementById("lw-landing-create-status").textContent, submit: window.__calls.submit, focusClass: document.activeElement.className }));
  check(label + " template unsupported blocks pre-consent zero dispatch", !blocked.open && blocked.submit === 0 && /nothing was sent/.test(blocked.status), JSON.stringify(blocked));
  await p.screenshot({ path: path.join(out, `template-unsupported-${label}.png`) });
  await p.evaluate(() => document.querySelectorAll(".lw-landing-template")[0]?.click());
  await p.waitForTimeout(100);
  const cleared = await p.evaluate(() => ({ status: document.getElementById("lw-landing-create-status").textContent, focusIndex: document.activeElement.dataset?.templateIndex, brief: document.getElementById("lw-landing-brief").value.length }));
  check(label + " template clear keeps edited prompt, announced once, focus stable index", /selection cleared/.test(cleared.status) && cleared.brief > 20 && cleared.focusIndex === "0", JSON.stringify(cleared));
  await p.click("#lw-landing-create"); await p.waitForTimeout(300); await p.check("#lw-landing-consent-check"); await p.click("#lw-landing-consent-continue"); await p.waitForTimeout(1000);
  const done = await p.evaluate(() => ({ status: document.getElementById("lw-landing-create-status").textContent, submit: window.__calls.submit, lastTemplate: window.__calls.last?.selectedTemplate, focus: document.activeElement.id }));
  check(label + " cleared template creates once from prompt to editor", done.submit === 1 && done.lastTemplate === -1 && /ready in the editor/.test(done.status) && done.focus === "editorHeading", JSON.stringify(done));
  await p.evaluate(() => document.getElementById("homeButton")?.click()); await p.waitForTimeout(120);
  const home = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, legacyHidden: document.getElementById("landing").hidden, editorHidden: document.getElementById("editor").hidden }));
  check(label + " template journey Home returns R9.2 only", !home.rootHidden && home.legacyHidden && home.editorHidden, JSON.stringify(home));
  check(label + " template journey no errors", errs.length === 0, errs.join(";"));
  await ctx.close();

  // Supported template passes through exactly.
  ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  p = await ctx.newPage(); await compose(p, "template-supported"); await p.waitForTimeout(150);
  await p.evaluate(() => document.querySelectorAll(".lw-landing-template")[1]?.click()); await p.waitForTimeout(80);
  await p.click("#lw-landing-create"); await p.waitForTimeout(300); await p.check("#lw-landing-consent-check"); await p.click("#lw-landing-consent-continue"); await p.waitForTimeout(1000);
  const sup = await p.evaluate(() => ({ submit: window.__calls.submit, lastTemplate: window.__calls.last?.selectedTemplate, prompt: window.__calls.last?.prompt || "", brief: document.getElementById("lw-landing-brief").value, status: document.getElementById("lw-landing-create-status").textContent }));
  check(label + " supported template dispatched exactly once", sup.submit === 1 && sup.lastTemplate === 1 && /ready/.test(sup.status), JSON.stringify({submit:sup.submit,lastTemplate:sup.lastTemplate}));
  check(label + " selected starter text present in prompt handed to submit", sup.prompt.length > 80 && sup.prompt === sup.brief.trim() && /palette|hero|section/i.test(sup.prompt), sup.prompt.slice(0,160));
  await ctx.close();

  // Stale quota + identity-change quota: unavailable, no counts/reset claim.
  for (const mode of ["stale-quota", "identity-quota"]) {
    ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
    p = await ctx.newPage(); await compose(p, mode); await p.waitForTimeout(150);
    await p.fill("#lw-landing-brief", "A bakery in Queens."); await p.click("#lw-landing-create"); await p.waitForTimeout(350);
    const q = await p.evaluate(() => ({ open: document.getElementById("lw-landing-consent-dialog").open, quota: document.getElementById("lw-landing-consent-quota").textContent }));
    check(label + " " + mode + " shows unavailable no stale counts", q.open && /couldn't check/.test(q.quota) && !/2 of 2|midnight UTC/.test(q.quota), JSON.stringify(q));
    await p.screenshot({ path: path.join(out, `${mode}-${label}.png`) });
    await ctx.close();
  }

  // Identity switch during submit: result not handed off/announced ready.
  ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  p = await ctx.newPage(); await compose(p, "identity-submit"); await p.waitForTimeout(150);
  await p.fill("#lw-landing-brief", "A bakery in Queens."); await p.click("#lw-landing-create"); await p.waitForTimeout(300); await p.check("#lw-landing-consent-check"); await p.click("#lw-landing-consent-continue"); await p.waitForTimeout(1100);
  const idr = await p.evaluate(() => ({ status: document.getElementById("lw-landing-create-status").textContent, submit: window.__calls.submit, brief: document.getElementById("lw-landing-brief").value }));
  check(label + " identity switch fences result, idea kept", idr.submit === 1 && /account changed/.test(idr.status) && !/ready in the editor/.test(idr.status) && idr.brief.includes("bakery"), JSON.stringify(idr));
  await p.screenshot({ path: path.join(out, `identity-switch-${label}.png`) });
  await ctx.close();

  // Filtered gallery: blocked-create focus lands on actual selected template (stable index).
  ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  p = await ctx.newPage(); await compose(p, "ok"); await p.waitForTimeout(150);
  const filtered = await p.evaluate(async () => {
    const names=[...document.querySelectorAll(".lw-landing-template")].map(b=>b.getAttribute("aria-label"));
    return names;
  });
  // select a later template, then filter gallery so its DOM position shifts
  await p.evaluate(() => document.querySelector('[data-template-index="5"]')?.click()); await p.waitForTimeout(100);
  const searchWord = await p.evaluate(() => document.querySelector('[data-template-index="5"] .lw-landing-tname')?.textContent || "");
  await p.fill("#lw-landing-search", searchWord); await p.waitForTimeout(100);
  await p.click("#lw-landing-create"); await p.waitForTimeout(150);
  const ff = await p.evaluate(() => ({ focusIndex: document.activeElement.dataset?.templateIndex, domPos: [...document.querySelectorAll(".lw-landing-template")].indexOf(document.activeElement), count: document.querySelectorAll(".lw-landing-template").length, status: document.getElementById("lw-landing-create-status").textContent }));
  check(label + " filtered gallery focus uses stable template index", ff.focusIndex === "5" && /nothing was sent/.test(ff.status), JSON.stringify({searchWord, ...ff}));
  await p.screenshot({ path: path.join(out, `filtered-template-focus-${label}.png`) });
  await ctx.close();

  // Dashboard refresh failure: stay on landing, honest announcement, no stage switch.
  ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  p = await ctx.newPage(); await compose(p, "refresh-fail"); await p.waitForTimeout(150);
  await p.evaluate(() => document.getElementById("lw-landing-my-websites")?.click()); await p.waitForTimeout(200);
  const rf = await p.evaluate(() => ({ rootHidden: document.getElementById("lw-landing-root").hidden, projectsHidden: document.getElementById("projectsView").hidden, status: document.getElementById("lw-landing-create-status").textContent }));
  check(label + " dashboard refresh failure stays on landing honestly", !rf.rootHidden && rf.projectsHidden && /couldn't open/.test(rf.status), JSON.stringify(rf));
  await ctx.close();

  // Same-account token refresh during quota: no false fence, counts known.
  ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  p = await ctx.newPage(); await compose(p, "identity-refresh"); await p.waitForTimeout(150);
  await p.fill("#lw-landing-brief", "A bakery in Queens."); await p.click("#lw-landing-create"); await p.waitForTimeout(350);
  const ir = await p.evaluate(() => ({ quota: document.getElementById("lw-landing-consent-quota").textContent }));
  check(label + " token refresh does not false-fence quota", /midnight UTC/.test(ir.quota), JSON.stringify(ir));
  await ctx.close();
}
// Slice R: independent landing gate client + no global spoof + focus restore.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r) => r.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  await p.goto(base + "/"); await p.waitForTimeout(250);
  const gate = await p.evaluate(async () => {
    const { loadLandingFlag } = await import("/studio-landing-config-client.mjs");
    const mk = (body) => async () => new Response(body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" } });
    globalThis.__LW_R92_FE1_ENABLED__ = "true";
    await import("/lw-landing.mjs?spoof=1");
    return {
      exactTrue: await loadLandingFlag({ fetchFn: mk('{"r92LandingEnabled":true}') }),
      workspaceTrue: await loadLandingFlag({ fetchFn: mk('{"workspaceMountEnabled":true}') }),
      falseBody: await loadLandingFlag({ fetchFn: mk('{"r92LandingEnabled":false}') }),
      globalSpoofMounted: document.getElementById("lw-landing-root")?.dataset?.lwLandingMounted === "true",
    };
  });
  check("landing gate exact-true only, workspace flag does not enable landing", gate.exactTrue && !gate.workspaceTrue && !gate.falseBody, JSON.stringify(gate));
  check("global flag spoof does not auto-mount landing", !gate.globalSpoofMounted, JSON.stringify(gate));
  const focus = await p.evaluate(() => {
    const seam = globalThis.__LW_JOIN_SEAM__;
    seam.showStage("editor");
    document.getElementById("tabDesign").focus();
    seam.showStage("landing"); // temporary fence
    const during = document.activeElement.id;
    seam.showStage("editor"); // restore
    return { during, after: document.activeElement.id };
  });
  check("focus rescued then restored to exact element on stage return", focus.after === "tabDesign", JSON.stringify(focus));
  await ctx.close();
}

// Combined candidate: Kevin Photos tab + dashboard signed-out gating (real mount code).
for (const [label, w, h] of [["1440", 1440, 1000], ["390", 390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  const p = await ctx.newPage(); const errors=[]; p.on("pageerror",e=>errors.push(e.message));
  await compose(p, "ok"); await p.waitForTimeout(150);
  await p.fill("#lw-landing-brief", "A bakery in Queens.");
  await p.click("#lw-landing-create"); await p.waitForTimeout(350);
  await p.check("#lw-landing-consent-check"); await p.click("#lw-landing-consent-continue"); await p.waitForTimeout(1100);
  const ready = await p.evaluate(() => ({ focus: document.activeElement.id, editorHidden: document.getElementById("editor").hidden, status: document.getElementById("lw-landing-create-status").textContent }));
  check(label + " combined Create->editor ready focus", ready.focus === "editorHeading" && !ready.editorHidden && /ready in the editor/.test(ready.status), JSON.stringify(ready));
  await p.click("#tabPhotos"); await p.waitForTimeout(100);
  const photos = await p.evaluate(() => ({ panelHidden: document.getElementById("photosPanel").hidden, selected: document.getElementById("tabPhotos").getAttribute("aria-selected"), upload: !!document.querySelector("#photosPanel #imageUpload"), designHidden: document.getElementById("designPanel").hidden }));
  check(label + " combined Photos tab panel + upload, Design hidden", !photos.panelHidden && photos.selected === "true" && photos.upload && photos.designHidden, JSON.stringify(photos));
  await p.screenshot({ path: path.join(out, `combined-photos-${label}.png`) });
  const dash = await p.evaluate(async () => {
    const { createStudioMount } = await import("/workspace-mount.mjs?combined=1");
    const m = createStudioMount({ document, fetchFn: async () => ({ ok: false, status: 401, json: async () => null }), flags: { workspaceMountEnabled: true } });
    await new Promise(r => setTimeout(r, 150));
    const g = (id) => document.getElementById(id);
    return { enabled: m.enabled, beforeEditor: !!(g("workspaceMount") && g("editor") && (g("workspaceMount").compareDocumentPosition(g("editor")) & Node.DOCUMENT_POSITION_FOLLOWING)),
      saveHidden: g("workspaceSave")?.hidden, searchHidden: g("lw-workspace-project-search")?.hidden, listHidden: g("workspaceProjectList")?.hidden,
      status: g("workspaceSaveStatus")?.textContent, searchStatusLive: g("lw-workspace-project-search-status")?.getAttribute("aria-live") };
  });
  check(label + " combined dashboard mounts before editor, signed-out private controls hidden", dash.enabled && dash.beforeEditor && dash.saveHidden && dash.searchHidden && dash.listHidden, JSON.stringify(dash));
  check(label + " combined signed-out status honest, never Saved", /Signed out|Checking your account/.test(dash.status) && !/^Saved/.test(dash.status), JSON.stringify(dash));
  check(label + " dashboard search count ordinary text, no second live region", dash.searchStatusLive === null, JSON.stringify(dash));
  check(label + " combined no page errors / overflow", errors.length === 0 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), errors.join(";"));
  await ctx.close();
}

// Slice V: settled dashboard search through ONE shared announcer +
// canonical template prompt composition (real createCreationContract).
for (const [label, w, h] of [["1440", 1440, 1000], ["390", 390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/New_York" });
  const p = await ctx.newPage(); const errors=[]; p.on("pageerror",e=>errors.push(e.message));
  await p.route("**/api/**", r=>r.fulfill({status:404,contentType:"application/json",body:"{}"}));
  await p.emulateMedia({reducedMotion:"reduce"}); await p.goto(base+"/"); await p.waitForTimeout(250);
  const setup = await p.evaluate(async () => {
    const { createStudioMount } = await import("/workspace-mount.mjs?slice-v=1");
    const REF_A="w1_"+"a".repeat(43), REF_B="w1_"+"b".repeat(43);
    window.__ident={epoch:1,accountRef:REF_A,keyId:"k1",expiresAt:Date.now()+3600000};
    const projects={[REF_A]:[{projectId:"p-a",title:"Alpha bakery",revision:3},{projectId:"p-c",title:"Cafe Beta",revision:1}],[REF_B]:[{projectId:"p-b",title:"Beta site",revision:1}]};
    const json=(status,body)=>({ok:status<300,status,json:async()=>body});
    const fetchFn=async(url,opts={})=>{
      if(url==="/api/workspace/account-binding") return json(200,{...window.__ident});
      if(url==="/api/projects"){ const ref=opts.headers?.["X-Liveward-Account-Ref"]; if(ref!==window.__ident.accountRef) return json(409,{error:"session_changed"});
        return json(200,{epoch:window.__ident.epoch,accountRef:window.__ident.accountRef,projects:projects[window.__ident.accountRef]}); }
      return json(404,{error:"not_found"});
    };
    document.documentElement.dataset.workspaceMount="on";
    const m=createStudioMount({document,fetchFn,flags:{workspaceMountEnabled:true},storage:null,channel:null});
    window.__mount=m; window.__REF_B=REF_B;
    await m.refreshIdentity(); await m.refreshProjects();
    document.getElementById("projectsView")?.removeAttribute("hidden");
    const g=id=>document.getElementById(id);
    return {enabled:m.enabled,searchHidden:g("lw-workspace-project-search").hidden,cards:document.querySelectorAll("#workspaceProjectList li").length,
      liveRegions:document.querySelectorAll('#workspaceMount [role="status"]').length,
      searchLive:g("lw-workspace-project-search-status").getAttribute("aria-live")};
  });
  check(label+" sliceV dashboard active, one shared live region", setup.enabled && !setup.searchHidden && setup.cards===2 && setup.liveRegions===1 && setup.searchLive===null, JSON.stringify(setup));
  await p.focus("#lw-workspace-project-search"); await p.keyboard.type("bakery"); await p.waitForTimeout(150);
  const typing=await p.evaluate(()=>({count:document.getElementById("lw-workspace-project-search-status").textContent,shared:document.getElementById("workspaceSaveStatus").textContent}));
  check(label+" sliceV typing shows visible count, not yet announced", /1 of 2/.test(typing.count) && !/1 of 2/.test(typing.shared), JSON.stringify(typing));
  await p.waitForTimeout(750);
  const settled=await p.evaluate(()=>({count:document.getElementById("lw-workspace-project-search-status").textContent,shared:document.getElementById("workspaceSaveStatus").textContent,visible:[...document.querySelectorAll("#workspaceProjectList li")].filter(li=>!li.hidden).length}));
  check(label+" sliceV settled search announced via shared region once", settled.shared==="1 of 2 websites shown" && settled.visible===1, JSON.stringify(settled));
  await p.fill("#lw-workspace-project-search","zzzz"); await p.waitForTimeout(800);
  const zero=await p.evaluate(()=>({count:document.getElementById("lw-workspace-project-search-status").textContent,shared:document.getElementById("workspaceSaveStatus").textContent}));
  check(label+" sliceV zero results announced settled", zero.shared==="No websites match your search" && zero.count===zero.shared, JSON.stringify(zero));
  await p.fill("#lw-workspace-project-search",""); await p.waitForTimeout(800);
  const cleared=await p.evaluate(()=>({count:document.getElementById("lw-workspace-project-search-status").textContent,shared:document.getElementById("workspaceSaveStatus").textContent,visible:[...document.querySelectorAll("#workspaceProjectList li")].filter(li=>!li.hidden).length}));
  check(label+" sliceV clearing announced settled, all shown", /Search cleared\. 2 of 2/.test(cleared.shared) && cleared.count==="" && cleared.visible===2, JSON.stringify(cleared));
  await p.screenshot({path:path.join(out,`dashboard-search-${label}.png`)});
  // account switch clears stale search
  await p.fill("#lw-workspace-project-search","bakery"); await p.waitForTimeout(100);
  const switched=await p.evaluate(async()=>{ window.__ident={epoch:2,accountRef:window.__REF_B,keyId:"k1",expiresAt:Date.now()+3600000};
    await window.__mount.refreshIdentity(); await window.__mount.refreshProjects(); await new Promise(r=>setTimeout(r,800));
    return {q:document.getElementById("lw-workspace-project-search").value,count:document.getElementById("lw-workspace-project-search-status").textContent,
      shared:document.getElementById("workspaceSaveStatus").textContent,titles:[...document.querySelectorAll("#workspaceProjectList li")].map(li=>li.textContent)}; });
  check(label+" sliceV account switch clears stale search, no stale announcement", switched.q==="" && switched.count==="" && !/bakery|1 of 2/.test(switched.shared), JSON.stringify(switched));
  // canonical contract: starter text reaches canonical send prompt box
  const canon=await p.evaluate(async()=>{
    const { createCreationContract } = await import("/join/studio-join.mjs?slice-v=1");
    const { LW_STARTERS } = await import("/lw-landing-data.mjs");
    const starter=LW_STARTERS[1]; const prompt=starter.prompt.replace("{name}","my business");
    let sentPrompt=null,sentKind=null;
    const contract=createCreationContract({doc:document,identityHolder:{get:()=>({accountRef:"a",epoch:1})},
      quotaAdapter:{refresh:async()=>({known:true,stale:false}),snapshot:{},clearForOperation:()=>{}},
      appSeam:{getCurrentProjectId:()=>"p1",getHtml:()=>"<h1>x</h1>"},
      submit:async(kind)=>{sentKind=kind;sentPrompt=document.getElementById("prompt").value;return{status:"ok"};}});
    const r=await contract.submit({kind:"generate",prompt,siteName:"",selectedTemplate:1,references:[]});
    return {status:r.status,echo:r.selectedTemplate,sentKind,promptLen:prompt.length,sentLen:sentPrompt?.length,same:sentPrompt===prompt,
      hasPalette:/palette/i.test(sentPrompt||""),declared:contract.supportsSelectedTemplate??null};
  });
  check(label+" sliceV starter text reaches canonical send, metadata echoed, capability declared (#239)", canon.status==="completed"&&canon.echo===1&&canon.same&&canon.hasPalette&&canon.declared===true, JSON.stringify(canon));
  check(label+" sliceV no page errors", errors.length===0, errors.join(";"));
  await ctx.close();
}
await browser.close(); server.close();
fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({ results, defects }, null, 2));
const fail = results.filter((r) => !r.ok);
console.log(`${results.length - fail.length}/${results.length} PASS, defects present: ${defects.filter(d => d.present).length}/${defects.length}`);
process.exit(fail.length ? 1 : 0);
