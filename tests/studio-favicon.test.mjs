import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const asset = (name) => readFileSync(new URL("../public/" + name, import.meta.url), "utf8");
const names = ["index.html", "sign-in.html", "privacy.html", "ops.html"];

test("Liveward first-party pages share one inline tab icon", () => {
  const icons = names.map((name) => {
    const head = asset(name).match(/<head>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, name);
    const found = head.match(/<link\b[^>]*\brel="icon"[^>]*>/gi);
    assert.equal(found?.length, 1, name);
    return found[0].replace(/\s+/g, " ").trim();
  });
  assert.ok(
    icons[0].includes('href="data:image/svg+xml,'),
    "inline SVG data URI, no extra request",
  );
  for (const icon of icons.slice(1)) assert.equal(icon, icons[0]);
});
