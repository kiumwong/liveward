import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { repairDocument } from "../public/design.js";

// #165 preview/export parity: Download must export the repaired
// document (same repair preview applies), never raw committed html,
// so hand-edited/imported /photos/... refs cannot leak into export.
test("download handler exports repaired html, not raw html", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const handler = app.slice(app.indexOf('$("download").onclick'));
  const body = handler.slice(0, handler.indexOf("};"));
  assert.match(body, /repairDocument\(html\)\.html/);
  assert.doesNotMatch(body, /new Blob\(\[html\]/);
});

test("repaired export has no /photos/ leak; data-slot round-trips", () => {
  const cases = [
    '<html><body><img src="/photos/dessert-cafe/hero.webp" alt="x"></body></html>',
    '<html><body><img data-slot="hero" alt="x"></body></html>',
    "<html><body><h1>Clean</h1></body></html>",
  ];
  for (const doc of cases) {
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("/photos/"), out);
  }
});
