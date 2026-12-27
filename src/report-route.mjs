// Public "report this site" route (#117 task 12, #64). Default off: with
// REPORTS absent, POST /api/report answers 404 and nothing is read or
// written. With REPORTS=on it needs migration 0011 (proposed, not applied).
//
// Anyone may report; no account, cookie, IP or identity is stored. The
// request must pass the same-origin JSON guard, so the report page on the
// Studio origin is the only way in. The answer is the same whether the
// report was stored or not, so it reveals nothing about a site.
import { REPORT_RECEIVED, d1AbuseReportStore, submitReport } from "./abuse-reports.mjs";
import { allowSessionMutation } from "./auth/request-security.mjs";

export const MAX_REPORT_BODY = 4096;
const LEGACY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const reportsEnabled = (env) => env?.REPORTS === "on";

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

// Studio publishes legacy /s/<uuid> links into the sites table. New public
// ids (publication.mjs) are checked once that projection is wired.
export const legacySiteExists = (db) => async (siteId) => {
  if (!LEGACY_ID.test(siteId)) return false;
  const row = await db.prepare("SELECT 1 AS found FROM sites WHERE id = ?1").bind(siteId).first();
  return row?.found === 1;
};

export async function handleReport(req, env, { now = Date.now() } = {}) {
  if (!reportsEnabled(env) || !env.DB) return reply(404, { error: "not_found" });
  if (req.method !== "POST") return reply(405, { error: "method" });
  if (!allowSessionMutation(req, env.STUDIO_ORIGIN)) return reply(403, { error: "forbidden" });
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REPORT_BODY)
    return reply(413, { error: "too_large" });
  let body;
  try {
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX_REPORT_BODY) return reply(413, { error: "too_large" });
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return reply(400, { error: "invalid" });
  }
  try {
    const out = await submitReport({
      store: d1AbuseReportStore(env.DB),
      body,
      now,
      siteExists: legacySiteExists(env.DB),
    });
    if (!out.ok) return reply(400, { error: out.error });
    // Fixed code, so a full allowance shows up in the logs. The reporter's
    // answer does not change.
    if (out.limited) console.warn("Liveward report", "limit_reached");
    return reply(200, out.response);
  } catch {
    // Fixed code only: never log the note, the site id or the request.
    console.warn("Liveward report", "store_error");
    return reply(503, { error: "unavailable" });
  }
}

export { REPORT_RECEIVED };
