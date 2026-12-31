// Checks one form reply against the fields its page was published with, stores
// it, and removes replies that are no longer kept (docs/V0.6-forms.md). The
// owner's side is workspace/form-replies.mjs.
export const MAX_REPLIES_PER_DAY = 200;
export const MAX_REPLIES_PER_SITE = 2000;
export const REPLY_DAYS = 365;
export const OFFLINE_DAYS = 30;
const DAY = 86400000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Returns { answers } or { problems }, both in the form's own words.
export function readReply(fields, params) {
  const answers = [];
  const problems = [];
  let filled = false;
  for (const { n, t, l, o, r, m, q } of fields) {
    let value = "";
    if (o) {
      const picked = [...new Set(params.getAll(n))].filter(Boolean);
      const words = picked.map((v) => (/^[1-9]\d?$/.test(v) ? o[Number(v) - 1] : undefined));
      if (words.includes(undefined) || (t !== "checkbox" && !m && words.length > 1)) {
        problems.push(`Choose an answer from the list for “${l}”.`);
        continue;
      }
      for (const box of q ?? [])
        if (!picked.includes(String(box))) problems.push(`Tick “${o[box - 1]}” to continue.`);
      value = words.join(", ");
    } else {
      value = (params.get(n) ?? "")
        .replace(/\r\n?/g, "\n")
        // eslint-disable-next-line no-control-regex -- control characters are never an answer
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
        .trim();
      if (value.length > (t === "textarea" ? 4000 : 500)) {
        problems.push(`The answer to “${l}” is too long.`);
        continue;
      }
      if (value && t === "email" && !EMAIL.test(value)) {
        problems.push(`Check the email address in “${l}”.`);
        continue;
      }
    }
    // A slider or color always has a value, so it doesn't count as an answer.
    if (value && t !== "range" && t !== "color") filled = true;
    if (r && !value) problems.push(`“${l}” needs an answer.`);
    answers.push([l, value]);
  }
  if (!problems.length && !filled) problems.push("The form is empty.");
  return problems.length ? { problems } : { answers };
}

// "stored" only for this very reply: same form, same questions and answers.
// The same ID on anything else is a "conflict", never a success.
export async function findReply(db, { id, formId, no, answers }) {
  const row = await db
    .prepare("SELECT form_id, form_no, answers FROM form_replies WHERE id = ?1")
    .bind(id)
    .first();
  if (!row) return "none";
  return row.form_id === formId && row.form_no === no && row.answers === JSON.stringify(answers)
    ? "stored"
    : "conflict";
}

export const isPaused = async (db, formId) =>
  Boolean(
    await db
      .prepare("SELECT 1 AS found FROM form_sites WHERE form_id = ?1 AND paused = 1")
      .bind(formId)
      .first(),
  );

// One insert checks everything, so replies sent together can't pass a limit, and none is
// stored after the owner stopped the form. Sending the same reply again stores
// nothing new. Returns findReply's answer: "none" when it was refused.
//
// Each reply's time is later than every earlier one of its website, deleted
// ones included, even in the same millisecond or from a slow clock. So "seen up
// to here" and "delete up to here", sent again or late, never cover a later one.
export async function storeReply(db, { id, formId, no, answers, now }) {
  const insert = db
    .prepare(
      `INSERT INTO form_replies (id, form_id, form_no, received_at, answers)
        SELECT ?1, ?2, ?3,
          MAX(?4, COALESCE((SELECT last_at + 1 FROM form_sites WHERE form_id = ?2), 0)), ?5
        WHERE (SELECT COUNT(*) FROM form_replies WHERE form_id = ?2) < ?6
          AND (SELECT COUNT(*) FROM form_replies WHERE form_id = ?2 AND received_at > ?7) < ?8
          AND NOT EXISTS (SELECT 1 FROM form_sites WHERE form_id = ?2 AND paused = 1)
        ON CONFLICT (id) DO NOTHING`,
    )
    .bind(
      id,
      formId,
      no,
      now,
      JSON.stringify(answers),
      MAX_REPLIES_PER_SITE,
      now - DAY,
      MAX_REPLIES_PER_DAY,
    );
  const remember = db
    .prepare(
      `INSERT INTO form_sites (form_id, last_at)
        SELECT form_id, received_at FROM form_replies WHERE id = ?1 AND form_id = ?2
        ON CONFLICT (form_id) DO UPDATE SET last_at = MAX(last_at, excluded.last_at)`,
    )
    .bind(id, formId);
  // One transaction: the reply is never stored without its time.
  await db.batch([insert, remember]);
  return findReply(db, { id, formId, no, answers });
}

// Everything kept for these websites' forms.
export async function eraseReplies(db, formIds) {
  const ids = JSON.stringify(formIds);
  const mine = "form_id IN (SELECT value FROM json_each(?1))";
  await db.batch([
    db.prepare(`DELETE FROM form_replies WHERE ${mine}`).bind(ids),
    db.prepare(`DELETE FROM form_sites WHERE ${mine}`).bind(ids),
  ]);
}

// Daily. Replies go after a year, or 30 days after their website stopped having
// a live form. The public list is read first, and only a form it has been
// missing from for 30 days is cleared, so one bad read deletes nothing.
export async function expireReplies(db, sites, now) {
  await db
    .prepare("DELETE FROM form_replies WHERE received_at < ?1")
    .bind(now - REPLY_DAYS * DAY)
    .run();
  const { results: live } = await sites
    .prepare(
      `SELECT DISTINCT f.form_id AS id FROM public_forms f JOIN public_sites s
        ON s.site_id = f.site_id AND s.epoch = f.epoch AND s.state = 'live'`,
    )
    .bind()
    .all();
  const ids = JSON.stringify(live.map((row) => row.id));
  const off = "form_id NOT IN (SELECT value FROM json_each(?1))";
  await db.batch([
    db
      .prepare(
        "UPDATE form_sites SET offline_at = NULL WHERE form_id IN (SELECT value FROM json_each(?1))",
      )
      .bind(ids),
    db
      .prepare(
        `INSERT INTO form_sites (form_id, offline_at)
          SELECT form_id, ?2 FROM
            (SELECT form_id FROM form_replies UNION SELECT form_id FROM form_sites) WHERE ${off}
          ON CONFLICT (form_id) DO UPDATE SET offline_at = COALESCE(offline_at, excluded.offline_at)`,
      )
      .bind(ids, now),
    db
      .prepare(
        `DELETE FROM form_replies WHERE ${off} AND form_id IN
          (SELECT form_id FROM form_sites WHERE offline_at <= ?2)`,
      )
      .bind(ids, now - OFFLINE_DAYS * DAY),
    db
      .prepare(`DELETE FROM form_sites WHERE ${off} AND offline_at <= ?2`)
      .bind(ids, now - OFFLINE_DAYS * DAY),
  ]);
}
