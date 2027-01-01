// Real Chromium contrast check for the section renderer (#110, ChatGPT
// review 7590844299). Renders fixtures (default theme, a second titled hero,
// alternating tinted sections, a custom theme) and, for every text element,
// compares its computed colour with the computed background of the nearest
// ancestor that paints one. Every pair must reach 4.5:1. No network: the
// documents are loaded from a local server and contain no external URLs.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { renderRevision } from "../src/section-render.mjs";
import { PALETTE_PRESETS } from "../public/join/palette-studio.mjs";

const base = {
  id: "rev-a",
  sectionContractVersion: 1,
  sections: [
    {
      id: "top",
      kind: "header",
      fields: { title: "Cafe", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Fresh tea", body: "Daily", ctaLabel: "Menu", ctaTarget: "menu" },
    },
    { id: "hero-two", kind: "hero", fields: { title: "Second hero", body: "More" } },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Scones" } },
    { id: "about", kind: "about", fields: { title: "About", body: "Family run" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
    { id: "foot", kind: "footer", fields: { title: "Cafe", body: "Open 8 to 4" } },
  ],
};
const custom = `[data-liveward-theme="1"] {
  --lw-primary: #224466;
  --lw-background: #fffaf0;
  --lw-text: #222222;
  --lw-accent: #aa3311;
  --lw-on-primary: #ffffff;
  --lw-on-accent: #ffffff;
}
`;
const pages = new Map([
  ["/default", renderRevision(base).html],
  ["/custom", renderRevision(base, { themeCss: custom }).html],
  // Stored themes (#68), one light and one dark V8 preset whose checks all pass.
  ...PALETTE_PRESETS.filter((p) => ["Minimal", "Midnight"].includes(p.name)).map((p) => [
    "/theme-" + p.name.toLowerCase(),
    renderRevision({ ...base, theme: p.palette }).html,
  ]),
]);
const profile = mkdtempSync(join(tmpdir(), "lw-sections-"));
let server, chrome, ws;
try {
  server = http.createServer((req, res) => {
    const html = pages.get(req.url);
    res.statusCode = html ? 200 : 404;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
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
  // Runs in the page: computed colours via canvas-free rgb() parsing.
  const audit = `(() => {
    const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number);
    const lum = ([r, g, b]) => {
      const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => { const x = [lum(a), lum(b)].sort((p, q) => q - p); return (x[0] + 0.05) / (x[1] + 0.05); };
    const bg = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const c = rgb(getComputedStyle(n).backgroundColor);
        if (c.length === 3 || (c.length === 4 && c[3] > 0)) return c.slice(0, 3);
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll("h1,h2,p,a")].map((el) => ({
      tag: el.tagName.toLowerCase(),
      section: el.closest("[data-section-id]")?.dataset.sectionId,
      ratio: Math.round(ratio(rgb(getComputedStyle(el).color).slice(0, 3), bg(el)) * 100) / 100,
    }));
  })()`;
  for (const path of pages.keys()) {
    await send("Page.navigate", { url: origin + path });
    for (let i = 0; i < 200 && (await evaluate("document.readyState")) !== "complete"; i++)
      await delay(25);
    const rows = await evaluate(audit);
    assert.ok(rows.length >= 14, path + ": expected text elements");
    const second = rows.find((r) => r.section === "hero-two" && r.tag === "h2");
    assert.ok(second && second.ratio >= 4.5, path + " second hero h2 " + JSON.stringify(second));
    const low = rows.filter((r) => r.ratio < 4.5);
    assert.deepEqual(low, [], path + ": text below 4.5:1");
    assert.equal(await evaluate("document.querySelectorAll('h1').length"), 1, path);
    // Keyboard focus ring on every CTA reaches 3:1 against the section
    // it sits on (LW110 Muse P1-4: the hero ring was 1:1).
    // Real keyboard Tab, so :focus-visible applies as it does for a visitor.
    const ringOf = `(() => {
      const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => {
        const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (a, b) => { const x = [lum(a), lum(b)].sort((p, q) => q - p); return (x[0] + 0.05) / (x[1] + 0.05); };
      const bg = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const c = rgb(getComputedStyle(n).backgroundColor);
          if (c.length === 3 || (c.length === 4 && c[3] > 0)) return c.slice(0, 3);
        }
        return [255, 255, 255];
      };
      const el = document.activeElement;
      const s = getComputedStyle(el);
      return {
          cta: el.classList.contains("lw-cta"),
          section: el.closest("[data-section-id]")?.dataset.sectionId,
          visible: el.matches(":focus-visible") && s.outlineStyle !== "none",
          ratio: Math.round(ratio(rgb(s.outlineColor).slice(0, 3), bg(el.parentElement)) * 100) / 100,
      };
    })()`;
    const tab = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 };
    const rings = [];
    const count = await evaluate('document.querySelectorAll(".lw-cta").length');
    for (let i = 0; i < count; i++) {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...tab });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...tab });
      rings.push(await evaluate(ringOf));
    }
    assert.ok(
      rings.every((r) => r.cta),
      path + ": Tab reaches each CTA " + JSON.stringify(rings),
    );
    assert.ok(
      rings.some((r) => r.section?.startsWith("hero")),
      path + ": a hero CTA is checked",
    );
    for (const ring of rings) {
      assert.ok(ring.visible, path + " focus ring shown " + JSON.stringify(ring));
      assert.ok(ring.ratio >= 3, path + " focus ring below 3:1 " + JSON.stringify(ring));
    }
  }
  console.log(
    "PASS: section renderer contrast in Chromium — every heading, paragraph and link at least 4.5:1 on its computed background (default, custom and stored themes, second hero, tinted sections); CTA focus rings at least 3:1; exactly one h1",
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
