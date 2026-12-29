// #68/#263 regression: dirty-buffer Apply must render muted, not
// primary-green. Job's mounted journey (1440+390) found the dirty rule
// lost on specificity to `.palette-panel button.primary`, so styling
// contradicted the click-blocking guard. This contract test fails on
// the old selector and passes on the corrected one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// Specificity [ids, classes+attrs+pseudo-classes, elements].
function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) || []).length;
  const classes =
    (selector.match(/\.[\w-]+/g) || []).length +
    (selector.match(/\[[^\]]+\]/g) || []).length +
    (selector.match(/:(?!:)[\w-]+/g) || []).length;
  const elements = (selector.match(/(^|[\s>+~])([a-z][\w-]*)/gi) || []).length;
  return [ids, classes, elements];
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function ruleBody(selectorNeedle) {
  const start = css.indexOf(selectorNeedle);
  assert.notEqual(start, -1, `selector not found: ${selectorNeedle}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return {
    selector: css.slice(start, open).trim(),
    body: css.slice(open + 1, close),
  };
}

test("dirty Apply selector outranks primary button styling", () => {
  const dirty = ruleBody(".palette-host--dirty");
  const primary = ruleBody(".palette-panel button.primary");
  assert.ok(
    compare(specificity(dirty.selector), specificity(primary.selector)) > 0,
    `dirty ${specificity(dirty.selector)} must beat primary ${specificity(primary.selector)}`,
  );
});

test("dirty Apply declarations are the muted blocked treatment", () => {
  const dirty = ruleBody(".palette-host--dirty");
  assert.match(dirty.body, /background:\s*#e3eae4/);
  assert.match(dirty.body, /color:\s*var\(--palette-muted\)/);
  assert.match(dirty.body, /cursor:\s*not-allowed/);
});
