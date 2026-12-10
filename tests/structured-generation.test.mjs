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
