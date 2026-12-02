import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(
  /^import[^\n]+\n/gm,
  "",
);
const markup = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

function studio() {
  const elements = new Map();
  function element() {
    return {
      value: "",
      checked: false,
      disabled: false,
      textContent: "",
      children: [],
      listeners: {},
      classList: { toggle() {} },
      setAttribute() {},
      focus() {
        this.focused = true;
      },
      addEventListener(name, handler) {
        this.listeners[name] = handler;
      },
      replaceChildren(...children) {
        this.children = children;
      },
      append(...children) {
        this.children.push(...children);
      },
      querySelectorAll() {
        return this.children.filter((e) => e.tagName === "button");
      },
    };
  }
  for (const match of markup.matchAll(/\bid="([^"]+)"/g)) elements.set(match[1], element());
  const get = (id) => {
    assert.ok(elements.has(id), "Missing Studio element: " + id);
    return elements.get(id);
  };
  const requests = [];
  const context = {
    crypto: { randomUUID: () => "12345678-1234-4123-8123-123456789abc" },
    document: { getElementById: get, createElement: (tagName) => ({ ...element(), tagName }) },
    previewDocument: (html) => html,
    embedArtwork: (html) => html,
    repairDocument: (html) => ({ html, report: { total: 0 } }),
    repairSummary: () => "Checked",
    analyzeProjection: async () => null,
    fetch: async (url, options) => {
      if (url === "/api/health") return Response.json({ configured: true });
      const body = JSON.parse(options.body);
      requests.push({ url, body });
      if (body.url?.includes("blocked"))
        return Response.json({ error: "Website unavailable" }, { status: 422 });
      if (url === "/api/references") {
        if (body.url?.includes("noprojection"))
          return Response.json({
            evidence: { kind: "website", source: body.url },
            projectionStatus: "unavailable",
          });
        return Response.json({ evidence: { kind: "website", source: body.url } });
      }
      return Response.json({ html: "<!doctype html><html><body>OK</body></html>", model: "mock" });
    },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  get("token").value = "test-token";
  get("prompt").value = "Build a shop";
  get("model").selectedOptions = [{ textContent: "Mock" }];
  vm.runInNewContext(source, context);
  return {
    get,
    requests,
    add: async (url) => {
      get("referenceUrl").value = url;
      await get("addReference").onclick();
    },
  };
}
test("Studio adds three inspirations with one permission confirmation", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://first.example.com");
  assert.equal(s.get("referenceConsent").checked, true);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
  assert.equal(s.get("addReference").disabled, false);
  await s.add("https://second.example.com");
  assert.equal(s.get("referenceCount").textContent, "2 of 3 websites added");
  await s.add("https://third.example.com");
  assert.equal(s.get("referenceCount").textContent, "3 of 3 websites added");
  assert.equal(s.get("addReference").disabled, true);
  assert.equal(s.get("referenceUrl").disabled, true);
  assert.equal(s.requests.length, 3);
  assert.ok(s.requests.every((r) => r.body.authorized === true));
  s.get("referenceList").children[1].onclick();
  assert.equal(s.get("addReference").disabled, false);
  await s.add("https://fourth.example.com");
  assert.equal(s.get("referenceCount").textContent, "3 of 3 websites added");
  await s.get("generate").onclick();
  assert.equal(s.requests.at(-1).body.references.length, 3);
  s.get("clearReferences").onclick();
  assert.equal(s.get("referenceCount").textContent, "0 of 3 websites added");
  assert.equal(s.get("referenceConsent").checked, false);
});
test("Studio keeps a failed inspiration visible and states the shortfall on generate", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://first.example.com");
  await s.add("https://blocked.example.com");
  const listed = () =>
    s
      .get("referenceList")
      .children.map((c) => c.textContent)
      .join(" ");
  assert.match(listed(), /Could not add https:\/\/blocked\.example\.com: Website unavailable/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
  await s.get("generate").onclick();
  assert.match(
    s.get("status").textContent,
    /Generated with 1 of 2 inspiration website\(s\) — https:\/\/blocked\.example\.com could not be analyzed: Website unavailable/,
  );
  const dismiss = s.get("referenceList").children.find((c) => c.textContent === "Dismiss");
  dismiss.onclick();
  assert.doesNotMatch(listed(), /Could not add/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
});
test("Studio marks a reference whose projection was unavailable as signals only", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://noprojection.example.com");
  const listed = s
    .get("referenceList")
    .children.map((c) => c.textContent)
    .join(" ");
  assert.match(listed, /Source signals only — browser layout not measured/);
  assert.doesNotMatch(listed, /Browser layout measured/);
});
test("Studio shows local feedback for consent, duplicate and failed second site", async () => {
  const s = studio();
  await s.add("https://first.example.com");
  assert.match(s.get("referenceStatus").textContent, /Confirm permission/);
  assert.equal(s.requests.length, 0);
  s.get("referenceConsent").checked = true;
  await s.add("https://first.example.com");
  await s.add("https://first.example.com");
  assert.match(s.get("referenceStatus").textContent, /already added/);
  await s.add("https://blocked.example.com");
  assert.match(s.get("referenceStatus").textContent, /Previously added websites are unchanged/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
  assert.equal(s.get("referenceConsent").checked, true);
  assert.equal(s.get("addReference").disabled, false);
  await s.add("https://second.example.com");
  assert.equal(s.get("referenceCount").textContent, "2 of 3 websites added");
});
