// Template (starter) support proof for the creation contract (#228).
// For every landing starter: the brief the landing builds (starter prompt with the
// name substituted, exactly as lw-landing.mjs does) reaches the canonical prompt box
// unchanged through the real createCreationContract, selectedTemplate is echoed,
// and nothing is added, trimmed or reordered.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCreationContract } from "../public/join/studio-join.mjs";
import { LW_STARTERS } from "../public/lw-landing-data.mjs";

const landingSource = readFileSync(new URL("../public/lw-landing.mjs", import.meta.url), "utf8");

function rig() {
  const boxes = { prompt: { value: "" }, title: { value: "" } };
  for (const b of Object.values(boxes)) b.dispatchEvent = () => true;
  const doc = { getElementById: (id) => boxes[id] ?? null, defaultView: { Event: class {} } };
  const sent = [];
  const contract = createCreationContract({
    // The canonical flow reads the prompt box at send time.
    submit: async (kind) => {
      sent.push({ kind, prompt: boxes.prompt.value, title: boxes.title.value });
      return { status: "ok" };
    },
    quotaAdapter: { refresh: async () => ({ stale: false, known: true }), snapshot: null },
    appSeam: { getCurrentProjectId: () => "p1", getHtml: () => "<p>site</p>" },
    doc,
    identityHolder: { get: () => ({ accountRef: "a", epoch: 1 }) },
  });
  return { contract, sent };
}

test("the landing builds the brief exactly as the starter prompt with the name substituted", () => {
  assert.match(
    landingSource,
    /brief\.value = t\.prompt\.replace\("\{name\}", sn\.value\.trim\(\) \|\| "my business"\)/,
  );
});

test("every starter is non-empty, within the 4,000-character brief limit and fully substituted", () => {
  assert.equal(LW_STARTERS.length, 12);
  for (const [i, t] of LW_STARTERS.entries()) {
    for (const name of ["Rise & Crumb", "my business"]) {
      const brief = t.prompt.replace("{name}", name);
      assert.ok(brief.trim().length > 0, `starter ${i} empty`);
      assert.ok(brief.length <= 4000, `starter ${i} over limit`);
      assert.doesNotMatch(brief, /[{}]/, `starter ${i} has an unreplaced placeholder`);
    }
  }
});

test("the contract declares template support", () => {
  assert.equal(rig().contract.supportsSelectedTemplate, true);
});

test("each starter's exact brief reaches the canonical prompt box; template echoed; one send", async () => {
  for (const [i, t] of LW_STARTERS.entries()) {
    for (const name of ["Rise & Crumb", "my business"]) {
      const { contract, sent } = rig();
      const brief = t.prompt.replace("{name}", name);
      const r = await contract.submit({
        kind: "generate",
        prompt: brief,
        siteName: name === "my business" ? "" : name,
        selectedTemplate: i,
      });
      assert.equal(r.status, "completed", `starter ${i}`);
      assert.equal(r.selectedTemplate, i);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].kind, "generate");
      assert.equal(sent[0].prompt, brief.trim(), `starter ${i} text changed in transit`);
      assert.equal(sent[0].title, name === "my business" ? "" : name);
    }
  }
});

test("unsupported selections are still refused before anything is sent", async () => {
  for (const bad of [1.5, -2, "3", NaN]) {
    const { contract, sent } = rig();
    const r = await contract.submit({ prompt: "x", selectedTemplate: bad });
    assert.deepEqual([r.status, r.reason], ["blocked", "invalid_input"]);
    assert.equal(sent.length, 0);
  }
  const { contract, sent } = rig();
  const refs = await contract.submit({
    prompt: "x",
    selectedTemplate: 0,
    references: [{ url: "https://a.test" }],
  });
  assert.equal(refs.reason, "references_unsupported");
  assert.equal(sent.length, 0);
});

test("through the real landing create controller, every starter reaches the canonical prompt box unchanged and is handed off", async () => {
  const { createLandingCreateController } = await import("../public/lw-landing-create.mjs");
  for (const [i, t] of LW_STARTERS.entries()) {
    const { contract, sent } = rig();
    const brief = t.prompt.replace("{name}", "Rise & Crumb");
    let handoff = null;
    const controller = createLandingCreateController({
      creationContract: contract,
      getLandingState: () => ({
        brief,
        siteName: "Rise & Crumb",
        selectedTemplate: i,
        references: [],
      }),
      onHandoff: (h) => {
        handoff = h;
        return true;
      },
    });
    assert.notEqual(controller.templateSupported, false, `starter ${i} must not be gated off`);
    const r = await controller.create({ consent: true });
    assert.equal(r.status, "completed", `starter ${i}`);
    assert.equal(sent.length, 1, `starter ${i}: exactly one dispatch`);
    assert.equal(sent[0].prompt, brief.trim(), `starter ${i} text changed in transit`);
    assert.equal(handoff.selectedTemplate, i);
    assert.equal(handoff.alreadyApplied, true);
  }
});
