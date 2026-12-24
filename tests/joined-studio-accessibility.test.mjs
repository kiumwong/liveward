import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

// Static CSS-contract checks. Computed browser geometry, keyboard traversal and
// real screen-reader acceptance are separate tests on the mounted Studio.
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const marker = "/* Joined Studio accessibility: preserve the inactive/legacy layout. */";
const [legacy, joined] = css.split(marker);
const scope = 'html[data-workspace-mount="on"]';
const rules = [...joined.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1]
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(",")
    .map((selector) => selector.trim()),
  body: match[2],
}));
const ruleFor = (selector) => {
  const found = rules.find((rule) => rule.selectors.includes(`${scope}${selector}`));
  assert.ok(found, `missing joined selector: ${selector}`);
  return found.body;
};
const color = (name) => {
  const match = legacy.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`));
  assert.ok(match, `missing color ${name}`);
  return match[1];
};
function luminance(hex) {
  const rgb = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("joined-only accessibility rules preserve inactive selectors and hidden controls", () => {
  assert.equal(css.split(marker).length, 2);
  assert.ok(rules.length > 0);
  for (const rule of rules) {
    assert.ok(
      rule.selectors.every((selector) => selector.startsWith(scope)),
      rule.selectors,
    );
  }
  assert.equal(color("--focus"), "#719a83");
  assert.match(legacy, /\[hidden\]\s*\{\s*display: none !important;/);
});

test("joined focus ring exceeds 3:1 against each light Studio surface", () => {
  const match = ruleFor("").match(/--focus:\s*(#[0-9a-f]{6});/);
  assert.ok(match);
  for (const surface of ["--bg", "--panel", "--panel-muted", "--accent-soft"]) {
    assert.ok(contrast(match[1], color(surface)) >= 3, surface);
  }
  // Prompt's explicit outline must override the old generic outline:none.
  assert.match(legacy, /\.chat-shell textarea\s*\{[^}]*outline: none;/s);
  const prompt = ruleFor(" .chat-shell textarea:focus-visible");
  assert.match(prompt, /outline: 2px solid var\(--focus\);/);
  assert.match(prompt, /outline-offset: 2px;/);
});

test("joined mobile buttons, account links, consent labels meet 44px CSS floor", () => {
  assert.match(joined, /@media \(max-width: 700px\), \(any-pointer: coarse\)/);
  for (const selector of [
    " button",
    " #landingGoogleSignIn",
    " #publicAccountSignIn",
    " #publicAccountPrivacy",
    " #publicAccountDeletion",
    " .reference-features label",
    " label:has(> #referenceConsent)",
    " label:has(> #photoRights)",
  ]) {
    const body = ruleFor(selector);
    assert.match(body, /min-width: 44px;/, selector);
    assert.match(body, /min-height: 44px;/, selector);
  }
  assert.match(ruleFor(" button"), /max-width: 100%;/);
  assert.match(ruleFor(" button"), /overflow-wrap: anywhere;/);
  for (const selector of [" #flow", " .tabs"]) {
    assert.match(ruleFor(selector), /flex-wrap: wrap;/);
  }
});

test("joined mobile text controls use 16px without shrinking existing prompt/editor heights", () => {
  for (const selector of [
    ' input:not([type="checkbox"]):not([type="radio"])',
    " select",
    ' #referenceList input:not([type="checkbox"]):not([type="radio"])',
  ]) {
    const body = ruleFor(selector);
    assert.match(body, /font-size: 16px;/, selector);
    assert.match(body, /min-height: 44px;/, selector);
  }
  for (const selector of [" textarea:not(#prompt)", " #code"]) {
    const body = ruleFor(selector);
    assert.match(body, /font-size: 16px;/);
    assert.doesNotMatch(body, /(?:min-)?height:/);
  }
  assert.match(legacy, /\.chat-shell textarea\s*\{[^}]*font-size: 17px;/s);
  assert.match(legacy, /\.chat-shell textarea\s*\{[^}]*min-height: 120px;/s);
  assert.match(legacy, /#code\s*\{[^}]*min-height: 600px;/s);
});

test("joined reduced-motion preference also disables the starter-card transition", () => {
  assert.match(joined, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(ruleFor(" .starter"), /transition: none;/);
  assert.match(legacy, /#workspaceMount \*::before,[\s\S]*?transition-duration: 0\.01ms/);
});
