import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatQuotaReset } from "../public/lw-landing-create.mjs";
import { formatSavedAt } from "../public/workspace-mount.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("quota reset fallback never renders a raw timestamp (lane5 #81)", () => {
  const out = formatQuotaReset("2026-12-28T00:00:00.000Z", { timeZone: "Not/AZone" });
  assert.equal(out, "Resets at midnight UTC.");
  assert.doesNotMatch(out, /\d{4}-\d{2}-\d{2}/);
});

test("quota reset still shows the exact local time when Intl works", () => {
  const out = formatQuotaReset("2026-12-28T00:00:00.000Z", { timeZone: "America/New_York" });
  assert.match(out, /7:00 PM/);
  assert.match(out, /midnight UTC/);
});

test("saved-version labels are local, never ISO, and invalid dates are safe (lane5 #82)", () => {
  const out = formatSavedAt("2026-12-27T18:30:00.000Z", { timeZone: "America/New_York" });
  assert.match(out, /Dec 27, 2026/);
  assert.match(out, /1:30 PM/);
  assert.doesNotMatch(out, /T\d{2}:\d{2}.*Z/);
  assert.equal(formatSavedAt("not-a-date"), "");
  assert.equal(formatSavedAt(undefined), "");
  assert.doesNotMatch(read("public/workspace-mount.mjs"), /createdAt\)\.toISOString/);
});

test("health status announces failure only, not every load (lane5 #94)", () => {
  assert.doesNotMatch(read("public/index.html"), /id="health" role="status"/);
  const app = read("public/app.js");
  assert.match(app, /setAttribute\("role", "alert"\)[\s\S]{0,80}Cloud service unavailable/);
});
