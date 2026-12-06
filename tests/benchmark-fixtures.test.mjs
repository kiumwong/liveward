import test from "node:test";
import assert from "node:assert/strict";
import { FIXTURES, fixtureById } from "../scripts/benchmark/fixtures.mjs";
import { MAX_DOCUMENT_BYTES } from "../scripts/benchmark/manifest.mjs";

test("every fixture declares an expected finding and stays in bounds", () => {
  const ids = new Set();
  for (const fixture of FIXTURES) {
    assert.equal(ids.has(fixture.id), false, `duplicate fixture ${fixture.id}`);
    ids.add(fixture.id);
    assert.ok(Object.keys(fixture.expected).length >= 1, `${fixture.id} declares no finding`);
    assert.ok(Buffer.byteLength(fixture.html, "utf8") <= MAX_DOCUMENT_BYTES);
    // Fixtures are repaired-HTML shaped: no scripts, iframes, external
    // resources or navigation for the harness to trip over.
    assert.doesNotMatch(fixture.html, /<script|<iframe|http-equiv="refresh"/i);
    assert.doesNotMatch(fixture.html, /src="https?:|href="https?:/i);
    for (const status of Object.values(fixture.expected)) {
      assert.ok(["pass", "fail", "unknown"].includes(status));
    }
  }
  assert.equal(fixtureById("clean").id, "clean");
  assert.equal(fixtureById("missing"), null);
});

test("the clean fixture expects a pass on every check", () => {
  const clean = fixtureById("clean");
  assert.deepEqual(clean.expected, {
    overflow: "pass",
    images: "pass",
    names: "pass",
    h1: "pass",
    contrast: "pass",
    targets: "pass",
  });
  assert.match(clean.html, /<h1>Kinu<\/h1>/);
  assert.match(clean.html, /alt="Kinu dining room"/);
});

test("each failure fixture targets exactly one check", () => {
  const single = [
    "overflow",
    "broken-image",
    "missing-alt",
    "unnamed-control",
    "low-contrast",
    "small-target",
    "multi-h1",
    "console-error",
  ];
  for (const id of single) {
    const fixture = fixtureById(id);
    assert.ok(fixture, `fixture ${id} exists`);
    assert.equal(Object.keys(fixture.expected).length, 1, `${id} targets one check`);
  }
  assert.equal(fixtureById("console-error").expected.console, "fail");
});
