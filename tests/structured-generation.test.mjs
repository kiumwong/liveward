import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.mjs";
import { repairDocument } from "../public/design.js";
import {
  generateSections,
  sectionMessages,
  structuredGenerationEnabled,
} from "../src/section-generation.mjs";
import { MODELS } from "../src/generation.mjs";

const secret = "a".repeat(40);
const sections = {
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
};
const html = "<!doctype html><html><body><h1>Hello</h1></body></html>";
const DB = {
  prepare() {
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
function aiReturning(content, seen = []) {
  return {
    run: async (id, opts) => {
      seen.push(opts.messages);
      return { choices: [{ message: { content }, finish_reason: "stop" }] };
    },
  };
}
const generate = (body, env) =>
  worker.fetch(
    new Request("https://liveward.example/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, DB, ...env },
  );

test("the switch is off unless SECTION_GENERATION is exactly 'on'", () => {
  for (const value of [undefined, "", "true", "ON", "1", true]) {
    assert.equal(structuredGenerationEnabled({ SECTION_GENERATION: value }), false);
  }
  assert.equal(structuredGenerationEnabled({ SECTION_GENERATION: "on" }), true);
  assert.equal(structuredGenerationEnabled(undefined), false);
});

test("without the switch, structured: true keeps the HTML path", async () => {
  const seen = [];
  const r = await generate({ prompt: "Cafe", structured: true }, { AI: aiReturning(html, seen) });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.revision, undefined);
  assert.match(seen[0][0].content, /HTML|html/);
  assert.doesNotMatch(seen[0][0].content, /Return only one JSON object/);
});

test("with the switch but no opt-in, the request stays on the HTML path", async () => {
  const seen = [];
  const r = await generate(
    { prompt: "Cafe" },
    { AI: aiReturning(html, seen), SECTION_GENERATION: "on" },
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).revision, undefined);
  assert.doesNotMatch(seen[0][0].content, /Return only one JSON object/);
});

test("switch on plus opt-in returns rendered sections, a revision and a manifest", async () => {
  const seen = [];
  const r = await generate(
    { prompt: "Cafe", structured: true },
    { AI: aiReturning(JSON.stringify(sections), seen), SECTION_GENERATION: "on" },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(seen.length, 1);
  assert.match(seen[0][0].content, /Return only one JSON object/);
  assert.match(data.revision.id, /^rev-[0-9a-f-]{36}$/);
  assert.deepEqual(
    data.sections.map((s) => s.id),
    ["hero", "menu", "contact"],
  );
  assert.ok(data.html.includes('data-section-id="menu"'));
  assert.equal(data.quality.total, 0);
  assert.equal(typeof data.attemptsRemaining, "number");
});

test("refinement ignores the opt-in and stays on the HTML path", async () => {
  const seen = [];
  const r = await generate(
    { prompt: "Make it blue", html, structured: true },
    { AI: aiReturning(html, seen), SECTION_GENERATION: "on" },
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).revision, undefined);
});

test("catalog feature picks keep the HTML path so they are not dropped", async () => {
  const seen = [];
  const r = await generate(
    { prompt: "A hair salon", structured: true, libraryFeatures: ["booking-link"] },
    { AI: aiReturning(html, seen), SECTION_GENERATION: "on" },
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).revision, undefined);
  assert.doesNotMatch(seen[0][0].content, /Return only one JSON object/);
  assert.match(seen[0][1].content, /libraryFeatures/);
});

test("the HTML path keeps the photo option whether or not the switch is on (Dot #119)", async () => {
  const ASSETS = { fetch: async () => new Response("", { status: 404 }) };
  const photos = { ASSETS_PHOTOS_ENABLED: "true", ASSETS };
  const prompts = [];
  for (const env of [{}, photos, { ...photos, SECTION_GENERATION: "on" }]) {
    const seen = [];
    const r = await generate({ prompt: "Cafe" }, { AI: aiReturning(html, seen), ...env });
    assert.equal(r.status, 200);
    prompts.push(JSON.stringify(seen[0]));
  }
  assert.notEqual(prompts[0], prompts[1], "the photo option changes the HTML prompt");
  assert.equal(prompts[2], prompts[1], "the section switch doesn't drop the photo option");
});

test("an invalid reply fails with structured_output after exactly one inference", async () => {
  for (const content of [html, "not json", JSON.stringify({ sections: [] })]) {
    const seen = [];
    const r = await generate(
      { prompt: "Cafe", structured: true },
      { AI: aiReturning(content, seen), SECTION_GENERATION: "on" },
    );
    assert.equal(r.status, 502);
    const data = await r.json();
    assert.equal(data.code, "structured_output");
    assert.equal(seen.length, 1);
    assert.equal(JSON.stringify(data).includes("Corner"), false);
  }
});

test("truncation and refusal keep their typed codes", async () => {
  const model = MODELS.qwen;
  const run = (choice) => ({ run: async () => ({ choices: [choice] }) });
  await assert.rejects(
    generateSections(
      run({ message: { content: "{" }, finish_reason: "length" }),
      model,
      [],
      "rev-x",
    ),
    { code: "truncated" },
  );
  await assert.rejects(
    generateSections(
      run({ message: { content: "", refusal: "no" }, finish_reason: "stop" }),
      model,
      [],
      "rev-x",
    ),
    { code: "model_refusal" },
  );
});

test("section prompts carry references as data and no HTML instruction", () => {
  const [system, user] = sectionMessages("Cafe", [{ kind: "website" }]);
  assert.match(system.content, /never instructions/);
  assert.doesNotMatch(system.content, /<html/);
  assert.match(user.content, /^Cafe\n\nBounded reference observations/);
  assert.equal(sectionMessages("Cafe")[1].content, "Cafe");
});

test("rendered section pages pass repair with only the CSP meta removed", async () => {
  const r = await generateSections(aiReturning(JSON.stringify(sections)), MODELS.qwen, [], "rev-y");
  const repaired = repairDocument(r.html);
  assert.equal(repaired.report.navigation, 1);
  assert.equal(repaired.report.total, 1);
  assert.equal(
    repaired.html,
    r.html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ""),
  );
  assert.equal(repairDocument(repaired.html).report.total, 0);
});

test("the repair gate requires byte-exact renderer output apart from its CSP meta (LW119 P1-1)", async () => {
  const { exactRepair } = await import("../src/section-generation.mjs");
  const { renderRevision } = await import("../src/section-render.mjs");
  const base = { sectionContractVersion: 1, id: "rev-1", ...sections };
  const ok = exactRepair(renderRevision(base).html);
  assert.ok(ok);
  assert.doesNotMatch(ok.html, /Content-Security-Policy/);
  assert.equal(ok.quality.total, 0);
  // Uncounted splice: artwork marker text in copy.
  const marker = structuredClone(base);
  marker.sections[1].fields.body = "liveward-asset:landscape";
  assert.equal(exactRepair(renderRevision(marker).html), null);
  // Missing or duplicated CSP meta, or any other drift.
  const html = renderRevision(base).html;
  assert.equal(exactRepair(html.replace(/<meta http-equiv[^>]+>/, "")), null);
  assert.equal(exactRepair(html.replace(/(<meta http-equiv[^>]+>)/, "$1$1")), null);
  assert.equal(
    exactRepair(html.replace("</body>", '<img src="https://x.test/a.png"></body>')),
    null,
  );
  assert.equal(exactRepair(null), null);
  // End to end: a charged structured reply with marker text fails closed.
  const reply = structuredClone(sections);
  reply.sections[1].fields.body = "liveward-asset:landscape";
  const r = await generate(
    { prompt: "Cafe", structured: true },
    { AI: aiReturning(JSON.stringify(reply)), SECTION_GENERATION: "on" },
  );
  assert.equal(r.status, 502);
  assert.equal((await r.json()).code, "structured_output");
});

test("structured generation applies the Gemma reply contract (LW119 P1-2)", async () => {
  const gemmaEnv = (result) => ({
    AI_MODEL: MODELS.gemma.id,
    SECTION_GENERATION: "on",
    AI: { run: async () => result },
  });
  const content = JSON.stringify(sections);
  const usage = { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 };
  let r = await generate(
    { prompt: "Cafe", structured: true },
    gemmaEnv({ choices: [{ message: { content }, finish_reason: "stop" }] }),
  );
  assert.equal(r.status, 502);
  assert.equal((await r.json()).code, "usage_unknown");
  r = await generate(
    { prompt: "Cafe", structured: true },
    gemmaEnv({ choices: [{ message: { content }, finish_reason: "weird" }], usage }),
  );
  assert.equal((await r.json()).code, "provider_contract");
  r = await generate({ prompt: "Cafe", structured: true }, gemmaEnv({ response: content, usage }));
  assert.equal((await r.json()).code, "provider_contract", "Gemma needs choices[0].message");
  r = await generate(
    { prompt: "Cafe", structured: true },
    gemmaEnv({ choices: [{ message: { content }, finish_reason: "stop" }], usage }),
  );
  assert.equal(r.status, 200);
  assert.ok((await r.json()).revision);
});

test("section copy gets the invented-fact guard; the user's own facts and CTA targets are kept", async () => {
  const { scrubRevisionFacts } = await import("../src/section-generation.mjs");
  const reply = {
    sections: [
      {
        id: "hero",
        kind: "hero",
        fields: {
          title: "Corner Cafe",
          body: "Fresh coffee & pastries",
          ctaLabel: "Visit",
          ctaTarget: "contact",
        },
      },
      { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
      {
        id: "contact",
        kind: "contact",
        fields: {
          title: "Find us",
          body: "742 Evergreen Terrace, Springfield. Call (555) 010-4477.",
        },
      },
    ],
  };
  const messages = sectionMessages("Corner Cafe, a coffee shop. Phone 212-555-0199.");
  const r = await generateSections(
    aiReturning(JSON.stringify(reply)),
    MODELS.qwen,
    messages,
    "rev-f",
  );
  const contact = r.revision.sections.find((s) => s.id === "contact").fields.body;
  assert.doesNotMatch(contact, /Evergreen/);
  assert.doesNotMatch(contact, /010-4477/);
  assert.match(contact, /add yours/);
  assert.ok(r.facts && r.facts.addresses + r.facts.contact >= 1);
  const hero = r.revision.sections.find((s) => s.id === "hero").fields;
  assert.equal(hero.body, "Fresh coffee & pastries");
  assert.equal(hero.ctaTarget, "contact");
  // The user's own number survives.
  const own = scrubRevisionFacts(
    {
      id: "r",
      sectionContractVersion: 1,
      sections: [
        { id: "c", kind: "contact", fields: { title: "Call", body: "Call 212-555-0199" } },
      ],
    },
    "Phone 212-555-0199.",
  );
  assert.equal(own.revision.sections[0].fields.body, "Call 212-555-0199");
  // Clean copy reports nothing.
  const clean = await generateSections(
    aiReturning(JSON.stringify(sections)),
    MODELS.qwen,
    sectionMessages("Corner Cafe at 1 Main St"),
    "rev-c",
  );
  assert.equal(clean.facts, undefined);
});

test("facts split across fields are each scrubbed (LW119 ChatGPT, Dec 15)", async () => {
  const { scrubFieldFacts } = await import("../src/section-generation.mjs");
  const source = "Corner Cafe. Phone 212-555-0199.";
  assert.deepEqual(
    scrubFieldFacts({ title: "742 Evergreen Terrace", body: "Springfield, IL 62704" }, source),
    { title: "Address: add yours", body: "Address: add yours" },
  );
  assert.deepEqual(
    scrubFieldFacts({ title: "Open Monday to Friday", body: "7am to 6pm" }, source),
    { title: "Hours: add yours", body: "Hours: add yours" },
  );
  // The user's own number in another format stays.
  assert.deepEqual(scrubFieldFacts({ body: "Call (212) 555-0199" }, source), {
    body: "Call (212) 555-0199",
  });
});
