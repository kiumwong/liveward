import assert from "node:assert/strict";
import test from "node:test";
import {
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
