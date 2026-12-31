import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("business name is placeholder-only, not a hardcoded value", () => {
  const match = html.match(/<input id="title"[^>]*\/>/);
  assert.ok(match, "title input exists");
  assert.match(match[0], /placeholder="Sunday Studio"/);
  assert.doesNotMatch(match[0], /\bvalue=/);
});

test("empty business name submits as empty, never Sunday Studio", () => {
  // businessName() in public/app.js returns $("title").value.trim();
  // with no value attribute the field starts empty.
  const match = html.match(/<input id="title"[^>]*\/>/);
  const value = match[0].match(/\bvalue="([^"]*)"/)?.[1] ?? "";
  assert.equal(value.trim(), "");
});
