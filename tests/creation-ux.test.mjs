import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  historicalStudioSource,
  historicalStudioMarkup,
} from "./fixtures/historical-studio-source.mjs";
import { holdLocalImages, restoreLocalImages } from "../public/curated-photos.js";
import { STARTER_PREVIEWS } from "../public/starter-previews.js";
import {
  FEATURE_LABELS,
  LIBRARY_FEATURES,
  MAX_LIBRARY_FEATURES,
  tooClose,
} from "../public/feature-labels.js";
import { listCuratedPhotos, replaceWithUpload, swapCuratedPhoto } from "../public/photo-swap.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(
  /^import[^\n]+\n/gm,
  "",
);
const markup = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

function studio(
  origin = "https://example.liveward.test",
  publicBuild = false,
  healthConfigured = true,
) {
  const elements = new Map();
  function element() {
    return {
      value: "",
      checked: false,
      disabled: false,
      textContent: "",
      hidden: false,
      children: [],
      listeners: {},
      attributes: {},
      classList: { toggle() {} },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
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
  // The sandboxed preview frame: like a browser, a frame that already loaded a
  // srcdoc must be replaced rather than navigated again (a second srcdoc
  // navigation adds a session-history entry and drops the Forward entries).
  function previewFrame() {
    const frame = element();
    frame.srcdoc = "";
    frame.navigations = 0;
    frame.hasAttribute = (name) => name === "srcdoc" && frame.srcdoc !== "";
    frame.removeAttribute = (name) => {
      if (name === "srcdoc") frame.srcdoc = "";
    };
    frame.cloneNode = () => {
      const copy = previewFrame();
      copy.srcdoc = frame.srcdoc;
      return copy;
    };
    frame.replaceWith = (next) => {
      elements.set("preview", next);
    };
    return frame;
  }
  elements.set("preview", previewFrame());
  const get = (id) => {
    assert.ok(elements.has(id), "Missing Studio element: " + id);
    return elements.get(id);
  };
  const requests = [];
  // Publish mock: each publish mints a NEW public URL (like the real worker).
  // publishFail injects a failure mode:
  // - "network": no server answer, outcome unknown.
  // - "quality-gate": 422 quality_gate, a pre-write rejection — the publish
  //   definitely did not happen.
  // - "server500": 500 with an error body AFTER the write may have run —
  //   outcome unknown. A generic failure after a write is not proof the
  //   write did not happen.
  // - "ack-200" / "ack-202": a canonical {id, url} body on an undocumented
  //   successful status. Only 201 confirms a publish; any other successful
  //   code is an unknown outcome, however valid the body looks.
  // - "stream-201" / "stream-200": the same acknowledgment delivered as an
  //   NDJSON activity stream whose terminal result carries that status.
  //   The stream must preserve the terminal status exactly like the normal
  //   JSON path: 201 confirms, 200 is unknown.
  // - "sites-worker-ack": a #62-shaped acknowledgment (24-character
  //   base64url site ID at /<id> on the expected origin) under today's
  //   configuration — rejected as unknown until origin, path shape and ID
  //   pattern are swapped together.
  // - "empty-ack": 201 with an empty acknowledgment — a malformed success.
  //   The worker always returns {id, url} on 201, so a response without
  //   them is an unknown outcome, not a confirmed release.
  // - "wrong-link" / "http-link" / "bad-id" / "uppercase-id" /
  //   "foreign-origin" / "alternate-port": success-shaped acknowledgments
  //   whose identity or link is not the canonical release ID at /s/<id> on
  //   the exact expected origin (the Studio origin below) — unknown, not
  //   confirmed. A valid ID on any other host or port proves nothing.
  // - "validation" / "auth": exact pre-write rejection envelopes the worker
  //   publish handler emits (400, 401) — known failures.
  // - "unexpected-404" / "quality-gate-wrong-status" /
  //   "quality-gate-no-code" / "quality-gate-no-quality" /
  //   "quality-gate-bad-report" / "missing-error" / "quota" /
  //   "quota-wrong-code" / "auth403" / "arbitrary-400" /
  //   "validation-with-extra": envelopes the publish handler does not emit
  //   pre-write (publish has no 403 or 429 quota path) — unknown, never
  //   proof nothing was written.
  // unpublishFail injects an unpublish failure mode ("network" / "server500"
  // ambiguous; "invalid" is a 400 pre-write rejection; "unexpected-404",
  // "invalid-with-code" and "quality-gate" are unmatched envelopes, so the
  // removal outcome is unknown; "removed-201" / "removed-204" are
  // success-shaped removals on undocumented statuses — only 200 with
  // {removed: true} confirms). unpublishDelay holds the response so the
  // busy guard and fencing can be exercised.
  let publishCount = 0;
  const behavior = { publishFail: null, unpublishFail: null, unpublishDelay: 0 };
  // randomUUID must be unique per call, like the real one: project snapshots
  // are keyed by it, so a constant value would make two saved projects
  // collide on the same id and overwrite each other.
  let uuidCounter = 0;
  const context = {
    crypto: {
      randomUUID: () => "12345678-1234-4123-8123-" + String(++uuidCounter).padStart(12, "0"),
    },
    URL,
    TextDecoder,
    document: {
      getElementById: get,
      createElement: (tagName) => ({
        ...element(),
        tagName,
        ...(tagName === "canvas"
          ? {
              getContext: () => ({ drawImage() {} }),
              toDataURL: () => "data:image/webp;base64,AAAA",
            }
          : {}),
      }),
    },
    createImageBitmap: (...args) => behavior.prepareImage(...args),
    previewDocument: (html) => html,
    embedArtwork: (html) => html,
    repairDocument: (html) => ({ html, report: { total: 0 } }),
    repairSummary: () => "Checked",
    analyzeProjection: async () => null,
    stripCuratedPhotos: (html) => ({ html, stripped: [] }),
    holdLocalImages,
    restoreLocalImages,
    listCuratedPhotos,
    swapCuratedPhoto,
    replaceWithUpload,
    createPublicAuthClient: () => ({}),
    mountPublicAccount: () => {},
    STARTER_PREVIEWS,
    FEATURE_LABELS,
    LIBRARY_FEATURES,
    MAX_LIBRARY_FEATURES,
    tooClose,
    fetch: async (url, options) => {
      if (url === "/api/health") return Response.json({ configured: healthConfigured });
      if (url === "/api/model-default") return Response.json({ label: "Gemma 4 26B" });
      const body = JSON.parse(options.body);
      requests.push({ url, body });
      if (url === "/api/references") {
        if (body.url?.includes("blocked"))
          return Response.json({ error: "Website unavailable" }, { status: 422 });
        return Response.json({ evidence: { kind: "website", source: body.url } });
      }
      if (url === "/api/publish") {
        if (behavior.publishFail === "network") throw new Error("Network error");
        if (behavior.publishFail === "quality-gate")
          return Response.json(
            {
              error: "Review unsupported content and document size before publishing.",
              code: "quality_gate",
              quality: { images: 0, navigation: 0, embeds: 0, styles: 0, unsupported: 1, total: 1 },
            },
            { status: 422 },
          );
        if (behavior.publishFail === "validation")
          return Response.json(
            { error: "Supply a complete HTML document under 160000 characters" },
            { status: 400 },
          );
        if (behavior.publishFail === "auth")
          return Response.json({ error: "Pilot authorization required" }, { status: 401 });
        if (behavior.publishFail === "auth403")
          return Response.json({ error: "Pilot authorization required" }, { status: 403 });
        if (behavior.publishFail === "quota")
          return Response.json(
            {
              error: "Daily pilot attempt or neuron allowance reached. Resets at midnight UTC.",
              code: "pilot_limit",
              attemptsRemaining: 0,
            },
            { status: 429 },
          );
        if (behavior.publishFail === "unexpected-404")
          return Response.json({ error: "Not found" }, { status: 404 });
        if (behavior.publishFail === "quality-gate-wrong-status")
          return Response.json(
            {
              error: "Review unsupported content and document size before publishing.",
              code: "quality_gate",
              quality: { images: 0, navigation: 0, embeds: 0, styles: 0, unsupported: 1, total: 1 },
            },
            { status: 400 },
          );
        if (behavior.publishFail === "quality-gate-no-code")
          return Response.json(
            { error: "Review unsupported content and document size before publishing." },
            { status: 422 },
          );
        if (behavior.publishFail === "quality-gate-no-quality")
          return Response.json(
            {
              error: "Review unsupported content and document size before publishing.",
              code: "quality_gate",
            },
            { status: 422 },
          );
        if (behavior.publishFail === "quality-gate-bad-report")
          return Response.json(
            {
              error: "Review unsupported content and document size before publishing.",
              code: "quality_gate",
              quality: { total: 1 },
            },
            { status: 422 },
          );
        if (behavior.publishFail === "arbitrary-400")
          return Response.json({ error: "Something else went wrong" }, { status: 400 });
        if (behavior.publishFail === "validation-with-extra")
          return Response.json(
            {
              error: "Supply a complete HTML document under 160000 characters",
              code: "validation",
            },
            { status: 400 },
          );
        if (behavior.publishFail === "missing-error") return Response.json({}, { status: 400 });
        if (behavior.publishFail === "quota-wrong-code")
          return Response.json(
            { error: "Too many requests.", code: "rate_limited", attemptsRemaining: 0 },
            { status: 429 },
          );
        if (behavior.publishFail === "server500")
          return Response.json(
            { error: "Website storage did not confirm the release." },
            { status: 500 },
          );
        if (behavior.publishFail === "empty-ack") return Response.json({}, { status: 201 });
        if (behavior.publishFail === "wrong-link")
          return Response.json(
            {
              id: "00000000-0000-4000-8000-000000000001",
              url: "https://example.liveward.test/s/00000000-0000-4000-8000-000000000099",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "http-link")
          return Response.json(
            {
              id: "00000000-0000-4000-8000-000000000001",
              url: "http://example.liveward.test/s/00000000-0000-4000-8000-000000000001",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "bad-id")
          return Response.json(
            {
              id: "pub-1",
              url: "https://example.liveward.test/s/pub-1",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "foreign-origin")
          return Response.json(
            {
              id: "00000000-0000-4000-8000-000000000001",
              url: "https://unrelated.example/s/00000000-0000-4000-8000-000000000001",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "alternate-port")
          return Response.json(
            {
              id: "00000000-0000-4000-8000-000000000001",
              url: "https://example.liveward.test:8443/s/00000000-0000-4000-8000-000000000001",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "uppercase-id")
          return Response.json(
            {
              id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
              url: "https://example.liveward.test/s/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "ack-200" || behavior.publishFail === "ack-202")
          return Response.json(
            {
              id: "00000000-0000-4000-8000-000000000001",
              url: origin + "/s/00000000-0000-4000-8000-000000000001",
            },
            { status: behavior.publishFail === "ack-200" ? 200 : 202 },
          );
        if (behavior.publishFail === "sites-worker-ack")
          return Response.json(
            {
              id: "Ab3dEf6hIjKlMnOpQrStUvWx",
              url: origin + "/Ab3dEf6hIjKlMnOpQrStUvWx",
            },
            { status: 201 },
          );
        if (behavior.publishFail === "stream-201" || behavior.publishFail === "stream-200") {
          const terminal = behavior.publishFail === "stream-201" ? 201 : 200;
          const ndjson =
            JSON.stringify({ type: "progress", message: "Saving the website release." }) +
            "\n" +
            JSON.stringify({
              type: "result",
              status: terminal,
              data: {
                id: "00000000-0000-4000-8000-000000000001",
                url: origin + "/s/00000000-0000-4000-8000-000000000001",
              },
            }) +
            "\n";
          return new Response(ndjson, {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          });
        }
        publishCount += 1;
        const releaseId =
          "00000000-0000-4000-8000-0000000000" + String(publishCount).padStart(2, "0");
        return Response.json({ id: releaseId, url: origin + "/s/" + releaseId }, { status: 201 });
      }
      if (url === "/api/unpublish") {
        if (behavior.unpublishFail === "network") throw new Error("Network error");
        if (behavior.unpublishFail === "server500")
          return Response.json(
            { error: "Website storage did not confirm the release." },
            { status: 500 },
          );
        if (behavior.unpublishFail === "invalid")
          return Response.json({ error: "Invalid site ID" }, { status: 400 });
        if (behavior.unpublishFail === "auth")
          return Response.json({ error: "Pilot authorization required" }, { status: 401 });
        if (behavior.unpublishFail === "auth403")
          return Response.json({ error: "Pilot authorization required" }, { status: 403 });
        if (behavior.unpublishFail === "arbitrary-400")
          return Response.json({ error: "Something else went wrong" }, { status: 400 });
        if (behavior.unpublishFail === "unexpected-404")
          return Response.json({ error: "Not found" }, { status: 404 });
        if (behavior.unpublishFail === "invalid-with-code")
          return Response.json({ error: "Invalid site ID", code: "quality_gate" }, { status: 400 });
        if (behavior.unpublishFail === "quality-gate")
          return Response.json(
            {
              error: "Review unsupported content and document size before publishing.",
              code: "quality_gate",
              quality: { images: 0, navigation: 0, embeds: 0, styles: 0, unsupported: 1, total: 1 },
            },
            { status: 422 },
          );
        if (behavior.unpublishFail === "removed-201")
          return Response.json({ removed: true }, { status: 201 });
        if (behavior.unpublishFail === "removed-204") return new Response(null, { status: 204 });
        if (behavior.unpublishDelay)
          await new Promise((resolve) => setTimeout(resolve, behavior.unpublishDelay));
        // The real worker confirms removal explicitly ({removed: true}).
        return Response.json({ removed: true });
      }
      if (body.prompt?.includes("corrupt")) return Response.json({ html: "broken", model: "mock" });
      if (body.html)
        return Response.json({
          html: "<!doctype html><html><head><title>Refined</title></head><body>Refined site</body></html>",
          model: "mock",
        });
      return Response.json({
        html: "<!doctype html><html><head><title>Generated</title></head><body>Generated site</body></html>",
        model: "mock",
      });
    },
    // Trusted current API configuration: the Studio page origin. Publish
    // acknowledgments must name this exact origin; the mock worker above
    // returns release URLs on it, like the real worker (url.origin).
    location: { origin },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  get("token").value = "test-token";
  get("model").selectedOptions = [{ textContent: "Mock" }];
  get("model").options = [{ textContent: "Default" }];
  vm.runInNewContext(publicBuild ? source : historicalStudioSource(source), context);
  return {
    seam: context.__LW_JOIN_SEAM__,
    prepareImage: (fn) => {
      behavior.prepareImage = fn;
    },
    get,
    requests,
    setPublishFail: (mode) => {
      behavior.publishFail = mode;
    },
    setUnpublishFail: (mode) => {
      behavior.unpublishFail = mode;
    },
    setUnpublishDelay: (ms) => {
      behavior.unpublishDelay = ms;
    },
    typeBrief: (value) => {
      get("prompt").value = value;
      get("prompt").listeners.input();
    },
    generate: async () => {
      await get("generate").onclick();
    },
    refine: async () => {
      await get("refine").onclick();
    },
  };
}

test("landing shows all 12 starter cards by default and search filters them", () => {
  const s = studio();
  assert.equal(s.get("gallery").children.length, 12);
  assert.equal(s.get("galleryCount").textContent, "12 templates");
  assert.equal(s.get("flow").hidden, true);
  s.get("search").value = "flor";
  s.get("search").listeners.input();
  assert.equal(s.get("gallery").children.length, 1);
  assert.equal(s.get("galleryCount").textContent, "1 template");
  assert.match(s.get("gallery").children[0].innerHTML, /Florists/);
  s.get("search").value = "FLORIST";
  s.get("search").listeners.input();
  assert.equal(s.get("gallery").children.length, 1);
  s.get("search").value = "menu";
  s.get("search").listeners.input();
  assert.equal(s.get("gallery").children.length, 1);
  assert.match(s.get("gallery").children[0].innerHTML, /Restaurants/);
  s.get("search").value = "zzz-no-match";
  s.get("search").listeners.input();
  assert.equal(s.get("galleryCount").textContent, "0 templates");
  assert.equal(s.get("gallery").children[0].textContent, "No matching templates.");
  s.get("search").value = "";
  s.get("search").listeners.input();
  assert.equal(s.get("gallery").children.length, 12);
});

test("short brief shows one clarifying question; business type applies only on Add to brief", () => {
  const s = studio();
  s.typeBrief("cafe");
  assert.equal(s.get("clarification").hidden, false);
  assert.match(s.get("clarificationQuestion").textContent, /What kind of business is this/);
  assert.equal(s.get("clarificationChips").children.length, 12);
  // Selecting a chip only stages/highlights it: brief unchanged, panel open.
  s.get("clarificationChips").children[0].onclick();
  assert.equal(s.get("prompt").value, "cafe");
  assert.equal(s.get("clarification").hidden, false);
  assert.equal(s.get("clarificationChips").children[0].getAttribute("aria-pressed"), "true");
  assert.equal(s.get("clarificationChips").children[1].getAttribute("aria-pressed"), "false");
  // Switching selection moves the highlight, still without applying.
  s.get("clarificationChips").children[1].onclick();
  assert.equal(s.get("prompt").value, "cafe");
  assert.equal(s.get("clarification").hidden, false);
  assert.equal(s.get("clarificationChips").children[0].getAttribute("aria-pressed"), "false");
  assert.equal(s.get("clarificationChips").children[1].getAttribute("aria-pressed"), "true");
  s.get("clarificationChips").children[0].onclick();
  // Add to brief applies the staged type (and goal) and closes the panel.
  s.get("clarificationGoal").value = "book a table";
  s.get("clarificationAdd").onclick();
  assert.match(s.get("prompt").value, /Business type: Restaurants & cafés\./);
  assert.match(s.get("prompt").value, /The site should help visitors book a table\./);
  assert.equal(s.get("clarification").hidden, true);
});

test("dismissing clarification discards the staged business type and goal", () => {
  const s = studio();
  s.typeBrief("cafe");
  s.get("clarificationChips").children[0].onclick();
  s.get("clarificationGoal").value = "book a table";
  s.get("clarificationDismiss").onclick();
  assert.equal(s.get("prompt").value, "cafe");
  assert.equal(s.get("clarification").hidden, true);
  assert.equal(s.get("clarificationGoal").value, "");
});

test("clicking the selected chip again deselects it before Add to brief", () => {
  const s = studio();
  s.typeBrief("cafe");
  s.get("clarificationChips").children[0].onclick();
  s.get("clarificationChips").children[0].onclick();
  assert.equal(s.get("clarificationChips").children[0].getAttribute("aria-pressed"), "false");
  s.get("clarificationAdd").onclick();
  assert.equal(s.get("prompt").value, "cafe");
  assert.equal(s.get("clarification").hidden, true);
});

test("dismissed clarification is not shown again for the same brief", () => {
  const s = studio();
  s.typeBrief("hi");
  assert.equal(s.get("clarification").hidden, false);
  s.get("clarificationDismiss").onclick();
  assert.equal(s.get("clarification").hidden, true);
  s.get("prompt").listeners.input();
  assert.equal(s.get("clarification").hidden, true);
});

test("long brief with no detectable business type still asks one question", () => {
  const s = studio();
  s.typeBrief("Make me a site about my hobby collection with photos and stories from weekends");
  assert.equal(s.get("clarification").hidden, false);
  assert.match(s.get("clarificationQuestion").textContent, /What kind of business is this/);
});

test("adequate brief with a detectable business type asks nothing", () => {
  const s = studio();
  s.typeBrief(
    "Create a premium website for Crumb & Craft, an independent café and bakery in Queens with a menu, hours and location.",
  );
  assert.equal(s.get("clarification").hidden, true);
});

test("clarification goal is appended to the brief", () => {
  const s = studio();
  s.typeBrief("cafe");
  s.get("clarificationGoal").value = "book a table";
  s.get("clarificationAdd").onclick();
  assert.match(s.get("prompt").value, /The site should help visitors book a table\./);
  assert.equal(s.get("clarification").hidden, true);
});

test("starter fills an editable brief; replacing a non-empty brief asks first", () => {
  const s = studio();
  s.get("title").value = "";
  s.get("gallery").children[0].onclick();
  assert.match(s.get("prompt").value, /Crumb & Craft, an independent café and bakery/);
  assert.equal(s.get("title").value, "Crumb & Craft");
  s.get("prompt").value = "My own brief about a bakery.";
  s.get("gallery").children[6].onclick();
  assert.equal(s.get("galleryReplace").hidden, false);
  assert.match(
    s.get("galleryReplaceText").textContent,
    /Replace your current brief with the “Flowers for every occasion” starter/,
  );
  assert.equal(s.get("prompt").value, "My own brief about a bakery.");
  s.get("galleryReplaceCancel").onclick();
  assert.equal(s.get("galleryReplace").hidden, true);
  assert.equal(s.get("prompt").value, "My own brief about a bakery.");
  s.get("gallery").children[6].onclick();
  s.get("galleryReplaceConfirm").onclick();
  assert.match(s.get("prompt").value, /floral studio website for Crumb & Craft/);
  assert.equal(s.get("title").value, "Crumb & Craft");
  assert.equal(s.get("galleryReplace").hidden, true);
});

test("starter replacement preserves the business name and inspiration", async () => {
  const s = studio();
  s.get("title").value = "My Bakery";
  s.get("referenceConsent").checked = true;
  s.get("referenceUrl").value = "https://first.example.com";
  await s.get("addReference").onclick();
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
  s.get("prompt").value = "Something I already wrote.";
  s.get("gallery").children[0].onclick();
  s.get("galleryReplaceConfirm").onclick();
  assert.match(s.get("prompt").value, /My Bakery, an independent café and bakery/);
  assert.equal(s.get("title").value, "My Bakery");
  assert.equal(s.get("referenceCount").textContent, "1 of 3 websites added");
});

test("creation saves the brief and labels the four states", async () => {
  const s = studio();
  s.typeBrief(
    "Create a premium website for Crumb & Craft, an independent café and bakery in Queens.",
  );
  assert.equal(s.get("flow").hidden, false);
  await s.generate();
  assert.match(s.get("status").textContent, /Website generated with mock\./);
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.equal(s.get("editor").hidden, false);
  assert.equal(s.get("savedBriefBox").hidden, false);
  assert.match(
    s.get("savedBriefText").textContent,
    /Brief used for this draft \(this session\): Create a premium website/,
  );
  assert.equal(s.get("unsavedBrief").hidden, true);
  assert.equal(s.get("liveState").textContent, "Not live");
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  assert.equal(s.get("unsavedBrief").hidden, false);
});

test("without the token, Create opens Pilot access and generates nothing", async () => {
  const s = studio();
  s.get("token").value = "";
  s.get("token").listeners.input();
  s.get("profilePanel").hidden = true;
  s.typeBrief("A café website for Crumb & Craft with a menu and hours.");
  assert.equal(s.get("generate").disabled, false, "clickable so the gate is discoverable");
  assert.match(s.get("creationHint").textContent, /Enter the founder pilot token \(person icon/);
  await s.get("generate").onclick();
  assert.match(s.get("status").textContent, /Enter the founder pilot token to generate/);
  assert.equal(s.get("profilePanel").hidden, false, "Pilot access panel opened");
  assert.equal(s.get("token").focused, true);
  assert.deepEqual(s.requests, [], "no POST was sent without a token");
  assert.equal(s.get("draftState").textContent, "Sample preview — no draft yet");
});

test("refinement produces a candidate that leaves the draft untouched until applied", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  assert.equal(s.get("candidatePanel").hidden, false);
  assert.match(s.get("candidateDetail").textContent, /Based on draft revision 1/);
  assert.match(s.get("preview").srcdoc, /Refined site/);
  assert.match(s.get("code").value, /Generated site/);
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.equal(s.get("candidateApply").focused, true);
  s.get("reviewButton").onclick();
  assert.match(s.get("status").textContent, /Publishing isn't available yet/);
  assert.equal(s.get("reviewStage").hidden, true);
  s.get("candidateDiscard").onclick();
  assert.equal(s.get("candidatePanel").hidden, true);
  assert.match(s.get("code").value, /Generated site/);
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.equal(s.get("refine").focused, true);
  assert.equal(s.get("refineInput").value, "Make the hero warmer.");
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  s.get("candidateApply").onclick();
  assert.equal(s.get("candidatePanel").hidden, true);
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
  assert.match(s.get("code").value, /Refined site/);
  assert.equal(s.get("refine").focused, true);
});

test("applying a stale candidate is rejected and the draft is unchanged", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  s.get("code").value =
    "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
  s.get("code").oninput();
  s.get("code").listeners.change();
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
  s.get("candidateApply").onclick();
  assert.match(s.get("candidateError").textContent, /draft changed since this candidate/);
  assert.equal(s.get("candidatePanel").hidden, false);
  assert.match(s.get("code").value, /Edited site/);
});

test("undo and redo traverse draft history without toggling", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  s.get("candidateApply").onclick();
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
  s.get("undoButton").onclick();
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.match(s.get("code").value, /Generated site/);
  s.get("redoButton").onclick();
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
  assert.match(s.get("code").value, /Refined site/);
  s.get("undoButton").onclick();
  s.get("undoButton").onclick();
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
});

test.skip(
  "publish confirmation names the exact revision and binds to it",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    assert.equal(s.get("reviewStage").hidden, false);
    assert.match(s.get("reviewDraftLabel").textContent, /Publishing draft revision 1/);
    assert.match(s.get("reviewCandidateNote").textContent, /names draft revision 1 only/);
    s.get("publish").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishDialogText").textContent, /Publish draft revision 1/);
    assert.match(s.get("publishDialogText").textContent, /new public release/);
    assert.match(s.get("publishDialogMeta").textContent, /new public URL/);
    assert.match(s.get("publishDialogMeta").textContent, /no live release/);
    assert.equal(s.get("publishConfirm").textContent, "Publish revision 1 as a new release");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, true);
    assert.match(
      s.get("published").children[0].children[1].textContent,
      /https:\/\/example\.liveward\.test\/s\/00000000-0000-4000-8000-000000000001/,
    );
    assert.match(s.get("published").children[0].children[0].textContent, /revision 1/);
    assert.match(s.get("liveState").textContent, /Live: revision 1, published/);
    assert.match(s.get("reviewLiveLabel").textContent, /Live: revision 1, published/);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
  },
);

test.skip(
  "publish confirmation is voided when the draft changes afterwards",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    s.get("code").value =
      "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
    s.get("code").oninput();
    s.get("code").listeners.change();
    assert.equal(s.get("publishDialog").hidden, true);
    assert.match(s.get("reviewError").textContent, /draft changed.*confirm again/);
    const publishes = s.requests.filter((r) => r.url === "/api/publish").length;
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, publishes);
  },
);

test("corrupt draft shows an explicit error with recovery actions", async () => {
  const s = studio();
  s.get("import").files = [{ size: 10, text: async () => "broken" }];
  await s.get("import").onchange();
  assert.equal(s.get("corruptPanel").hidden, false);
  assert.match(s.get("corruptMessage").textContent, /not a complete HTML document/);
  s.get("corruptRestore").onclick();
  assert.equal(s.get("corruptPanel").hidden, true);
  assert.match(s.get("status").textContent, /Restored the last good draft/);
  s.get("import").files = [{ size: 10, text: async () => "broken" }];
  await s.get("import").onchange();
  s.get("corruptSample").onclick();
  assert.equal(s.get("corruptPanel").hidden, true);
  assert.match(s.get("status").textContent, /Sample loaded/);
});

test("invalid generated HTML keeps the previous draft and reports next to Generate", async () => {
  const s = studio();
  s.typeBrief("corrupt this please, a café website for testing");
  await s.generate();
  assert.match(s.get("status").textContent, /generated website was invalid/);
  assert.match(s.get("status").textContent, /previous draft is unchanged/);
  assert.equal(s.get("draftState").textContent, "Sample preview — no draft yet");
});

test("reference trait is editable per entry and manual trait entry exists for failures", async () => {
  const s = studio();
  s.get("referenceConsent").checked = true;
  s.get("referenceUrl").value = "https://first.example.com";
  s.get("referenceTrait").value = "warm colors";
  await s.get("addReference").onclick();
  const firstEntry = s.get("referenceList").children[0];
  const traitInput = firstEntry.children[0];
  assert.equal(traitInput.value, "warm colors");
  traitInput.value = "warm colors and big type";
  traitInput.listeners.input();
  s.get("referenceUrl").value = "https://second.example.com";
  await s.get("addReference").onclick();
  assert.equal(s.get("referenceCount").textContent, "2 of 3 websites added");
  const entryAfterRerender = s.get("referenceList").children[0];
  assert.equal(entryAfterRerender.children[0].value, "warm colors and big type");
  s.get("referenceUrl").value = "https://blocked.example.com";
  await s.get("addReference").onclick();
  const failedEntry = s
    .get("referenceList")
    .children.find((c) => c.textContent.startsWith("Could not add"));
  assert.ok(failedEntry, "failed entry stays visible");
  assert.equal(failedEntry.children[0].placeholder, "What to borrow instead (optional)");
});

test("preview toggle carries aria-pressed and a visible viewport label", () => {
  const s = studio();
  assert.equal(s.get("viewportLabel").textContent, "Viewing desktop preview");
  s.get("mobile").onclick();
  assert.equal(s.get("viewportLabel").textContent, "Viewing mobile preview");
  s.get("desktop").onclick();
  assert.equal(s.get("viewportLabel").textContent, "Viewing desktop preview");
});

test.skip(
  "second publish creates a new release URL and the first stays visible",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    assert.match(
      s.get("published").children[0].children[1].textContent,
      /\/s\/00000000-0000-4000-8000-000000000001/,
    );
    s.get("refineInput").value = "Make the hero warmer.";
    await s.refine();
    s.get("candidateApply").onclick();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.match(s.get("publishDialogText").textContent, /new public release/);
    assert.match(
      s.get("publishDialogMeta").textContent,
      /does not change your existing live release/,
    );
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("published").children.length, 2);
    assert.match(
      s.get("published").children[0].children[1].textContent,
      /\/s\/00000000-0000-4000-8000-000000000001/,
    );
    assert.match(
      s.get("published").children[1].children[1].textContent,
      /\/s\/00000000-0000-4000-8000-000000000002/,
    );
    assert.match(s.get("liveState").textContent, /Live: revision 2/);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 2);
  },
);

test.skip(
  "undo then a new edit never reuses a published revision ID",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("refineInput").value = "Make the hero warmer.";
    await s.refine();
    s.get("candidateApply").onclick();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    assert.match(s.get("liveState").textContent, /Live: revision 2/);
    s.get("editButton").onclick();
    s.get("undoButton").onclick();
    assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
    s.get("code").value =
      "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
    s.get("code").oninput();
    s.get("code").listeners.change();
    assert.equal(s.get("draftState").textContent, "Draft revision 3 (this session)");
    assert.match(s.get("published").children[0].children[0].textContent, /revision 2/);
    assert.match(
      s.get("published").children[0].children[1].textContent,
      /\/s\/00000000-0000-4000-8000-000000000001/,
    );
  },
);

test("typed-only brief survives a project switch and reopen", () => {
  const s = studio();
  s.typeBrief("A typed-only brief for a bike shop.");
  s.get("projectsButton").onclick();
  s.get("newProjectButton").onclick();
  assert.equal(s.get("prompt").value, "");
  s.get("projectsButton").onclick();
  assert.equal(s.get("projectsList").children.length, 1);
  s.get("projectsList").children[0].children[2].onclick();
  assert.equal(s.get("prompt").value, "A typed-only brief for a bike shop.");
});

test("candidate and pending refinement survive a project switch", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  assert.equal(s.get("candidatePanel").hidden, false);
  s.get("projectsButton").onclick();
  s.get("newProjectButton").onclick();
  assert.equal(s.get("candidatePanel").hidden, true);
  s.get("projectsButton").onclick();
  s.get("projectsList").children[0].children[2].onclick();
  assert.equal(s.get("candidatePanel").hidden, false);
  assert.match(s.get("candidateDetail").textContent, /Based on draft revision 1/);
  assert.equal(s.get("refineInput").value, "Make the hero warmer.");
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  s.get("candidateApply").onclick();
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
});

test("deleting the current project needs confirmation and does not resurrect it", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("projectsButton").onclick();
  s.get("projectsList").children[0].children[3].onclick();
  assert.equal(s.get("projectsList").children.length, 1);
  assert.match(s.get("status").textContent, /does not unpublish anything/);
  assert.equal(
    s.get("projectsList").children[0].children[3].textContent,
    "Click again to confirm delete",
  );
  s.get("projectsList").children[0].children[3].onclick();
  assert.match(s.get("projectsList").children[0].textContent, /No projects yet/);
  assert.equal(s.get("prompt").value, "");
  assert.equal(s.get("landing").hidden, false);
  assert.equal(s.requests.filter((r) => r.url === "/api/unpublish").length, 0);
  s.get("projectsButton").onclick();
  assert.match(s.get("projectsList").children[0].textContent, /No projects yet/);
});

test("typing in the code editor stages a buffer without mutating the draft", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  const edited =
    "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
  s.get("code").value = edited;
  s.get("code").oninput();
  assert.match(s.get("preview").srcdoc, /Edited site/);
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.equal(s.get("discardCode").hidden, false);
  s.get("reviewButton").onclick();
  assert.equal(s.get("reviewStage").hidden, true);
  assert.match(s.get("status").textContent, /Publishing isn't available yet/);
  s.get("discardCode").onclick();
  assert.match(s.get("code").value, /Generated site/);
  assert.equal(s.get("discardCode").hidden, true);
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
});

test("invalid code text is preserved in the editor for recovery", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  s.get("code").value = "not a document at all";
  s.get("code").oninput();
  s.get("code").listeners.change();
  assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
  assert.equal(s.get("code").value, "not a document at all");
  assert.equal(s.get("discardCode").hidden, false);
  assert.match(s.get("status").textContent, /preserved in the editor/);
  s.get("code").value =
    "<!doctype html><html><head><title>Fixed</title></head><body>Fixed site</body></html>";
  s.get("code").oninput();
  s.get("code").listeners.change();
  assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
  assert.match(s.get("code").value, /Fixed site/);
});

test("starter cards are action-only with no toggle state", () => {
  const s = studio();
  const cards = () => s.get("gallery").children;
  assert.equal(cards().length, 12);
  for (const card of cards()) assert.equal(card.getAttribute("aria-pressed"), null);
  cards()[0].onclick();
  for (const card of cards()) assert.equal(card.getAttribute("aria-pressed"), null);
  s.typeBrief("My own brief about a bakery.");
  s.get("search").value = "flor";
  s.get("search").listeners.input();
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].getAttribute("aria-pressed"), null);
  s.get("search").value = "";
  s.get("search").listeners.input();
  for (const card of cards()) assert.equal(card.getAttribute("aria-pressed"), null);
});

test("gallery uses the 12 distinct R8.2 illustrated thumbnails", () => {
  const s = studio();
  const cards = s.get("gallery").children;
  assert.equal(cards.length, 12);
  const sources = new Set();
  for (const card of cards) {
    const match = card.innerHTML.match(/<img src="(data:image\/webp;base64,[^"]+)"/);
    assert.ok(match, "starter card has a WebP thumbnail");
    sources.add(match[1]);
    assert.match(card.innerHTML, /aria-hidden="true"/);
  }
  assert.equal(sources.size, 12);
  assert.match(markup, /illustrated mini-sites are design\s+inspiration/);
});

test.skip(
  "unknown publish outcome blocks the whole project — a new revision may not publish",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    s.setPublishFail("network");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishError").textContent, /outcome unknown/);
    assert.match(s.get("publishError").textContent, /blocked for this project/);
    assert.equal(s.get("publishConfirm").disabled, true);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.match(s.get("liveState").textContent, /Not live/);
    // The same publish is not offered again: a second confirm dispatches nothing.
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.equal(s.get("publishDialog").hidden, false);
    // A newer revision does NOT lift the block: editing the draft mints
    // revision 2, but publishing stays blocked for the whole project — the
    // earlier release may already exist, and the dialog must not suggest
    // editing as a way to publish again.
    s.setPublishFail(null);
    s.get("publishCancel").onclick();
    s.get("editButton").onclick();
    s.get("code").value =
      "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
    s.get("code").oninput();
    s.get("code").listeners.change();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishDialogText").textContent, /blocked for this project/);
    assert.doesNotMatch(s.get("publishDialogMeta").textContent, /publish a new revision/);
    assert.equal(s.get("publishConfirm").disabled, true);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.match(s.get("liveState").textContent, /Not live/);
  },
);

test.skip(
  "ambiguous publish failure with an error body blocks the whole project",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    // A 500 with an error body is NOT proof the write did not happen: the
    // storage confirmation may have failed after the release was created.
    s.setPublishFail("server500");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishError").textContent, /outcome unknown/);
    assert.match(s.get("publishError").textContent, /blocked for this project/);
    assert.doesNotMatch(s.get("publishError").textContent, /live site is unchanged/);
    assert.equal(s.get("publishConfirm").disabled, true);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.match(s.get("liveState").textContent, /Not live/);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    // A newer revision does NOT lift the block either.
    s.setPublishFail(null);
    s.get("publishCancel").onclick();
    s.get("editButton").onclick();
    s.get("code").value =
      "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
    s.get("code").oninput();
    s.get("code").listeners.change();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishConfirm").disabled, true);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.match(s.get("liveState").textContent, /Not live/);
  },
);

test.skip(
  "malformed publish success with an empty acknowledgment is treated as unknown",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    // A 201 with no release id or URL is not a confirmed release: the worker
    // always returns {id, url} on 201, so an empty acknowledgment means the
    // outcome is unknown — the release may or may not have been created.
    s.setPublishFail("empty-ack");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishError").textContent, /outcome unknown/);
    assert.match(s.get("publishError").textContent, /did not include a release link/);
    assert.equal(s.get("publishConfirm").disabled, true);
    assert.equal(s.get("published").children.length, 0);
    assert.match(s.get("liveState").textContent, /Not live/);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    // A second confirm dispatches nothing, and no release was recorded.
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    assert.equal(s.get("published").children.length, 0);
    // A newer revision does not lift the project-wide block.
    s.setPublishFail(null);
    s.get("publishCancel").onclick();
    s.get("editButton").onclick();
    s.get("code").value =
      "<!doctype html><html><head><title>Edited</title></head><body>Edited site</body></html>";
    s.get("code").oninput();
    s.get("code").listeners.change();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishConfirm").disabled, true);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    // Reopening the project keeps the block: the unknown outcome is stored
    // per project, not lost on a switch.
    s.get("publishCancel").onclick();
    s.get("projectsButton").onclick();
    s.get("newProjectButton").onclick();
    s.get("projectsButton").onclick();
    assert.equal(s.get("projectsList").children.length, 1);
    s.get("projectsList").children[0].children[2].onclick();
    assert.equal(s.get("draftState").textContent, "Draft revision 2 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishConfirm").disabled, true);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
  },
);

test.skip(
  "unknown unpublish stays visible after the project is reopened",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("published").children.length, 1);
    s.setUnpublishFail("server500");
    s.get("published").children[0].children[2].onclick(); // arm
    await s.get("published").children[0].children[2].onclick(); // confirm
    assert.equal(s.get("published").children.length, 1);
    const noteBefore = s
      .get("published")
      .children[0].children.find((c) => /may already be gone/.test(c.textContent));
    assert.ok(noteBefore, "release row carries the outcome-unknown note");
    // The live label must not present the release as definitely live either.
    assert.match(s.get("liveState").textContent, /removal outcome unknown/);
    // Switch away and reopen: the unknown state is stored on the project's
    // release, so the note and the qualified live label are still there.
    s.get("projectsButton").onclick();
    s.get("newProjectButton").onclick();
    s.get("projectsButton").onclick();
    assert.equal(s.get("projectsList").children.length, 1);
    s.get("projectsList").children[0].children[2].onclick();
    assert.equal(s.get("published").children.length, 1);
    const noteAfter = s
      .get("published")
      .children[0].children.find((c) => /may already be gone/.test(c.textContent));
    assert.ok(noteAfter, "outcome-unknown note survives a project reopen");
    assert.match(s.get("liveState").textContent, /removal outcome unknown/);
  },
);

test.skip(
  "known publish failure closes the dialog and claims only that this attempt published nothing",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    // A 422 quality_gate is a pre-write rejection: this attempt definitely
    // published nothing, so the same publish may be offered again. It does
    // not prove any earlier link is currently live, so the copy must not
    // claim the live site is unchanged.
    s.setPublishFail("quality-gate");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, true);
    assert.match(s.get("publishError").textContent, /Nothing was published by this attempt/);
    assert.doesNotMatch(s.get("publishError").textContent, /live site is unchanged/);
    assert.match(s.get("liveState").textContent, /Not live/);
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
    s.setPublishFail(null);
    s.get("publish").onclick();
    assert.equal(s.get("publishConfirm").disabled, false);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 2);
    assert.match(s.get("liveState").textContent, /Live: revision 1/);
  },
);

test.skip(
  "unknown publish outcome survives a project switch and still blocks the same revision",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    s.setPublishFail("network");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishConfirm").disabled, true);
    // Switch away and back: the block is stored per project, not lost.
    s.get("publishCancel").onclick();
    s.get("projectsButton").onclick();
    s.get("newProjectButton").onclick();
    s.get("projectsButton").onclick();
    assert.equal(s.get("projectsList").children.length, 1);
    s.get("projectsList").children[0].children[2].onclick();
    assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishDialogText").textContent, /outcome .* unknown/);
    assert.equal(s.get("publishConfirm").disabled, true);
    await s.get("publishConfirm").onclick();
    assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1);
  },
);

test.skip(
  "ambiguous unpublish keeps the release listed and never claims it is still live",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("published").children.length, 1);
    // A 500 with an error body may follow the DELETE: the release may already
    // be gone, so the UI must not claim it is definitely still live.
    s.setUnpublishFail("server500");
    s.get("published").children[0].children[2].onclick(); // arm
    assert.match(
      s.get("published").children[0].children[2].textContent,
      /Click again to confirm removal/,
    );
    await s.get("published").children[0].children[2].onclick(); // confirm
    assert.equal(s.get("published").children.length, 1);
    assert.match(s.get("status").textContent, /outcome unknown/);
    assert.doesNotMatch(s.get("status").textContent, /still live/);
    const note = s
      .get("published")
      .children[0].children.find((c) => /may already be gone/.test(c.textContent));
    assert.ok(note, "release row carries the outcome-unknown note");
    assert.equal(s.requests.filter((r) => r.url === "/api/unpublish").length, 1);
  },
);

test.skip(
  "known unpublish failure claims only that this attempt removed nothing",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    for (const mode of ["invalid", "auth"]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("published").children.length, 1);
      // A 400 invalid site ID and a 401 auth rejection are answered before the
      // DELETE: this attempt removed nothing. That does not prove the link is
      // currently live (an earlier removal may already have taken it down),
      // so the copy must not claim the release is still live.
      s.setUnpublishFail(mode);
      s.get("published").children[0].children[2].onclick(); // arm
      await s.get("published").children[0].children[2].onclick(); // confirm
      assert.equal(s.get("published").children.length, 1);
      assert.match(s.get("status").textContent, /did not remove the release/);
      assert.doesNotMatch(s.get("status").textContent, /still live/);
      assert.equal(s.get("published").children[0].children.length, 3, mode); // no unknown note
    }
  },
);

test.skip(
  "publish acknowledgment with incorrect identity or link is treated as unknown",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // The worker mints a canonical randomUUID release ID and returns it at
    // <Studio origin>/s/<id>. An acknowledgment that does not match that
    // contract — a link for a different release, a non-HTTPS link, a
    // non-canonical ID, or a valid ID on a foreign host or alternate port —
    // is not a confirmed release, even though both fields are nonempty
    // strings: the outcome is unknown and publishing blocks.
    for (const mode of [
      "wrong-link",
      "http-link",
      "bad-id",
      "uppercase-id",
      "foreign-origin",
      "alternate-port",
    ]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      s.setPublishFail(mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("publishDialog").hidden, false, mode);
      assert.match(s.get("publishError").textContent, /outcome unknown/, mode);
      assert.equal(s.get("publishConfirm").disabled, true, mode);
      assert.equal(s.get("published").children.length, 0, mode);
      assert.match(s.get("liveState").textContent, /Not live/, mode);
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
    }
  },
);

test.skip(
  "unexpected publish error envelopes are unknown, not pre-write rejections",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // Only the exact envelopes the publish handler emits pre-write prove the
    // publish did not happen. An unmatched 4xx, a quality_gate code on the
    // wrong status, a 422 without the code or with a malformed quality
    // report, an envelope with no error message, a 403 or 429 (publish has
    // neither path — quota binds generation only), an arbitrary 400 message,
    // or a documented message carrying an extra field may follow a write, so
    // each is unknown and blocks the whole project.
    for (const mode of [
      "unexpected-404",
      "quality-gate-wrong-status",
      "quality-gate-no-code",
      "quality-gate-no-quality",
      "quality-gate-bad-report",
      "missing-error",
      "quota",
      "quota-wrong-code",
      "auth403",
      "arbitrary-400",
      "validation-with-extra",
    ]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      s.setPublishFail(mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("publishDialog").hidden, false, mode);
      assert.match(s.get("publishError").textContent, /outcome unknown/, mode);
      assert.doesNotMatch(s.get("publishError").textContent, /live site is unchanged/, mode);
      assert.equal(s.get("publishConfirm").disabled, true, mode);
      assert.equal(s.get("published").children.length, 0, mode);
      assert.match(s.get("liveState").textContent, /Not live/, mode);
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
    }
  },
);

test.skip(
  "documented publish rejections remain known failures that may be retried",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // Narrowing the predicate must not remove the handler's actual cases:
    // 400 validation and 401 auth are answered before anything is written,
    // so the dialog closes, this attempt published nothing, and the same
    // publish may be offered again. (422 quality_gate is covered by the
    // known-failure test above.)
    for (const mode of ["validation", "auth"]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      s.setPublishFail(mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("publishDialog").hidden, true, mode);
      assert.match(
        s.get("publishError").textContent,
        /Nothing was published by this attempt/,
        mode,
      );
      assert.doesNotMatch(s.get("publishError").textContent, /live site is unchanged/, mode);
      assert.match(s.get("liveState").textContent, /Not live/, mode);
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
      s.setPublishFail(null);
      s.get("publish").onclick();
      assert.equal(s.get("publishConfirm").disabled, false, mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 2, mode);
      assert.match(s.get("liveState").textContent, /Live: revision 1/, mode);
    }
  },
);

test.skip(
  "unexpected unpublish error envelopes leave the removal outcome unknown",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // Unpublish has no quality gate, quota or 403 path: only the exact
    // 400/401 envelopes its handler emits prove the DELETE did not run. An
    // unmatched 404, a 403, an arbitrary 400 message, a 400 carrying an
    // undocumented code, or a publish-only 422 quality_gate envelope may
    // follow the DELETE, so the release stays listed as outcome unknown and
    // is never claimed to be definitely still live.
    for (const mode of [
      "unexpected-404",
      "auth403",
      "arbitrary-400",
      "invalid-with-code",
      "quality-gate",
    ]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("published").children.length, 1, mode);
      s.setUnpublishFail(mode);
      s.get("published").children[0].children[2].onclick(); // arm
      await s.get("published").children[0].children[2].onclick(); // confirm
      assert.equal(s.get("published").children.length, 1, mode);
      assert.match(s.get("status").textContent, /outcome unknown/, mode);
      assert.doesNotMatch(s.get("status").textContent, /still live/, mode);
      const note = s
        .get("published")
        .children[0].children.find((c) => /may already be gone/.test(c.textContent));
      assert.ok(note, mode + ": release row carries the outcome-unknown note");
      assert.match(s.get("liveState").textContent, /removal outcome unknown/, mode);
      assert.equal(s.requests.filter((r) => r.url === "/api/unpublish").length, 1, mode);
    }
  },
);

test.skip(
  "delayed unpublish guards navigation and scopes the result to the originating project",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("published").children.length, 1);
    // A second project exists so a switch has somewhere to go.
    s.get("projectsButton").onclick();
    s.get("newProjectButton").onclick();
    s.typeBrief("A typed-only brief for a bike shop.");
    s.get("projectsButton").onclick();
    assert.equal(s.get("projectsList").children.length, 2);
    s.get("projectsList").children[0].children[2].onclick(); // open the café project
    assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
    s.setUnpublishDelay(100);
    s.get("published").children[0].children[2].onclick(); // arm
    const pending = s.get("published").children[0].children[2].onclick(); // confirm
    assert.equal(s.get("projectsButton").disabled, true);
    // A switch mid-flight is refused; the draft and project do not change.
    s.get("projectsButton").onclick();
    assert.match(s.get("status").textContent, /Wait for the current operation/);
    assert.equal(s.get("draftState").textContent, "Draft revision 1 (this session)");
    await pending;
    assert.equal(s.get("published").children.length, 0);
    assert.match(s.get("liveState").textContent, /Not live/);
    assert.equal(s.get("projectsButton").disabled, false);
    // The other project is untouched, and reopening the café project still
    // shows the release as removed.
    s.get("projectsButton").onclick();
    s.get("projectsList").children[1].children[2].onclick(); // open the bike shop
    assert.equal(s.get("prompt").value, "A typed-only brief for a bike shop.");
    assert.equal(s.get("published").children.length, 0);
    s.get("projectsButton").onclick();
    s.get("projectsList").children[0].children[2].onclick(); // reopen the café project
    assert.equal(s.get("published").children.length, 0);
  },
);

test.skip(
  "publish acknowledgment on an undocumented successful status is unknown",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // The worker confirms a publish with exactly 201 plus the canonical
    // {id, url} body. The same body on 200 or 202 is not the documented
    // terminal acknowledgment: api() must preserve the successful status so
    // the handler can refuse to confirm, and the outcome stays unknown.
    for (const mode of ["ack-200", "ack-202"]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      s.setPublishFail(mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("publishDialog").hidden, false, mode);
      assert.match(s.get("publishError").textContent, /outcome unknown/, mode);
      assert.equal(s.get("publishConfirm").disabled, true, mode);
      assert.equal(s.get("published").children.length, 0, mode);
      assert.match(s.get("liveState").textContent, /Not live/, mode);
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
      await s.get("publishConfirm").onclick();
      assert.equal(s.requests.filter((r) => r.url === "/api/publish").length, 1, mode);
    }
  },
);

test.skip(
  "streamed publish result confirms only on its documented terminal status",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // Publish normally arrives over the NDJSON activity stream, whose
    // terminal result carries the worker status. readProgress() must
    // preserve that status exactly like the normal JSON path: a streamed
    // 201 with the canonical body confirms; a streamed 200 with the same
    // body is unknown and blocks the project.
    const confirmed = studio();
    confirmed.typeBrief(
      "Create a premium website for Crumb & Craft, an independent café and bakery.",
    );
    await confirmed.generate();
    confirmed.get("reviewButton").onclick();
    confirmed.get("publish").onclick();
    confirmed.setPublishFail("stream-201");
    await confirmed.get("publishConfirm").onclick();
    assert.equal(confirmed.get("publishDialog").hidden, true);
    assert.equal(confirmed.get("published").children.length, 1);
    assert.match(confirmed.get("liveState").textContent, /Live: revision 1/);

    const unknown = studio();
    unknown.typeBrief(
      "Create a premium website for Crumb & Craft, an independent café and bakery.",
    );
    await unknown.generate();
    unknown.get("reviewButton").onclick();
    unknown.get("publish").onclick();
    unknown.setPublishFail("stream-200");
    await unknown.get("publishConfirm").onclick();
    assert.equal(unknown.get("publishDialog").hidden, false);
    assert.match(unknown.get("publishError").textContent, /outcome unknown/);
    assert.equal(unknown.get("publishConfirm").disabled, true);
    assert.equal(unknown.get("published").children.length, 0);
    assert.match(unknown.get("liveState").textContent, /Not live/);
  },
);

test.skip(
  "removal confirmation on an undocumented successful status is unknown",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // The worker confirms removal with exactly 200 plus {removed: true}.
    // The same body on 201, or an empty 204, is not the documented terminal
    // acknowledgment: the release stays listed, marked outcome unknown.
    for (const mode of ["removed-201", "removed-204"]) {
      const s = studio();
      s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
      await s.generate();
      s.get("reviewButton").onclick();
      s.get("publish").onclick();
      await s.get("publishConfirm").onclick();
      assert.equal(s.get("published").children.length, 1, mode);
      s.setUnpublishFail(mode);
      s.get("published").children[0].children[2].onclick(); // arm
      await s.get("published").children[0].children[2].onclick(); // confirm
      assert.equal(s.get("published").children.length, 1, mode);
      assert.match(s.get("status").textContent, /outcome unknown/, mode);
      assert.doesNotMatch(s.get("status").textContent, /Release unpublished/, mode);
      const note = s
        .get("published")
        .children[0].children.find((c) => /may already be gone/.test(c.textContent));
      assert.ok(note, mode + ": release row carries the outcome-unknown note");
      assert.equal(s.requests.filter((r) => r.url === "/api/unpublish").length, 1, mode);
    }
  },
);

test.skip(
  "publish acknowledgment origin must be HTTPS outside the local fixture",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // Production release links are HTTPS. An acknowledgment naming a plain
    // HTTP origin on a remote host is not a confirmed release even when it
    // matches the Studio origin exactly; HTTP is accepted only for the
    // explicitly local fixture (loopback), where the browser tests run.
    const remote = studio("http://example.liveward.test");
    remote.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await remote.generate();
    remote.get("reviewButton").onclick();
    remote.get("publish").onclick();
    await remote.get("publishConfirm").onclick();
    assert.equal(remote.get("publishDialog").hidden, false);
    assert.match(remote.get("publishError").textContent, /outcome unknown/);
    assert.equal(remote.get("published").children.length, 0);
    assert.match(remote.get("liveState").textContent, /Not live/);

    const local = studio("http://127.0.0.1:4173");
    local.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await local.generate();
    local.get("reviewButton").onclick();
    local.get("publish").onclick();
    await local.get("publishConfirm").onclick();
    assert.equal(local.get("publishDialog").hidden, true);
    assert.equal(local.get("published").children.length, 1);
    assert.match(local.get("liveState").textContent, /Live: revision 1/);
  },
);

test.skip(
  "#62-shaped publish acknowledgment is rejected under today's configuration",
  { skip: "V0.5.2 publish boundary (#124); legacy publish flow preserved on #78 for V0.6" },
  async () => {
    // The #62 sites Worker will serve /<site_id> with a 24-character
    // base64url ID on its own origin. Until origin, path shape and ID
    // pattern are swapped together as one configuration, that shape must
    // not confirm under today's /s/<uuid> contract — it fails safe as
    // unknown rather than recording a link this build cannot vouch for.
    const s = studio();
    s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
    await s.generate();
    s.get("reviewButton").onclick();
    s.get("publish").onclick();
    s.setPublishFail("sites-worker-ack");
    await s.get("publishConfirm").onclick();
    assert.equal(s.get("publishDialog").hidden, false);
    assert.match(s.get("publishError").textContent, /outcome unknown/);
    assert.equal(s.get("published").children.length, 0);
    assert.match(s.get("liveState").textContent, /Not live/);
  },
);

test("v0.5.9 public shell is token-free, publish disabled, no false sign-in", () => {
  const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(index, /Founder pilot|Founder dashboard|Session drafts/);
  assert.match(index, /id="token"[^>]*hidden[^>]*disabled/);
  assert.match(index, /id="reviewButton"[^>]*disabled/);
  assert.match(index, /Publishing isn't available yet/);
  assert.match(index, /id="curatedStatus"/);
  assert.doesNotMatch(index + app, /My projects|invite required|signedIn\(\)|Signed in with/);
  assert.match(app, /stripCuratedPhotos\(html\)\.html/);
  assert.match(app, /Illustrative stock photos:/);
});

test("v0.5.2 publish boundary holds across every state transition", async () => {
  const s = studio();
  const boundary = (label) => {
    for (const id of ["reviewButton", "flowReview", "publish", "publishConfirm"]) {
      assert.equal(s.get(id).disabled, true, label + ": " + id + " disabled");
      assert.equal(s.get(id).getAttribute("aria-disabled"), "true", label + ": " + id + " aria");
    }
    assert.equal(s.get("reviewStage").hidden, true, label + ": review stage hidden");
    assert.equal(s.get("publishDialog").hidden, true, label + ": publish dialog hidden");
    assert.equal(
      s.requests.filter((r) => r.url === "/api/publish" || r.url === "/api/unpublish").length,
      0,
      label + ": zero publish/unpublish fetches",
    );
  };
  const pokeHandlers = async (label) => {
    s.get("reviewButton").onclick();
    s.get("flowReview").onclick();
    s.get("publish").onclick();
    await s.get("publishConfirm").onclick();
    boundary(label + " after direct handler invocation");
    assert.match(s.get("status").textContent, /Publishing isn't available yet/);
  };
  boundary("startup");
  // Successful generation (busy reset in finally).
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  boundary("generation success");
  await pokeHandlers("generation success");
  // Refine -> candidate Discard, then refine -> candidate Apply.
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  boundary("refine candidate");
  s.get("candidateDiscard").onclick();
  boundary("candidate discard");
  await s.refine();
  s.get("candidateApply").onclick();
  boundary("candidate apply");
  await pokeHandlers("candidate apply");
  // Undo / redo / reopen history.
  s.get("undoButton").onclick();
  boundary("undo");
  s.get("redoButton").onclick();
  boundary("redo");
  // Sample load.
  s.get("sample").onclick();
  boundary("sample");
  // Import.
  s.get("import").files = [
    {
      size: 100,
      text: async () =>
        "<!doctype html><html><head><title>Imported</title></head><body>Imported site</body></html>",
    },
  ];
  await s.get("import").onchange();
  boundary("import");
  await pokeHandlers("import");
  // Failed generation (invalid HTML keeps previous draft, busy reset).
  s.typeBrief("Create a corrupt café website for Crumb & Craft bakery please.");
  await s.generate();
  boundary("generation failure");
  await pokeHandlers("generation failure");
  // Pilot capability + session honesty preserved.
  assert.equal(s.get("token").value, "test-token");
  assert.ok(s.get("curatedStatus"));
});

test("v0.5.9 joined-mode account copy must visibly retire founder token", () => {
  const s = studio(undefined, true);
  s.seam.setJoinedMode(true);
  assert.doesNotMatch(s.get("signinState").textContent, /founder|pilot token/i);
});
test("v0.5.9 joined-mode readiness cannot assert an unverified quota", () => {
  const s = studio(undefined, true);
  s.typeBrief("A bakery website with menus and hours.");
  s.seam.setJoinedMode(true);
  assert.doesNotMatch(s.get("creationHint").textContent, /2 generations.*3 refinements/i);
});
test("historical photo-swap fixture can generate with its mock token without enabling the public bearer path", async () => {
  const publicStudio = studio(undefined, true);
  const historical = studio();
  for (const s of [publicStudio, historical]) {
    s.get("token").value = "x".repeat(40);
    s.typeBrief("A bakery cafe");
  }
  assert.equal(publicStudio.get("generate").disabled, true);
  await publicStudio.generate();
  assert.equal(publicStudio.requests.filter((r) => r.url === "/api/generate").length, 0);
  assert.equal(historical.get("generate").disabled, false);
  await historical.generate();
  assert.equal(historical.requests.filter((r) => r.url === "/api/generate").length, 1);
  assert.match(historical.get("status").textContent, /Website generated with mock/);
  assert.match(markup, /\/workspace-mount\.mjs/);
  assert.match(markup, /\/join\/studio-entry\.mjs/);
  assert.doesNotMatch(historicalStudioMarkup(markup), /workspace-mount\.mjs|studio-entry\.mjs/);
});

test("v0.5.9 pending public bootstrap must not dispatch the legacy bearer path", async () => {
  const s = studio(undefined, true);
  s.typeBrief("A bakery website with menus and hours.");
  await s.generate();
  assert.equal(s.requests.filter((r) => r.url === "/api/generate").length, 0);
});

test("v0.5.9 public startup never re-enables legacy controls on config failure or injected token", async () => {
  const s = studio(undefined, true);
  assert.equal(s.get("token").value, "");
  assert.equal(s.get("token").disabled, true);
  s.typeBrief("A local bakery site with menu and hours.");
  assert.equal(s.get("generate").disabled, true);
  s.get("token").value = "synthetic";
  s.get("token").listeners.input();
  assert.equal(s.get("token").value, "");
  s.seam.setJoinedMode(true);
  assert.equal(s.get("generate").disabled, false);
  s.seam.setWorkspaceUnavailable();
  assert.equal(s.get("generate").disabled, true);
  await s.generate();
  await s.refine();
  assert.equal(s.requests.filter((r) => r.url === "/api/generate").length, 0);
  assert.equal(s.get("projectsButton").disabled, true);
});

test("skip navigation focuses main without changing the brief or dispatching requests", () => {
  const s = studio(undefined, true, false);
  s.typeBrief("A local bakery website");
  const before = s.requests.length;
  let prevented = false;
  s.get("studioSkip").onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(s.get("studioMain").focused, true);
  assert.equal(s.get("prompt").value, "A local bakery website");
  assert.equal(s.requests.length, before);
});

test("skip navigation leaves modified and previously handled clicks alone", () => {
  for (const props of [
    { defaultPrevented: true },
    { button: 1 },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
  ]) {
    const s = studio(undefined, true, false);
    let prevented = false;
    s.get("studioSkip").onclick({
      ...props,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false);
    assert.notEqual(s.get("studioMain").focused, true);
  }
});

test("historical Studio markup retains the skip target and ordinary click behavior", () => {
  const s = studio();
  assert.match(historicalStudioMarkup(markup), /id="studioSkip"[^>]*href="#studioMain"/);
  assert.match(historicalStudioMarkup(markup), /<main id="studioMain" tabindex="-1">/);
  let prevented = false;
  s.get("studioSkip").onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(s.get("studioMain").focused, true);
});

test("public startup shows visible maintenance outside the account panel and preserves the typed brief", async () => {
  const s = studio(undefined, true, false);
  const banner = s.get("workspaceAvailability");
  assert.match(
    markup,
    /<main id="studioMain" tabindex="-1">\s*<p id="workspaceAvailability"[^>]*role="status"/,
  );
  assert.match(
    markup,
    /<body>\s*<a id="studioSkip" class="skip-link" href="#studioMain">Skip to main content<\/a>\s*<header>/,
  );
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Checking private workspace/);
  s.typeBrief("A new bakery website");
  s.seam.setWorkspaceUnavailable();
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /temporarily unavailable/);
  assert.equal(s.get("prompt").value, "A new bakery website");
  assert.equal(s.get("generate").disabled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.get("health").textContent, "Studio service status unavailable");
  assert.match(banner.textContent, /temporarily unavailable/);
  s.seam.setJoinedMode(true);
  assert.equal(banner.hidden, true);
  assert.equal(banner.textContent, "");
  s.seam.setWorkspaceUnavailable();
  assert.equal(banner.hidden, false);
  assert.equal(banner.getAttribute("role"), "status");
  assert.match(banner.textContent, /temporarily unavailable/);
});

test("pending file preparation is discarded on editor replacement and inputs reset", async () => {
  const s = studio(undefined, true);
  const document = (title) =>
    "<!doctype html><html><head><title>" +
    title +
    "</title></head><body>" +
    title +
    "</body></html>";
  s.seam.setJoinedMode(true);
  s.seam.replaceCanonicalProject(document("Original"), { projectId: "first", draftVersion: 1 });
  let finish;
  s.get("import").files = [{ size: 100, text: () => new Promise((resolve) => (finish = resolve)) }];
  s.get("import").value = "example.html";
  const pending = s.get("import").onchange();
  assert.equal(s.get("import").disabled, true);
  s.get("referenceUrl").value = "https://example.test/";
  s.get("referenceTrait").value = "Editorial";
  s.get("referenceConsent").checked = true;
  s.get("photoRights").checked = true;
  s.seam.replaceCanonicalProject(document("New project"), { projectId: "second", draftVersion: 1 });
  finish(document("Imported"));
  await pending;
  assert.equal(s.seam.getHtml(), document("New project"));
  assert.equal(s.seam.lease().draftRevision, 1);
  assert.equal(s.get("referenceUrl").value, "");
  assert.equal(s.get("referenceTrait").value, "");
  assert.equal(s.get("referenceConsent").checked, false);
  assert.equal(s.get("photoRights").checked, false);
  assert.equal(s.get("import").value, "");
  assert.equal(s.get("import").disabled, false);
  s.get("import").files = [{ size: 100, text: async () => document("Current import") }];
  await s.get("import").onchange();
  assert.equal(s.seam.getHtml(), document("Current import"));
  assert.equal(s.seam.lease().draftRevision, 2);
});

test("image preparation completion belongs to the initiating editor operation", async () => {
  const s = studio(undefined, true);
  const document =
    "<!doctype html><html><head><title>Example</title></head><body>Example</body></html>";
  s.seam.setJoinedMode(true);
  s.seam.replaceCanonicalProject(document, { projectId: "first", draftVersion: 1 });
  let finishOld, finishNew;
  const bitmap = { width: 3, height: 3, close() {} };
  s.prepareImage(() => new Promise((resolve) => (finishOld = resolve)));
  s.get("imageUpload").files = [{ name: "example.webp", type: "image/webp", size: 100 }];
  const old = s.get("imageUpload").onchange();
  s.seam.replaceCanonicalProject(document, { projectId: "second", draftVersion: 1 });
  s.prepareImage(() => new Promise((resolve) => (finishNew = resolve)));
  s.get("imageUpload").files = [{ name: "current.webp", type: "image/webp", size: 100 }];
  const current = s.get("imageUpload").onchange();
  finishOld(bitmap);
  await old;
  assert.equal(s.seam.getHtml(), document);
  assert.equal(s.get("imageUpload").disabled, true);
  finishNew(bitmap);
  await current;
  assert.match(s.seam.getHtml(), /data:image\/webp;base64,AAAA/);
  assert.equal(s.seam.lease().draftRevision, 2);
  assert.equal(s.get("imageUpload").disabled, false);
});

test("joined editor exposes its existing title at heading level one; inactive semantics stay level two", () => {
  const s = studio(undefined, true, false);
  assert.match(markup, /<h1 id="editorHeading" aria-level="2" tabindex="-1">/);
  assert.match(markup, /<h1 id="landingHeading">/);
  const heading = s.get("editorHeading");
  s.seam.setJoinedMode(true);
  assert.equal(heading.getAttribute("aria-level"), "1");
  s.seam.replaceCanonicalProject("<!doctype html><html><body>Saved</body></html>", {
    projectId: "synthetic",
    draftVersion: 1,
  });
  assert.equal(s.get("landing").hidden, true);
  assert.equal(s.get("editor").hidden, false);
  assert.equal(s.get("editorHeading"), heading, "retain the existing focus target");
  s.seam.setJoinedMode(false);
  assert.equal(heading.getAttribute("aria-level"), "2");
  s.seam.setJoinedMode(true);
  s.seam.setWorkspaceUnavailable();
  assert.equal(heading.getAttribute("aria-level"), "2");
});

test("joined geometry supplies a 44px skip target and 16px desktop brief without changing legacy selectors", () => {
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(
    css,
    /html\[data-workspace-mount="on"\] \.skip-link \{[^}]*min-width: 44px;[^}]*min-height: 44px;/,
  );
  assert.match(
    css,
    /html\[data-workspace-mount="on"\] #workspaceCreateBrief \{[^}]*font-size: 16px;/,
  );
  assert.match(css, /#editorHeading \{[^}]*font-size: 21px;[^}]*letter-spacing: normal;/);
  assert.match(css, /\.skip-link:focus \{[^}]*transform: none;[^}]*outline:/);
});

test("each preview update is a fresh frame, so no second srcdoc navigation touches session history", async () => {
  const s = studio();
  s.typeBrief("Create a premium website for Crumb & Craft, an independent café and bakery.");
  await s.generate();
  const first = s.get("preview");
  assert.match(first.srcdoc, /Generated site/);
  s.get("refineInput").value = "Make the hero warmer.";
  await s.refine();
  const second = s.get("preview");
  assert.notEqual(second, first, "the loaded frame is replaced, not navigated again");
  assert.match(second.srcdoc, /Refined site/);
  assert.match(first.srcdoc, /Generated site/, "the old frame is never navigated");
});

test("first-save favicon app seam compare-and-set retains normal editor history and refuses stale project bytes", async () => {
  const s = studio(undefined, true);
  const raw = "<!doctype html><html><head><title>Orchard</title></head><body>Orchard</body></html>";
  const { prepareNewSavedFavicon } = await import("../public/v1-favicon.mjs");
  const prepared = await prepareNewSavedFavicon(raw, { siteName: "Orchard" });
  s.seam.setJoinedMode(true);
  s.seam.replaceCanonicalProject(raw, { projectId: "p1", draftVersion: 0 });
  assert.equal(s.seam.applyFirstSaveHtml(raw, prepared, "p2"), false);
  assert.equal(s.seam.applyFirstSaveHtml("stale", prepared, "p1"), false);
  assert.equal(s.seam.getHtml(), raw);
  const before = s.seam.lease().draftRevision;
  assert.equal(s.seam.applyFirstSaveHtml(raw, prepared, "p1"), true);
  assert.equal(s.seam.getHtml(), prepared);
  assert.equal(s.seam.lease().draftRevision, before + 1);
  assert.equal(s.seam.applyFirstSaveHtml(raw, prepared, "p1"), false);
  assert.equal(s.requests.length, 0);
});
