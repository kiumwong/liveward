// Checks one form reply against the fields its page was published with, and
// stores it (docs/V0.6-forms.md).
export const MAX_REPLIES_PER_DAY = 200;
export const MAX_REPLIES_PER_SITE = 2000;
const DAY = 86400000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Returns { answers } or { problems }, both in the form's own words.
export function readReply(fields, params) {
  const answers = [];
  const problems = [];
  let filled = false;
  for (const { n, t, l, o, r } of fields) {
    let value = "";
    if (o) {
      const picked = [...new Set(params.getAll(n))].filter(Boolean);
      const words = picked.map((v) => (/^[1-9]\d?$/.test(v) ? o[Number(v) - 1] : undefined));
      if (words.includes(undefined) || (t !== "checkbox" && words.length > 1)) {
        problems.push(`Choose an answer from the list for “${l}”.`);
        continue;
      }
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

export const replyExists = async (db, id) =>
  Boolean(await db.prepare("SELECT 1 AS found FROM form_replies WHERE id = ?1").bind(id).first());

// One statement, so replies sent together can't pass a limit. Sending the same
// reply again stores nothing new. Returns false when a limit was reached.
export async function storeReply(db, { id, formId, no, answers, now }) {
  await db
    .prepare(
      `INSERT INTO form_replies (id, form_id, form_no, received_at, answers)
        SELECT ?1, ?2, ?3, ?4, ?5
        WHERE (SELECT COUNT(*) FROM form_replies WHERE form_id = ?2) < ?6
          AND (SELECT COUNT(*) FROM form_replies WHERE form_id = ?2 AND received_at > ?7) < ?8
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
    )
    .run();
  return replyExists(db, id);
}
