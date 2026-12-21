import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const asset = (name) => readFileSync(new URL("../public/" + name, import.meta.url), "utf8");
const names = ["index.html", "sign-in.html", "privacy.html", "ops.html"];

test("Liveward first-party pages share one same-origin tab icon", () => {
  for (const name of names) {
    const head = asset(name).match(/<head>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, name);
    const icons = head.match(/<link\b[^>]*\brel="icon"[^>]*>/gi);
    assert.deepEqual(icons, ['<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'], name);
  }
});

test("Studio tab icon uses the existing square brand mark", () => {
  const icon = asset("favicon.svg");
  const headerMark = asset("index.html").match(
    /<button id="homeButton"[^>]*>\s*<svg[^>]*>([\s\S]*?)<\/svg>/,
  )?.[1];
  assert.ok(headerMark, "existing Studio brand mark");
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 36 36">/);
  const normalize = (text) => text.replace(/\s+/g, " ").trim();
  const art = icon.match(/<svg[^>]*>([\s\S]*?)<\/svg>/)?.[1];
  assert.ok(art);
  assert.equal(normalize(art), normalize(headerMark));
});
