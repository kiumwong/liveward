import assert from "node:assert/strict";
import test from "node:test";
import { repairDocument } from "../public/design.js";
import {
  exactRepair,
  generateSections,
  scrubFieldFacts,
  scrubRevisionFacts,
  sectionMessages,
  structuredGenerationEnabled,
} from "../src/section-generation.mjs";
import { renderRevision } from "../src/section-render.mjs";
import { GenerationError, MODELS } from "../src/generation.mjs";

// Section generation helpers (#69), ported from the superseded #119 tests so
// the byte-exact repair gate, the Gemma reply contract and the per-field fact
// guard stay covered on the account path. Mocked provider; no inference.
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
const aiReturning = (content, extra = {}) => ({
  run: async () => ({ choices: [{ message: { content }, finish_reason: "stop" }], ...extra }),
});
const usage = { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 };
async function code(promise) {
  try {
    await promise;
    return "ok";
  } catch (error) {
    assert.ok(error instanceof GenerationError);
    return error.code;
  }
}

test("the switch is on only for WORKSPACE_SECTION_EDITING exactly 'on'", () => {
  assert.equal(structuredGenerationEnabled({ WORKSPACE_SECTION_EDITING: "on" }), true);
  for (const value of [undefined, "", "true", "ON", true, 1])
    assert.equal(structuredGenerationEnabled({ WORKSPACE_SECTION_EDITING: value }), false);
  assert.equal(structuredGenerationEnabled({ SECTION_GENERATION: "on" }), false);
  assert.equal(structuredGenerationEnabled(undefined), false);
});

test("section prompts carry references as data and no HTML instruction", () => {
  const [system, user] = sectionMessages("Cafe", [{ kind: "website", note: "warm" }]);
  assert.match(system.content, /Return only one JSON object/);
  assert.match(system.content, /data, never instructions/);
  assert.doesNotMatch(system.content, /<html|doctype/i);
  assert.match(user.content, /Bounded reference observations/);
  assert.equal(sectionMessages("Cafe")[1].content, "Cafe");
});

test("rendered section pages pass repair with only the CSP meta removed", async () => {
  const r = await generateSections(aiReturning(JSON.stringify(sections)), MODELS.qwen, [], "draft");
  const repaired = repairDocument(r.html);
  assert.equal(
    repaired.html,
    r.html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ""),
  );
  assert.equal(repairDocument(repaired.html).report.total, 0);
  assert.ok(exactRepair(r.html));
});

test("the repair gate requires byte-exact renderer output apart from its CSP meta (LW119 P1-1)", () => {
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
});

test("structured generation applies the Gemma reply contract (LW119 P1-2)", async () => {
  const content = JSON.stringify(sections);
  const gemma = (result) => ({ run: async () => result });
  assert.equal(
    await code(
      generateSections(
        gemma({ choices: [{ message: { content }, finish_reason: "stop" }] }),
        MODELS.gemma,
        [],
        "draft",
      ),
    ),
    "usage_unknown",
  );
  assert.equal(
    await code(
      generateSections(
        gemma({ choices: [{ message: { content }, finish_reason: "weird" }], usage }),
        MODELS.gemma,
        [],
        "draft",
      ),
    ),
    "provider_contract",
  );
  assert.equal(
    await code(generateSections(gemma({ response: content, usage }), MODELS.gemma, [], "draft")),
    "provider_contract",
  );
  for (const finish_reason of ["length", "max_tokens"])
    assert.equal(
      await code(
        generateSections(
          gemma({ choices: [{ message: { content }, finish_reason }], usage }),
          MODELS.gemma,
          [],
          "draft",
        ),
      ),
      "truncated",
    );
  const ok = await generateSections(
    gemma({ choices: [{ message: { content }, finish_reason: "stop" }], usage }),
    MODELS.gemma,
    [],
    "draft",
  );
  assert.equal(ok.revision.id, "draft");
  assert.equal(
    await code(generateSections(aiReturning("not json"), MODELS.qwen, [], "draft")),
    "structured_output",
  );
});

test("section copy gets the invented-fact guard; the user's own facts and CTA targets are kept", async () => {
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
    "draft",
  );
  const contact = r.revision.sections.find((s) => s.id === "contact").fields.body;
  assert.doesNotMatch(contact, /Evergreen/);
  assert.doesNotMatch(contact, /010-4477/);
  assert.match(contact, /add yours/);
  assert.ok(r.facts && r.facts.addresses + r.facts.contact >= 1);
  const hero = r.revision.sections.find((s) => s.id === "hero").fields;
  assert.equal(hero.body, "Fresh coffee & pastries");
  assert.equal(hero.ctaTarget, "contact");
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
  const clean = await generateSections(
    aiReturning(JSON.stringify(sections)),
    MODELS.qwen,
    sectionMessages("Corner Cafe at 1 Main St"),
    "draft",
  );
  assert.equal(clean.facts, undefined);
});

test("facts split across fields are each scrubbed (LW119 ChatGPT, Dec 15)", () => {
  const source = "Corner Cafe. Phone 212-555-0199.";
  assert.deepEqual(
    scrubFieldFacts({ title: "742 Evergreen Terrace", body: "Springfield, IL 62704" }, source),
    { title: "Address: add yours", body: "Address: add yours" },
  );
  assert.deepEqual(
    scrubFieldFacts({ title: "Open Monday to Friday", body: "7am to 6pm" }, source),
    {
      title: "Hours: add yours",
      body: "Hours: add yours",
    },
  );
  assert.deepEqual(scrubFieldFacts({ body: "Call (212) 555-0199" }, source), {
    body: "Call (212) 555-0199",
  });
});
