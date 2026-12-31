// The owner's side of form replies (docs/V0.6-forms.md): read, stop, delete.
// The caller has already checked that the session's account owns the website;
// everything here is limited to that website's form ID.
import { OFFLINE_DAYS } from "../form-reply.mjs";

export const REPLIES_PER_PAGE = 25;
// A place in the list: the time a reply arrived and its ID.
export const REPLY_CURSOR = /^(\d{1,15})-([0-9a-f]{32})$/;
export const REPLY_ID = /^[0-9a-f]{32}$/;
const DAY = 86400000;
const place = (cursor) => {
  const [, at, id] = REPLY_CURSOR.exec(cursor);
  return [Number(at), id];
};

export function createFormReplies({ replies, projection }) {
  // The numbers, and with `before` (null for the start) one page of replies.
  // One batch, so they always describe the same moment.
  async function read(formId, before) {
    const statements = [
      replies
        .prepare(
          `SELECT COUNT(*) AS total,
              COUNT(CASE WHEN received_at > COALESCE((SELECT seen_at FROM form_sites
                WHERE form_id = ?1), 0) THEN 1 END) AS fresh,
              COALESCE((SELECT paused FROM form_sites WHERE form_id = ?1), 0) AS paused,
              (SELECT offline_at FROM form_sites WHERE form_id = ?1) AS offline
            FROM form_replies WHERE form_id = ?1`,
        )
        .bind(formId),
    ];
    if (before !== undefined) {
      const [at, id] = before ? place(before) : [Number.MAX_SAFE_INTEGER, ""];
      statements.push(
        replies
          .prepare(
            `SELECT r.id, r.form_no AS form, r.received_at AS at, r.answers,
                r.received_at > COALESCE(s.seen_at, 0) AS fresh
              FROM form_replies r LEFT JOIN form_sites s ON s.form_id = r.form_id
              WHERE r.form_id = ?1 AND (r.received_at < ?2 OR (r.received_at = ?2 AND r.id < ?3))
              ORDER BY r.received_at DESC, r.id DESC LIMIT ?4`,
          )
          .bind(formId, at, id, REPLIES_PER_PAGE + 1),
      );
    }
    const [counts, list] = await replies.batch(statements);
    return { row: counts.results[0], rows: list?.results ?? [] };
  }
  // `on`: the live page has a working form. `deleteAt`: when replies to a form
  // that is no longer online are deleted, once the daily job has noticed.
  // Returns null for a website that never had a form.
  const summary = async (formId) => (await load(formId)).form;
  async function load(formId, before) {
    const live = await projection
      .prepare(
        `SELECT f.contact FROM public_forms f JOIN public_sites s
          ON s.site_id = f.site_id AND s.epoch = f.epoch AND s.state = 'live'
          WHERE f.form_id = ?1 ORDER BY f.form_no LIMIT 1`,
      )
      .bind(formId)
      .first();
    const { row, rows } = await read(formId, before);
    if (!live && !row.total) return { form: null, rows };
    const form = {
      on: !!live,
      contact: live?.contact ?? null,
      paused: row.paused === 1,
      total: row.total,
      fresh: row.fresh,
      deleteAt: !live && row.offline ? row.offline + OFFLINE_DAYS * DAY : null,
    };
    return { form, rows };
  }
  return {
    summary,
    async list(formId, before) {
      const { form, rows: results } = await load(formId, before ?? null);
      const rows = results.slice(0, REPLIES_PER_PAGE).map((row) => ({
        ...row,
        fresh: row.fresh === 1,
        cursor: `${row.at}-${row.id}`,
      }));
      return {
        form,
        replies: rows,
        next: results.length > REPLIES_PER_PAGE ? rows.at(-1).cursor : null,
      };
    },
    // "seen" and "delete all" name the newest reply that was on screen, so one
    // that arrived later stays new, and stays (see storeReply).
    async change(formId, { action, through, id }) {
      const pause = (value) =>
        replies
          .prepare(
            `INSERT INTO form_sites (form_id, paused) VALUES (?1, ?2)
              ON CONFLICT (form_id) DO UPDATE SET paused = excluded.paused`,
          )
          .bind(formId, value)
          .run();
      if (action === "stop") await pause(1);
      else if (action === "resume") await pause(0);
      // Never past the newest reply there is, or later ones would count as seen.
      else if (action === "seen")
        await replies
          .prepare(
            `INSERT INTO form_sites (form_id, seen_at)
              SELECT ?1, MIN(?2, COALESCE(MAX(received_at), 0)) FROM form_replies WHERE form_id = ?1
              ON CONFLICT (form_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)`,
          )
          .bind(formId, place(through)[0])
          .run();
      else if (id)
        await replies
          .prepare("DELETE FROM form_replies WHERE form_id = ?1 AND id = ?2")
          .bind(formId, id)
          .run();
      else
        await replies
          .prepare(
            `DELETE FROM form_replies WHERE form_id = ?1
              AND (received_at < ?2 OR (received_at = ?2 AND id <= ?3))`,
          )
          .bind(formId, ...place(through))
          .run();
      return summary(formId);
    },
  };
}
