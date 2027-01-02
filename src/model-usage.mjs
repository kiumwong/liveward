// How many requests Liveward has sent to each AI model today, by every account
// (founder request, Jan 1, 2027). A request is counted just before it is sent,
// so failed ones count too. Shown to the founder only. It limits nothing, and it
// can't see requests made outside Liveward, such as in AI Studio itself.
// Rows are "!model:<day>:<model id>" in generation_quota (no migration). They hold
// only a count, and sort before the calendar-day rows, as "!photo:" rows do.
import { MODELS } from "./generation.mjs";
import { GEMINI_MODELS, geminiModel } from "./gemini-testing.mjs";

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

export async function countModelRequest(db, id, now = Date.now()) {
  await db.batch([
    // The Pacific day is never ahead of the UTC day, so this keeps both current days.
    db
      .prepare("DELETE FROM generation_quota WHERE day>=?1 AND day<?2")
      .bind(PREFIX, PREFIX + googleDay(now)),
    db
      .prepare(
        "INSERT INTO generation_quota(day,count) VALUES (?1,1) ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+1",
      )
      .bind(keyFor(id, now)),
  ]);
}

// Map of Create's model choice to requests today, or null when they can't be read.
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
        return [choice, Number.isSafeInteger(count) && count >= 0 ? count : 0];
      }),
    );
  } catch {
    return null;
  }
}
