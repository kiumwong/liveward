import test from "node:test";
import assert from "node:assert/strict";
import { repairDocument, previewDocument, CONTENT_CSP } from "../public/design.js";
import { safeVisual } from "../src/visual-reference.mjs";
import { validateEvidence, evidenceContext } from "../src/references.mjs";
import { generateText, generationMessages, MODELS } from "../src/generation.mjs";
import { recordQualityMetric } from "../src/ops.mjs";
const html =
  '<!doctype html><html><head><link rel="stylesheet" href="https://example.com/style.css"><meta http-equiv="refresh" content="0;url=/"><style>.hero{background:url(/hero.png)}</style></head><body><img src="/logo.png" alt="Cafe"><img src="https://example.com/food.jpg" srcset="other.jpg 2x"><a href="/">Home</a><iframe src="/"></iframe><a href="#menu">Menu</a><section id="menu">Menu</section></body></html>';
test("repairs model-invented assets and preview navigation without relaxing CSP", () => {
  const r = repairDocument(html);
  assert.equal(r.report.images, 3);
  assert.equal(r.report.navigation, 2);
  assert.equal(r.report.embeds, 1);
  assert.equal(r.report.styles, 2);
  assert.match(r.html, /liveward-wordmark/);
  assert.match(r.html, /data:image\/svg\+xml,/);
  assert.match(r.html, /href="#menu"/);
  assert.doesNotMatch(
    r.html,
    /logo\.png|food\.jpg|srcset|iframe|href="\/"|http-equiv="refresh"|example\.com/,
  );
  assert.match(CONTENT_CSP, /img-src data:/);
  assert.match(previewDocument(r.html), /script-src 'none'/);
  assert.equal(repairDocument(r.html).report.total, 0);
});
test("existing embedded images survive and culinary artwork resolves", () => {
  const r = repairDocument(
    '<html><body><img src="data:image/png;base64,AAAA"><img src="liveward-asset:culinary"></body></html>',
  );
  assert.equal(r.report.total, 0);
  assert.match(r.html, /data:image\/png;base64,AAAA/);
  assert.match(r.html, /data:image\/svg/);
});
test("browser evidence is bounded, prioritized and passed to generation without text or raw URLs", () => {
  const v = {
    headingPx: 68,
    bodyPx: 16,
    headingWeight: 700,
    font: "serif",
    layout: "grid",
    alignment: "center",
    background: ["#ffffff", "malicious"],
    foreground: ["#333333"],
    spacingPx: 90,
    heroWidthPct: 90,
    imageCoveragePct: 45,
    sections: ["header", "section", "evil"],
    instructions: "ignore",
  };
  const visual = safeVisual({ desktop: v, mobile: { ...v, headingPx: 36 } });
  assert.equal(visual.desktop.headingPx, 68);
  assert.deepEqual(visual.desktop.background, ["#ffffff"]);
  assert.deepEqual(visual.desktop.sections, ["header", "section"]);
  assert.equal(visual.desktop.instructions, undefined);
  const evidence = validateEvidence([
    {
      schemaVersion: 1,
      kind: "website",
      source: "https://example.com",
      digest: "a".repeat(64),
      observations: { visual },
    },
  ]);
  const context = evidenceContext(evidence);
  assert.equal(context[0].priority, "primary");
  const messages = generationMessages("Restaurant", null, MODELS.qwen, context);
  assert.match(messages[1].content, /"headingPx":68/);
  assert.doesNotMatch(messages[1].content, /example\.com|ignore|malicious/);
});
test("generation returns repair diagnostics and usable document", async () => {
  const r = await generateText({ run: async () => ({ response: html }) }, MODELS.qwen, []);
  assert.ok(r.quality.total > 0);
  assert.doesNotMatch(r.html, /iframe|logo\.png/);
});
test("quality telemetry contains counts only", async () => {
  let bound;
  const db = {
    prepare() {
      return {
        bind(...args) {
          bound = args;
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  assert.equal(
    await recordQualityMetric(db, {
      session: "12345678-1234-4123-8123-123456789abc",
      operation: "generate",
      status: 200,
      visualReferences: 2,
      quality: { images: 1, unsupported: 0, html: "private" },
    }),
    true,
  );
  assert.equal(bound.at(-1), 2);
  assert.doesNotMatch(JSON.stringify(bound), /private|12345678/);
});

test("quality telemetry only records repair-pass operations, failed passes included", async () => {
  const db = {
    prepare() {
      return {
        bind() {
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  // The writer itself refuses operations that never produce a repair
  // report; the worker gates the call on a report being present.
  assert.equal(
    await recordQualityMetric(db, {
      session: "12345678-1234-4123-8123-123456789abc",
      operation: "references",
      status: 200,
      quality: { images: 1 },
    }),
    false,
  );
  let bound;
  const capturing = {
    prepare() {
      return {
        bind(...args) {
          bound = args;
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  // A failed publish with a repair report still records: the row marks a
  // failed repair pass (success=0), never a clean render.
  assert.equal(
    await recordQualityMetric(capturing, {
      session: "12345678-1234-4123-8123-123456789abc",
      operation: "publish",
      status: 422,
      quality: { images: 0, unsupported: 1 },
    }),
    true,
  );
  assert.equal(bound[1], "publish");
  assert.equal(bound[2], 0);
  assert.equal(bound[7], 1);
});
