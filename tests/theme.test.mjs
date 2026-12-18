import assert from "node:assert/strict";
import test from "node:test";
import {
  alternateBackground,
  applyTheme,
  compileTheme,
  contrastRatio,
  PRESETS,
  validatePalette,
} from "../src/theme.mjs";

const base = PRESETS.editorial;
test("normalizes color tokens in fixed order regardless of input order", () => {
  const reverse = Object.fromEntries(
    Object.entries(base)
      .reverse()
      .map(([k, v]) => [k, v.toUpperCase()]),
  );
  assert.deepEqual(compileTheme(reverse), compileTheme(base));
});
test("rejects missing, extra, inherited, accessor and malformed/injection tokens", () => {
  for (const value of [
    null,
    [],
    { ...base, extra: "#123456" },
    { primary: "#123456" },
    Object.create(base),
    { ...base, primary: "#123456; color:red" },
    { ...base, text: "url(https://example.invalid)" },
    { ...base, accent: "#abc" },
    { ...base, background: "#ffffff\n" },
    {
      ...base,
      get text() {
        throw Error("getter invoked");
      },
    },
  ]) {
    assert.throws(() => validatePalette(value), /Invalid/);
  }
});
test("WCAG contrast endpoints and low-contrast warning", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#ffffff"), 1);
  const theme = compileTheme({ ...base, text: base.background });
  assert.equal(theme.checks.find((c) => c.pair === "body-text").passes, false);
});
test("derived on-color text achieves AA contrast for all presets and gray ramp", () => {
  for (const palette of Object.values(PRESETS)) {
    const result = compileTheme(palette);
    assert.ok(result.checks.filter((c) => c.pair.endsWith("-text")).every((c) => c.passes));
  }
  for (let i = 0; i < 256; i++) {
    const color = "#" + i.toString(16).padStart(2, "0").repeat(3);
    const result = compileTheme({ ...base, primary: color, accent: color });
    assert.ok(
      result.checks
        .filter((c) => c.pair === "primary-text" || c.pair === "accent-text")
        .every((c) => c.passes),
    );
  }
});
test("CSS uses only fixed semantic declarations and normalized values", () => {
  const css = compileTheme(base).css;
  assert.match(css, /^\[data-liveward-theme="1"\] \{/);
  assert.equal(css.match(/--lw-/g).length, 6);
  assert.doesNotMatch(css, /url\(|@import|<|>/);
});
test("unsupported revisions fail closed without converting legacy HTML", () => {
  for (const revision of [
    null,
    {},
    { themeContractVersion: 0, html: "<h1>Legacy</h1>" },
    { themeContractVersion: "1" },
  ]) {
    assert.throws(() => applyTheme(revision, base), /Unsupported/);
  }
});
test("theme changes preserve HTML, image URLs, content and other metadata", () => {
  const original = Object.freeze({
    themeContractVersion: 1,
    html: '<main><img src="data:image/png;base64,AA=="><h1>Test</h1></main>',
    layout: "grid",
    id: "fixture",
    palette: base,
  });
  const edited = applyTheme(original, PRESETS.midnight);
  assert.equal(edited.html, original.html);
  assert.equal(edited.layout, original.layout);
  assert.equal(edited.id, original.id);
  assert.deepEqual(original.palette, base);
  assert.notDeepEqual(edited.palette, original.palette);
});
test("reset restores exact theme bytes and repeated application is deterministic", () => {
  const original = applyTheme({ themeContractVersion: 1, html: "<main>Fixture</main>" }, base);
  const changed = applyTheme(original, PRESETS.coastal);
  assert.deepEqual(applyTheme(changed, base), original);
  assert.deepEqual(applyTheme(changed, PRESETS.coastal), changed);
});
test("applyTheme blocks failing contrast, including the R8 white-on-near-white repro", () => {
  const revision = { themeContractVersion: 1, html: "<h1>x</h1>" };
  const r8 = { primary: "#ffffff", background: "#ffffff", text: "#fefefe", accent: "#ffffff" };
  assert.throws(
    () => applyTheme(revision, r8),
    /Insufficient contrast: .*body-text 1\.0\d:1 < 4\.5:1/,
  );
  // Warn band (3.0-4.49:1) also blocks until warn-but-apply is decided.
  assert.throws(
    () => applyTheme(revision, { ...base, text: "#777777", background: "#ffffff" }),
    /body-text/,
  );
});
test("applyTheme returns frozen contrast checks with the revision", () => {
  const edited = applyTheme({ themeContractVersion: 1, html: "<main>x</main>" }, base);
  assert.equal(edited.themeChecks.length, 8);
  assert.ok(edited.themeChecks.every((c) => c.passes));
  assert.ok(Object.isFrozen(edited.themeChecks) && Object.isFrozen(edited.palette));
});
test("every preset passes all eight contrast checks", () => {
  for (const palette of Object.values(PRESETS)) {
    assert.deepEqual(
      compileTheme(palette).checks.map((c) => [c.pair, c.passes]),
      [
        ["body-text", true],
        ["primary-text", true],
        ["accent-text", true],
        ["primary-on-background", true],
        ["accent-on-background", true],
        ["body-text-on-alt", true],
        ["primary-on-alt", true],
        ["accent-on-alt", true],
      ],
    );
  }
});
test("contrast boundaries around 4.5:1 and 3:1", () => {
  assert.ok(contrastRatio("#777777", "#ffffff") < 4.5);
  assert.ok(contrastRatio("#767676", "#ffffff") >= 4.5);
  const pass = compileTheme({ ...base, background: "#ffffff", text: "#767676" });
  const fail = compileTheme({ ...base, background: "#ffffff", text: "#777777" });
  assert.equal(pass.checks.find((c) => c.pair === "body-text").passes, true);
  assert.equal(fail.checks.find((c) => c.pair === "body-text").passes, false);
  // #949494 on white is about 3.03:1 and #959595 about 2.99:1.
  const accent = (color) =>
    compileTheme({
      ...base,
      background: "#ffffff",
      text: "#000000",
      primary: "#000000",
      accent: color,
    }).checks.find((c) => c.pair === "accent-on-background");
  assert.equal(accent("#949494").passes, true);
  assert.equal(accent("#959595").passes, false);
});
test("symbol keys are rejected", () => {
  assert.throws(() => validatePalette({ ...base, [Symbol("x")]: "#000000" }), /Invalid palette/);
});

test("alternating section backgrounds must pass the renderer role checks before commit", () => {
  const palette = { primary: "#767676", background: "#ffffff", text: "#000000", accent: "#333333" };
  assert.equal(alternateBackground(palette.primary, palette.background), "#f7f7f7");
  const result = compileTheme(palette);
  assert.ok(result.checks.slice(0, 5).every((check) => check.passes));
  assert.equal(result.checks.find((check) => check.pair === "primary-on-alt").passes, false);
  assert.throws(() => applyTheme({ themeContractVersion: 1 }, palette), /primary-on-alt/);
  assert.equal(result.css.match(/--lw-/g).length, 6); // Renderer owns tint output.
  assert.doesNotMatch(result.css, /--lw-alt/);
  assert.throws(() => alternateBackground("transparent", "#ffffff"), /Invalid color/);
});
