import test from "node:test";
import assert from "node:assert/strict";
import {
  MIN_DISTINCTIVE_CHROMA,
  normalizeHex,
  hexChroma,
  distinctiveColors,
  extractOutputColors,
  checkReferencePalette,
  checkReferenceMatch,
  referencePalettePrompt,
} from "../src/reference-match.mjs";
import { generationMessages, MODELS } from "../src/generation.mjs";

// The three measured references (2026-12-06 measurement): raw palettes as
// the reference analyzer recorded them, and the incorporation verdicts the
// check must reproduce (Sweetgreen full, Kinfolk partial, Glossier miss).
const SWEETGREEN = [
  "#f4f3e7",
  "#0e150e",
  "#d8e5d6",
  "#a72700",
  "#b2b2b2",
  "#00473c",
  "#484d48",
  "#e6ff55",
];
const KINFOLK = [
  "#dbded5",
  "#fcfcfc",
  "#fff",
  "#f4f4f4",
  "#ecf0fa",
  "#c6f7cd",
  "#ebffed",
  "#deebfa",
];
const GLOSSIER = ["#0600ff", "#ffffff", "#fbd1da", "#000000", "#fff"];
const evidence = (colors) => [
  {
    schemaVersion: 1,
    kind: "website",
    source: "https://example.com/",
    digest: "a".repeat(64),
    observations: { colors },
  },
];
const doc = (css, body = "") =>
  "<!doctype html><html><head><style>" + css + "</style></head><body>" + body + "</body></html>";
const sweetgreenCss =
  ":root{--color-bg:#f4f3e7;--color-text:#0e150e;--color-accent:#a72700;--color-sage:#d8e5d6;--color-teal:#00473c;--color-lime:#e6ff55;--color-gray:#484d48;--color-muted:#b2b2b2;}" +
  "body{background:var(--color-bg);color:var(--color-teal);border-color:var(--color-sage);outline-color:var(--color-accent);box-shadow:0 0 1rem var(--color-lime);}";
const kinfolkCss =
  ":root{--color-bg:#f9f7f2;--color-surface:#ffffff;--color-ink:#1a1a1a;--color-muted:#666666;--color-accent:#3e4a3d;--color-border:#e8e4de;}";
const glossierCss =
  ":root{--color-bg:#FDFBF9;--color-text:#2D3436;--color-accent:#7C9082;--color-muted:#E8D5C4;--color-white:#FFFFFF;--color-black:#000000;}";

test("hex normalization expands 3-digit and lowercases", () => {
  assert.equal(normalizeHex("#abc"), "#aabbcc");
  assert.equal(normalizeHex("#ABCDEF"), "#abcdef");
  assert.equal(normalizeHex("#0600ff"), "#0600ff");
  assert.equal(normalizeHex("0600ff"), null);
  assert.equal(normalizeHex("#0600ff00"), null);
  assert.equal(normalizeHex("#xyz"), null);
  assert.equal(normalizeHex(null), null);
});

test("chroma separates tinted colors from black, white and grey", () => {
  assert.equal(hexChroma("#ffffff"), 0);
  assert.equal(hexChroma("#000000"), 0);
  assert.equal(hexChroma("#b2b2b2"), 0);
  assert.equal(hexChroma("#484d48"), 5);
  assert.equal(hexChroma("#0e150e"), 7);
  assert.equal(hexChroma("#dbded5"), 9);
  assert.equal(hexChroma("#f4f3e7"), 13);
  assert.equal(hexChroma("#0600ff"), 255);
  assert.equal(MIN_DISTINCTIVE_CHROMA, 12);
});

test("distinctive colors match the measured references", () => {
  assert.deepEqual(distinctiveColors(SWEETGREEN), [
    "#f4f3e7",
    "#d8e5d6",
    "#a72700",
    "#00473c",
    "#e6ff55",
  ]);
  assert.deepEqual(distinctiveColors(KINFOLK), ["#ecf0fa", "#c6f7cd", "#ebffed", "#deebfa"]);
  assert.deepEqual(distinctiveColors(GLOSSIER), ["#0600ff", "#fbd1da"]);
  // #fff and #ffffff are the same color; neither is distinctive.
  assert.deepEqual(distinctiveColors(["#fff", "#ffffff", "#000000"]), []);
  assert.deepEqual(distinctiveColors(["#ABC", "#aabbcc"]), ["#aabbcc"]);
  assert.deepEqual(distinctiveColors([]), []);
  assert.deepEqual(distinctiveColors(undefined), []);
});

test("output colors come from CSS only, not body copy", () => {
  const html = doc(
    ":root{--a:#0600FF;--b:#abc;} p{color:#fbd1da;background:var(--a);border-color:var(--b)}",
    '<p style="color:#123456">our #0600ff blue</p>',
  );
  assert.deepEqual(extractOutputColors(html).sort(), ["#0600ff", "#123456", "#aabbcc", "#fbd1da"]);
  // A hex mentioned in copy but never styled does not count.
  assert.deepEqual(extractOutputColors(doc("", "<p>#0600ff</p>")), []);
  assert.deepEqual(extractOutputColors(null), []);
});

test("output colors exclude comments, selectors, strings and unused variables", () => {
  const html = doc(
    [
      "/* #0600ff is only mentioned in a comment */",
      "#abc123{color:#ffffff}",
      ":root{--unused:#0600ff;--also-unused:#fbd1da}",
      'p{color:#123456;content:"#0600ff";font-family:"#fbd1da";background:url("#0600ff")}',
    ].join("\n"),
    '<p style="--inline-unused:#fbd1da;color:#fedcba">#0600ff</p>',
  );
  assert.deepEqual(extractOutputColors(html).sort(), ["#123456", "#fedcba", "#ffffff"]);
  const report = checkReferencePalette(html, GLOSSIER);
  assert.equal(report.evidence, "syntactic-css-only");
  assert.equal(report.passed, false);
  assert.deepEqual(report.present, []);
  assert.deepEqual(report.missing, ["#0600ff", "#fbd1da"]);
});

test("used custom properties count transitively, unused fallbacks do not", () => {
  const html = doc(
    ":root{--brand:#0600ff;--alias:var(--brand);--unused:#abcdef;--defined:#123456}" +
      "p{color:var(--alias);background:var(--missing,#fbd1da);border-color:var(--defined,#abcdef)}",
  );
  assert.deepEqual(extractOutputColors(html).sort(), ["#0600ff", "#123456", "#fbd1da"]);
});

test("only color-bearing declarations count as syntactic palette evidence", () => {
  const html = doc(
    [
      "@supports (color:#0600ff){p{color:#123456}}",
      "@media (min-width:1px){#fbd1da{border:1px solid #abcdef}}",
      ":root{--brand:#0600ff}",
      "p{content:var(--brand);animation-name:#fbd1da;background-image:linear-gradient(#fedcba,#ffffff)}",
    ].join("\n"),
  );
  assert.deepEqual(extractOutputColors(html).sort(), ["#123456", "#abcdef", "#fedcba", "#ffffff"]);
});

test("deeply nested CSS does not break the report", () => {
  const nested = "@media (min-width:1px){".repeat(200) + "p{color:#0600ff}" + "}".repeat(200);
  assert.doesNotThrow(() => extractOutputColors(doc(nested)));
});

test("palette check reproduces the measured verdicts", () => {
  const sweetgreen = checkReferencePalette(doc(sweetgreenCss), SWEETGREEN);
  assert.equal(sweetgreen.checked, true);
  assert.equal(sweetgreen.passed, true);
  assert.deepEqual(sweetgreen.missing, []);
  assert.equal(sweetgreen.present.length, 5);

  const kinfolk = checkReferencePalette(doc(kinfolkCss), KINFOLK);
  assert.equal(kinfolk.checked, true);
  assert.equal(kinfolk.passed, false);
  assert.deepEqual(kinfolk.missing, ["#ecf0fa", "#c6f7cd", "#ebffed", "#deebfa"]);
  assert.deepEqual(kinfolk.present, []);

  const glossier = checkReferencePalette(doc(glossierCss), GLOSSIER);
  assert.equal(glossier.checked, true);
  assert.equal(glossier.passed, false);
  assert.deepEqual(glossier.missing, ["#0600ff", "#fbd1da"]);

  // Partial use still fails: the bar is all distinctive colors, because
  // the measured failure mode is wholesale substitution, not a near miss.
  const partial = checkReferencePalette(doc(":root{--a:#0600ff;}body{color:var(--a)}"), GLOSSIER);
  assert.equal(partial.passed, false);
  assert.deepEqual(partial.present, ["#0600ff"]);
  assert.deepEqual(partial.missing, ["#fbd1da"]);
});

test("palette check is a no-op without distinctive colors", () => {
  const neutral = checkReferencePalette(doc(sweetgreenCss), ["#ffffff", "#000000", "#888888"]);
  assert.equal(neutral.checked, false);
  assert.equal(neutral.passed, true);
  assert.equal(neutral.evidence, "syntactic-css-only");
  assert.equal(neutral.reason, "no-distinctive-colors");
  const empty = checkReferencePalette(doc(sweetgreenCss), []);
  assert.equal(empty.checked, false);
  assert.equal(empty.reason, "no-distinctive-colors");
});

test("match check uses the primary reference only", () => {
  const refs = [...evidence(GLOSSIER), ...evidence(SWEETGREEN)];
  const report = checkReferenceMatch(doc(glossierCss), refs);
  assert.equal(report.kind, "palette");
  assert.equal(report.checked, true);
  assert.equal(report.passed, false);
  // The supporting reference's colors are not required, even though the
  // output happens to contain some of them.
  assert.deepEqual(report.missing, ["#0600ff", "#fbd1da"]);

  const none = checkReferenceMatch(doc(glossierCss), []);
  assert.equal(none.checked, false);
  assert.equal(none.evidence, "syntactic-css-only");
  assert.equal(none.reason, "no-references");
  assert.equal(none.passed, true);
});

test("prompt companion names the exact hexes, and only when they exist", () => {
  assert.equal(
    referencePalettePrompt(GLOSSIER),
    "Use these exact reference colors as your CSS variables: #0600ff, #fbd1da. Do not substitute your own palette for these colors.",
  );
  assert.equal(referencePalettePrompt(["#ffffff", "#000000"]), "");
  assert.equal(referencePalettePrompt([]), "");
});

test("generation prompt names the exact reference hexes by name", () => {
  const messages = generationMessages("A beauty brand site", null, MODELS.qwen, [
    {
      priority: "primary",
      kind: "website",
      observations: { colors: GLOSSIER },
      usage: "original-design-only",
    },
  ]);
  assert.match(messages[1].content, /Bounded reference observations/);
  assert.match(messages[1].content, /#0600ff, #fbd1da/);
  assert.match(messages[1].content, /Do not substitute your own palette/);
});

test("generation prompt is unchanged without distinctive reference colors", () => {
  const plain = generationMessages("A beauty brand site", null, MODELS.qwen, [
    {
      priority: "primary",
      kind: "website",
      observations: { colors: ["#ffffff", "#000000"] },
      usage: "original-design-only",
    },
  ]);
  assert.doesNotMatch(plain[1].content, /exact reference colors/);
  assert.doesNotMatch(plain[1].content, /Do not substitute/);
});
