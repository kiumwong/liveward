// How many requests Liveward has sent to each AI model today, by every account
// (founder request, Jan 1, 2027). A request is counted just before it is sent,
// so failed ones count too. The founder sees the counts; for everyone else they
// decide which free Google models are still offered. It is a record, not Google's
// own count: a write that fails is missed, and it can't see requests made outside
// Liveward, such as in AI Studio itself. Google enforces the real limit.
// Rows are "!model:<day>:<model id>" in generation_quota (no migration). They hold
// only a count, and sort before the calendar-day rows, as "!photo:" rows do.
import { MODELS } from "./generation.mjs";
import {
  DAILY_TESTING_LIMIT,
  GEMINI_MODELS,
  geminiModel,
  TESTING_UNITS,
} from "./gemini-testing.mjs";
import { sourceFenceArgs, sourceFenceSql } from "./workspace/source-fence.mjs";

const PREFIX = "!model:";
const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
// Google's daily limits reset at midnight Pacific; Cloudflare's at midnight UTC.
const googleDay = (now) => pacific.format(now);
const dayFor = (id, now) =>
  geminiModel(id) ? googleDay(now) : new Date(now).toISOString().slice(0, 10);
const keyFor = (id, now) => PREFIX + dayFor(id, now) + ":" + id;

export async function countModelRequest(db, id, { now = Date.now(), sourceFence } = {}) {
  await db.batch([
    // The Pacific day is never ahead of the UTC day, so this keeps both current days.
    db
      .prepare(
        "DELETE FROM generation_quota WHERE day>=?1 AND day<?2 " + sourceFenceSql(sourceFence, 3),
      )
      .bind(PREFIX, PREFIX + googleDay(now), ...sourceFenceArgs(sourceFence)),
    db
      .prepare(
        `INSERT INTO generation_quota(day,count) SELECT ?1,1 WHERE 1 ${sourceFenceSql(sourceFence, 2)}
         ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+1`,
      )
      .bind(keyFor(id, now), ...sourceFenceArgs(sourceFence)),
  ]);
}

// Map of Create's model choice to requests recorded today. A damaged count is null,
// and the whole answer is null when nothing can be read: never a made-up 0.
export async function readModelRequests(db, now = Date.now()) {
  try {
    const { results } = await db
      .prepare("SELECT day,count FROM generation_quota WHERE day>=?1 AND day<?2")
      .bind(PREFIX, PREFIX + "~")
      .all();
    const counts = new Map(results.map((row) => [row.day, row.count]));
    const choices = [
      ...Object.entries(MODELS).map(([choice, { id }]) => [choice, id]),
      ...GEMINI_MODELS.map(({ id }) => [id, id]),
    ];
    return new Map(
      choices.map(([choice, id]) => {
        const count = counts.get(keyFor(id, now)) ?? 0;
        return [choice, Number.isSafeInteger(count) && count >= 0 ? count : null];
      }),
    );
  } catch {
    return null;
  }
}

// Testing attempts left today (UTC) under the founder's own cap, or null if unknown.
// The reservation (free-usage-reservation.mjs) enforces it.
export async function readTestingLeft(db, accountId) {
  try {
    const row = await db
      .prepare(
        "SELECT COUNT(*) AS used FROM account_operations WHERE day=date('now') AND account_id=?1 AND units=?2 AND state<>'released'",
      )
      .bind(accountId, TESTING_UNITS)
      .first();
    return Number.isSafeInteger(row?.used) ? Math.max(0, DAILY_TESTING_LIMIT - row.used) : null;
  } catch {
    return null;
  }
}
