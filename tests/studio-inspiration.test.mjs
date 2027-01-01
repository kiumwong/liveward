import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { historicalStudioSource } from "./fixtures/historical-studio-source.mjs";
import { holdLocalImages, restoreLocalImages } from "../public/curated-photos.js";
import { STARTER_PREVIEWS } from "../public/starter-previews.js";
import {
  FEATURE_LABELS,
  LIBRARY_FEATURES,
  MAX_LIBRARY_FEATURES,
  tooClose,
} from "../public/feature-labels.js";
import {
  REFINE_HTML_MAX,
  isSectionBasedHtml,
  refineOutcomeCopy,
  refineReadiness,
} from "../public/refine-presentation.mjs";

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
  // What the stubbed client-side projection measurement returns; null by
  // default (measurement failed), set per test with setAnalyzeProjection.
  let projectionResult = null;
  const context = {
    crypto: { randomUUID: () => "12345678-1234-4123-8123-123456789abc" },
    // Browsers provide URL globally; the VM context does not, and app.js
    // canonicalizes reference URLs with it.
    URL,
    document: { getElementById: get, createElement: (tagName) => ({ ...element(), tagName }) },
    previewDocument: (html) => html,
    embedArtwork: (html) => html,
    repairDocument: (html) => ({ html, report: { total: 0 } }),
    repairSummary: () => "Checked",
    listCuratedPhotos: () => [],
    swapCuratedPhoto: () => ({ ok: false, reason: "no_photo" }),
    replaceWithUpload: () => ({ ok: false, reason: "no_photo" }),
    analyzeProjection: async () => projectionResult,
    STARTER_PREVIEWS,
    FEATURE_LABELS,
    LIBRARY_FEATURES,
    MAX_LIBRARY_FEATURES,
    tooClose,
    stripCuratedPhotos: (html) => ({ html, stripped: [] }),
    holdLocalImages,
    restoreLocalImages,
    REFINE_HTML_MAX,
    isSectionBasedHtml,
    refineOutcomeCopy,
    refineReadiness,
    createPublicAuthClient: () => ({}),
    mountPublicAccount: () => {},
    fetch: async (url, options) => {
      if (url === "/api/health") return Response.json({ configured: true });
      if (url === "/api/model-default") return Response.json({ label: "Gemma 4 26B" });
      const body = JSON.parse(options.body);
      requests.push({ url, body });
      if (url === "/api/references") {
        // ?fail=timeout reports a different reason than ?fail=unavailable so
        // a repeat failure for the same page can be told apart; "redirect"
        // simulates a redirect to a different final evidence source;
        // "longerror" returns an over-long reason for the shortfall cap.
        if (body.url?.includes("fail=timeout"))
          return Response.json({ error: "Website timed out" }, { status: 422 });
        if (body.url?.includes("blocked") || body.url?.includes("fail=unavailable"))
          return Response.json({ error: "Website unavailable" }, { status: 422 });
        if (body.url?.includes("longerror"))
          return Response.json({ error: "E".repeat(2000) }, { status: 422 });
        if (body.url?.includes("redirect"))
          return Response.json({
            evidence: { kind: "website", source: "https://example.com/final-page" },
          });
        if (body.url?.includes("stylesampled"))
          return Response.json({
            evidence: {
              kind: "website",
              source: body.url,
              sourceSampled: true,
              stylesSampled: true,
              ...(body.url.includes("layout") ? { layoutSampled: true } : {}),
            },
            projectionStatus: body.url.includes("layout") ? "available" : "unavailable",
            ...(body.url.includes("layout")
              ? { projection: "<!doctype html><html><body>Projection</body></html>" }
              : {}),
          });
        if (body.url?.includes("legacysampled"))
          return Response.json({
            // The shape #205 saved before top-and-bottom sampling.
            evidence: { kind: "website", source: body.url, sourceSampled: true, pageSampled: true },
            projectionStatus: "unavailable",
          });
        if (body.url?.includes("sampled"))
          return Response.json({
            evidence: {
              kind: "website",
              source: body.url,
              sourceSampled: true,
              pageSampled: true,
              pageWindow: "top-bottom",
            },
            projectionStatus: "unavailable",
          });
        if (body.url?.includes("partial"))
          return Response.json({
            evidence: { kind: "website", source: body.url, coverage: "partial" },
            projectionStatus: "unavailable",
          });
        if (body.url?.includes("noprojection"))
          return Response.json({
            evidence: { kind: "website", source: body.url },
            projectionStatus: "unavailable",
          });
        if (body.url?.includes("projection"))
          return Response.json({
            evidence: { kind: "website", source: body.url },
            projectionStatus: "available",
            projection: "<!doctype html><html><body>Projection</body></html>",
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
  get("model").options = [{ textContent: "Default" }];
  vm.runInNewContext(historicalStudioSource(source), context);
  return {
    get,
    requests,
    setAnalyzeProjection: (value) => {
      projectionResult = value;
    },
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
test("Studio clears a failed inspiration when a retry succeeds for the canonical URL", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  // Query, trailing-slash and fragment variants of the same page fail first.
  await s.add("https://example.com/page/?fail=unavailable&utm=x");
  await s.add("https://example.com/other/?fail=unavailable");
  await s.add("https://example.com/page#fail=unavailable");
  const listed = () =>
    s
      .get("referenceList")
      .children.map((c) => c.textContent)
      .join(" ");
  assert.match(
    listed(),
    /Could not add https:\/\/example\.com\/page\/\?fail=unavailable&utm=x: Website unavailable/,
  );
  assert.match(
    listed(),
    /Could not add https:\/\/example\.com\/other\/\?fail=unavailable: Website unavailable/,
  );
  assert.equal((listed().match(/Could not add/g) ?? []).length, 2);
  await s.add("https://example.com/page");
  assert.doesNotMatch(listed(), /Could not add https:\/\/example\.com\/page/);
  assert.match(listed(), /Could not add https:\/\/example\.com\/other/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
  await s.add("https://example.com/other/");
  assert.doesNotMatch(listed(), /Could not add/);
  assert.equal(s.get("referenceCount").textContent, "2 of 3 websites added");
});
test("Studio clears a failed inspiration when a retry redirects to a different final source", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://redirect.example.com/?fail=unavailable");
  const listed = () =>
    s
      .get("referenceList")
      .children.map((c) => c.textContent)
      .join(" ");
  assert.match(listed(), /Could not add https:\/\/redirect\.example\.com\/\?fail=unavailable/);
  await s.add("https://redirect.example.com");
  assert.doesNotMatch(listed(), /Could not add/);
  assert.match(listed(), /Primary: https:\/\/example\.com\/final-page/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
});
test("Studio clears a failure recorded under the final source after a redirecting retry", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://example.com/final-page?fail=unavailable");
  const listed = () =>
    s
      .get("referenceList")
      .children.map((c) => c.textContent)
      .join(" ");
  assert.match(listed(), /Could not add https:\/\/example\.com\/final-page\?fail=unavailable/);
  await s.add("https://redirect.example.com");
  assert.doesNotMatch(listed(), /Could not add/);
  assert.match(listed(), /Primary: https:\/\/example\.com\/final-page/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
});
test("Studio clears a stale failure when a duplicate add succeeds", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://dup.example.com");
  await s.add("https://dup.example.com/?fail=unavailable");
  const listed = () =>
    s
      .get("referenceList")
      .children.map((c) => c.textContent)
      .join(" ");
  assert.match(listed(), /Could not add https:\/\/dup\.example\.com\/\?fail=unavailable/);
  await s.add("https://dup.example.com");
  assert.match(s.get("referenceStatus").textContent, /already added/);
  assert.doesNotMatch(listed(), /Could not add/);
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
});
test("Studio updates a repeat failure with the latest reason instead of keeping the first", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://blocked.example.com");
  await s.add("https://blocked.example.com/?fail=timeout");
  const listed = s
    .get("referenceList")
    .children.map((c) => c.textContent)
    .join(" ");
  assert.equal((listed.match(/Could not add/g) ?? []).length, 1);
  assert.match(listed, /Could not add https:\/\/blocked\.example\.com: Website timed out/);
  assert.doesNotMatch(listed, /Website unavailable/);
  assert.equal(s.get("referenceCount").textContent, "0 of 3 websites added");
});
test("Studio keeps at most three failed inspirations, dropping the oldest", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://blocked1.example.com");
  await s.add("https://blocked2.example.com");
  await s.add("https://blocked3.example.com");
  await s.add("https://blocked4.example.com");
  const listed = s
    .get("referenceList")
    .children.map((c) => c.textContent)
    .join(" ");
  assert.equal((listed.match(/Could not add/g) ?? []).length, 3);
  assert.doesNotMatch(listed, /blocked1/);
  assert.match(listed, /blocked2/);
  assert.match(listed, /blocked3/);
  assert.match(listed, /blocked4/);
});
test("Studio caps the generation shortfall when a failure reason is very long", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://longerror.example.com");
  await s.get("generate").onclick();
  const text = s.get("status").textContent;
  assert.match(text, /Generated with 0 of 1 inspiration website\(s\)/);
  assert.doesNotMatch(text, /E{2000}/);
  assert.doesNotMatch(text, /E{121}/);
  assert.ok(text.length <= 600, "shortfall stays capped: " + text.length);
});
test("Studio labels an available projection as measured only when client measurement returns visuals", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  s.setAnalyzeProjection({ method: "static-browser-projection", desktop: {}, mobile: {} });
  await s.add("https://projection.example.com");
  const listed = s
    .get("referenceList")
    .children.map((c) => c.textContent)
    .join(" ");
  assert.match(listed, /Browser layout measured/);
  assert.doesNotMatch(listed, /Source signals only/);
});
test("Studio labels an available projection as signals-only when client measurement fails", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://projection.example.com");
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

test("Studio leaves artwork unchosen by default and disables Insert illustration", () => {
  assert.match(
    markup,
    /<select id="artwork">\s*<option value="" selected>Match my brief<\/option>\s*<option>botanical<\/option>/,
  );
  const s = studio();
  assert.equal(s.get("insertArtwork").disabled, true);
  s.get("artwork").value = "culinary";
  s.get("artwork").listeners.change();
  assert.equal(s.get("insertArtwork").disabled, false);
  s.get("artwork").value = "";
  s.get("artwork").listeners.change();
  assert.equal(s.get("insertArtwork").disabled, true);
});
test("Studio asks to choose an artwork instead of inserting nothing", () => {
  const s = studio();
  const before = s.get("code").value;
  s.get("insertArtwork").onclick();
  assert.equal(s.get("status").textContent, "Choose an artwork first.");
  assert.equal(s.get("code").value, before);
  s.get("artwork").value = "culinary";
  s.get("artwork").listeners.change();
  s.get("insertArtwork").onclick();
  assert.equal(
    s.get("status").textContent,
    "Original artwork inserted near the end of the page. Edit HTML to reposition.",
  );
  assert.match(s.get("code").value, /culinary illustration/);
});
test("Studio keeps Insert illustration disabled while busy", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  s.get("referenceUrl").value = "https://example.com";
  s.get("artwork").value = "architecture";
  s.get("artwork").listeners.change();
  assert.equal(s.get("insertArtwork").disabled, false);
  const pending = s.get("addReference").onclick();
  assert.equal(s.get("insertArtwork").disabled, true);
  await pending;
  assert.equal(s.get("insertArtwork").disabled, false);
});

test("oversized partial reference is visibly distinct from measured and failed references", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://example.com/partial");
  const entries = s
    .get("referenceList")
    .children.map((entry) => entry.textContent)
    .join(" ");
  assert.match(entries, /Partial source evidence/);
  assert.doesNotMatch(entries, /Browser layout measured|Could not add/);
  assert.match(s.get("referenceStatus").textContent, /Browser layout was not measured/);
});

test("sampled source is visible without claiming partial fetch or measured layout", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://example.com/sampled");
  assert.match(
    s.get("referenceList").children[0].textContent,
    /Some source details were sampled — long page, part of the middle was skipped/,
  );
  assert.doesNotMatch(
    s.get("referenceList").children[0].textContent,
    /Partial source|Browser layout measured/,
  );
  assert.match(
    s.get("referenceStatus").textContent,
    /top and bottom were analyzed and part of the middle was skipped/,
  );
  await s.get("generate").onclick();
  assert.equal(s.requests.at(-1).body.references[0].sourceSampled, true);
});

test("a styles-only sample never claims the page was cut", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://example.com/stylesampled");
  const text = s.get("referenceList").children[0].textContent;
  assert.match(text, /Some source details were sampled — styles only/);
  assert.doesNotMatch(text, /long page|middle|Partial source|Browser layout measured/);
  assert.match(s.get("referenceStatus").textContent, /Some of its styles were sampled/);
  await s.get("generate").onclick();
  assert.equal(s.requests.at(-1).body.references[0].stylesSampled, true);
});

test("layout measured on sampled styles says so", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  s.setAnalyzeProjection({ method: "static-browser-projection", desktop: {}, mobile: {} });
  await s.add("https://example.com/stylesampled-layout");
  const text = s.get("referenceList").children[0].textContent;
  assert.match(text, /Browser layout measured on sampled styles/);
});

test("older prefix-only sampled evidence keeps its original wording", async () => {
  // Same render path as a reopened project's saved references.
  const s = studio();
  s.get("referenceConsent").checked = true;
  await s.add("https://example.com/legacysampled");
  const text = s.get("referenceList").children[0].textContent;
  assert.match(text, /only the first part of the page was analyzed/);
  assert.doesNotMatch(text, /middle/);
  await s.get("generate").onclick();
  assert.equal(s.requests.at(-1).body.references[0].pageWindow, undefined);
});
