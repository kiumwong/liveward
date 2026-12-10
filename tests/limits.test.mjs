import assert from "node:assert/strict";
import test from "node:test";
import { attemptsWarning, limitNotice, nextResetLabel, LOW_ATTEMPTS } from "../public/limits.js";

const at = Date.UTC(2026, 11, 10, 17, 30);

test("reset is the next midnight UTC, shown in the viewer's time zone", () => {
  assert.match(nextResetLabel(at, "en-US", "UTC"), /^12:00\s?AM UTC$/);
  assert.match(nextResetLabel(at, "en-US", "America/Los_Angeles"), /^4:00\s?PM PST$/);
  // Just before midnight UTC still resets at that midnight, not a day later.
  const late = Date.UTC(2026, 11, 10, 23, 59);
  assert.match(nextResetLabel(late, "en-US", "Asia/Tokyo"), /^9:00\s?AM GMT\+9$/);
});

test("each known limit code has a title, a way to keep working and the right reset", () => {
  for (const code of ["pilot_limit", "user_limit", "guest_limit"]) {
    const notice = limitNotice(code, at, "en-US", "UTC");
    assert.ok(notice.title.length > 10, code);
    assert.match(notice.body, /export or publish/, code);
  }
  assert.match(limitNotice("pilot_limit", at, "en-US", "UTC").reset, /^Resets at 12:00/);
  assert.match(limitNotice("user_limit", at, "en-US", "UTC").title, /5 generations/);
  assert.equal(limitNotice("guest_limit", at, "en-US", "UTC").reset, "");
  assert.match(limitNotice("guest_limit", at).body, /Sign in with Google/);
});

test("other errors and missing codes show no limit screen", () => {
  for (const code of [undefined, null, "", "truncated", "provider_limit", "PILOT_LIMIT", 429])
    assert.equal(limitNotice(code, at), null);
});

test("the low-attempts warning appears only at or below the threshold", () => {
  assert.equal(LOW_ATTEMPTS, 3);
  assert.equal(attemptsWarning(0), "No generations left today.");
  assert.equal(attemptsWarning(1), "1 generation left today.");
  assert.equal(attemptsWarning(3), "3 generations left today.");
  for (const n of [4, 24, -1, 1.5, "2", null, undefined]) assert.equal(attemptsWarning(n), "");
});
