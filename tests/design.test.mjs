import test from "node:test";
import assert from "node:assert/strict";
import { ART, illustration, embedArtwork, previewDocument, CONTENT_CSP } from "../public/design.js";
import { chooseModel, generationMessages } from "../src/generation.mjs";
test("all artwork is self-contained SVG without scripts or remote fetches", () => {
  for (const kind of Object.keys(ART)) {
    const url = illustration(kind);
    assert.match(url, /^data:image\/svg\+xml,/);
    const svg = decodeURIComponent(url.split(",")[1]);
    assert.doesNotMatch(svg, /<script|href=|foreignObject/i);
  }
});
test("unknown artwork and model rejected", () => {
  assert.throws(() => illustration("constructor"));
  assert.equal(chooseModel("constructor"), null);
  assert.equal(chooseModel("arbitrary"), null);
});
test("preview preserves standards mode and applies policy before content", () => {
  const x = previewDocument(
    '<!doctype html><html lang="en"><head><style>body{color:red}</style></head><body>Hello</body></html>',
  );
  assert.ok(x.startsWith("<!doctype html>"));
  assert.ok(x.indexOf("Content-Security-Policy") < x.indexOf("<style>"));
  assert.match(x, /img-src data:/);
  assert.match(x, /script-src 'none'/);
});
test("preview rejects fragments until document complete", () => {
  assert.doesNotMatch(previewDocument("<img src=x>"), /src=x/);
});
test("asset substitution leaves other strings unchanged", () => {
  assert.equal(embedArtwork("hello"), "hello");
  assert.match(embedArtwork("liveward-asset:abstract"), /^data:image/);
});
test("shared policy blocks external connections and forms", () => {
  assert.match(CONTENT_CSP, /connect-src 'none'/);
  assert.match(CONTENT_CSP, /form-action 'none'/);
});
test("design brief includes responsive and accessibility guidance", () => {
  const m = generationMessages("Restaurant");
  assert.match(m[0].content, /responsive/i);
  assert.match(m[0].content, /contrast/i);
  assert.equal(m[1].content, "Restaurant");
});
test("preview keeps link clicks inside the sandboxed frame", async () => {
  const { previewLinks } = await import("../public/design.js");
  const x = previewDocument(
    '<!doctype html><html><head></head><body><nav><a href="#about" class="n">About</a>' +
      "<a href='menu.html' target=_top>Menu</a><a href=https://example.org/>Ext</a>" +
      '<a href="tel:+1">Call</a><a name="x">anchor</a><abbr href="#no">a</abbr></nav></body></html>',
  );
  assert.match(x, /<a href="about:srcdoc#about" class="n">/);
  assert.match(x, /<a href='menu.html' target="_blank">/);
  assert.doesNotMatch(x, /_top/);
  assert.match(x, /<a href=https:\/\/example.org\/ target="_blank">/);
  assert.match(x, /<a href="tel:\+1" target="_blank">/);
  assert.match(x, /<a name="x">/);
  assert.match(x, /<abbr href="#no">/);
  assert.equal(previewLinks('<a href="#a&quot;b">'), '<a href="about:srcdoc#a&quot;b">');
  assert.equal(previewLinks('<a title="x>y" href="#s">'), '<a title="x>y" href="about:srcdoc#s">');
  // Fragment links lose any target, including named ones, so they scroll in place.
  assert.equal(previewLinks('<a href="#about" target="_blank">'), '<a href="about:srcdoc#about">');
  assert.equal(previewLinks("<A HREF='#a' TARGET=main>"), '<a href="about:srcdoc#a">');
  // Attribute-like text inside other values is not mistaken for href/target.
  assert.equal(
    previewLinks('<a title=" href=#x target=_top" href="page.html">'),
    '<a title=" href=#x target=_top" href="page.html" target="_blank">',
  );
  assert.equal(previewLinks('<a title="href=#x">'), '<a title="href=#x">');
});
