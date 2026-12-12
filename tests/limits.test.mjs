import assert from "node:assert/strict";
import test from "node:test";
import { attemptsWarning, limitNotice, nextResetLabel, LOW_ATTEMPTS } from "../public/limits.js";

const at = Date.UTC(2026, 11, 10, 17, 30);

test("reset is the next midnight UTC, shown in the viewer's time zone", () => {
  assert.match(nextResetLabel(at, "en-US", "UTC"), /^Fri,? 12:00\s?AM UTC$/);
  assert.match(nextResetLabel(at, "en-US", "America/Los_Angeles"), /^Thu,? 4:00\s?PM PST$/);
  // Just before midnight UTC still resets at that midnight, not a day later.
  const late = Date.UTC(2026, 11, 10, 23, 59);
  assert.match(nextResetLabel(late, "en-US", "Asia/Tokyo"), /^Fri,? 9:00\s?AM GMT\+9$/);
});

test("each known limit code has a title, a way to keep working and the right reset", () => {
  for (const code of ["pilot_limit", "user_limit", "guest_limit", "guest_pool_limit"]) {
    const notice = limitNotice(code, at, "en-US", "UTC");
    assert.ok(notice.title.length > 10, code);
    assert.match(notice.body, /This try didn't use a generation\./, code);
    assert.match(notice.body, /export/, code);
  }
  assert.match(limitNotice("pilot_limit", at, "en-US", "UTC").reset, /^Resets Fri,? 12:00/);
  assert.match(limitNotice("pilot_limit", at).title, /shared/);
  assert.match(limitNotice("pilot_limit", at).body, /25 free generations a day/);
  assert.match(limitNotice("user_limit", at, "en-US", "UTC").title, /5 generations/);
  // Guests are never told they can publish (LW120 Muse P1-1).
  for (const code of ["guest_limit", "guest_pool_limit"]) {
    const notice = limitNotice(code, at);
    assert.doesNotMatch(notice.body, /or publish/, code);
    assert.match(notice.body, /Sign in to save and publish\./, code);
    assert.match(notice.body, /Sign in with Google/, code);
    assert.equal(notice.action, "sign_in", code);
  }
  // One guest's own limit has no reset; the shared guest pool does (P1-2).
  assert.equal(limitNotice("guest_limit", at, "en-US", "UTC").reset, "");
  assert.match(limitNotice("guest_pool_limit", at, "en-US", "UTC").reset, /^Resets /);
  assert.match(limitNotice("guest_pool_limit", at).body, /share 5 free generations a day/);
  assert.equal(limitNotice("pilot_limit", at).action, undefined);
});

test("other errors and missing codes show no limit screen", () => {
  for (const code of [undefined, null, "", "truncated", "provider_limit", "PILOT_LIMIT", 429])
    assert.equal(limitNotice(code, at), null);
});

test("the low-attempts warning appears only at or below the threshold", () => {
  assert.equal(LOW_ATTEMPTS, 3);
  assert.equal(attemptsWarning(0), "No shared pilot generations left today (UTC).");
  assert.equal(attemptsWarning(1), "1 shared pilot generation left today (UTC).");
  assert.equal(attemptsWarning(3), "3 shared pilot generations left today (UTC).");
  for (const n of [4, 24, -1, 1.5, "2", null, undefined]) assert.equal(attemptsWarning(n), "");
});
