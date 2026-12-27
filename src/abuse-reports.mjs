// V0.6 #64 abuse reports for published sites. Used by POST /api/report
// (report-route.mjs), which is off unless REPORTS=on. Migration 0011 is
// proposed, not applied, and needs founder approval.
//
// Anyone may report a public site. A report stores only the site id, a
// fixed reason, an optional short note and the time. No IP address, cookie,
// account, email or reporter identity is stored. Reports never take a site
// down on their own: the founder reviews them and uses the existing
// takedown() in publication.mjs (or, for legacy /s/ links, unpublish).
//
// Limits protect free-tier storage: at most REPORTS_PER_SITE_PER_DAY per
// site and REPORTS_PER_DAY in total per UTC day. The last part of both is
// kept for URGENT_REASONS: other reports stop at the lower ROUTINE_ limits,
// so a flood of them cannot shut out a report of phishing or malware. Over
// the limit, the reporter still gets the same answer and nothing is written,
// so the limit does not reveal how often a site was reported.
export const REPORT_REASONS = Object.freeze([
  "illegal",
  "phishing_or_scam",
  "malware",
  "harassment_or_hate",
  "sexual_content",
  "impersonation",
  "copyright",
  "other",
]);
// Wording from Muse (#64, LW106 review).
export const REPORT_REASON_LABELS = Object.freeze({
  illegal: "Illegal content",
  phishing_or_scam: "Phishing or scam",
  malware: "Malware or harmful software",
  harassment_or_hate: "Harassment or hate",
  sexual_content: "Sexual content",
  impersonation: "Impersonation",
  copyright: "Copyright infringement",
  other: "Something else",
});
export const MAX_NOTE = 1000;
export const REPORTS_PER_SITE_PER_DAY = 20;
export const REPORTS_PER_DAY = 200;
export const URGENT_REASONS = Object.freeze(["illegal", "phishing_or_scam", "malware"]);
export const ROUTINE_PER_SITE_PER_DAY = 12;
export const ROUTINE_PER_DAY = 120;
const DAY_MS = 86400000;
// New public ids (publication.mjs) and legacy /s/ UUIDs.
const SITE_ID =
  /^(?:[A-Za-z0-9_-]{16,128}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const REPORT_ID = /^[A-Za-z0-9_-]{22}$/;

export const ABUSE_REPORT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS abuse_reports (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'actioned')),
    resolved_at INTEGER
  )`,
  "CREATE INDEX IF NOT EXISTS abuse_reports_open ON abuse_reports (state, created_at)",
  `CREATE TABLE IF NOT EXISTS abuse_report_counts (
    scope TEXT NOT NULL,
    day INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (scope, day)
  )`,
];

export const REPORT_RECEIVED = Object.freeze({
  status: "received",
  message:
    "Thanks for letting us know. A person reviews reports. We can't confirm individual reports or outcomes.",
});

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Strips control characters except newlines and tabs, trims, and bounds the
// length. Notes are shown to the founder as text only, never as HTML.
export function cleanNote(note) {
  if (note === undefined || note === null) return null;
  if (typeof note !== "string") return undefined;
  // eslint-disable-next-line no-control-regex -- removing control characters
  const cleaned = note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (cleaned.length > MAX_NOTE) return undefined;
  return cleaned || null;
}

// Accepts a bare site id or a URL whose last path segment is the id.
export function siteIdFrom(value) {
  if (typeof value !== "string" || value.length > 300) return null;
  let candidate = value.trim();
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const u = new URL(candidate);
      candidate = u.pathname.split("/").filter(Boolean).pop() ?? "";
    } catch {
      return null;
    }
  }
  return SITE_ID.test(candidate) ? candidate : null;
}

export function validateReport(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid" };
  const siteId = siteIdFrom(body.site);
  if (!siteId) return { error: "invalid_site" };
  if (!REPORT_REASONS.includes(body.reason)) return { error: "invalid_reason" };
  const note = cleanNote(body.note);
  if (note === undefined) return { error: "invalid_note" };
  return { report: { siteId, reason: body.reason, note } };
}

// siteExists(siteId) must say whether the id is, or was, a published site.
// Unknown ids get the same answer and use no allowance, so fake ids cannot
// exhaust the daily budget and crowd out real reports.
export async function submitReport({ store, body, now, siteExists }) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid time");
  if (typeof siteExists !== "function") throw Error("Missing site check");
  const checked = validateReport(body);
  if (checked.error) return { ok: false, error: checked.error };
  const { siteId, reason, note } = checked.report;
  if ((await siteExists(siteId)) !== true)
    return { ok: true, response: REPORT_RECEIVED, stored: false };
  const urgent = URGENT_REASONS.includes(reason);
  const stored = await store.record({
    id: encode(crypto.getRandomValues(new Uint8Array(16))),
    siteId,
    reason,
    note,
    now,
    day: Math.floor(now / DAY_MS),
    perSite: urgent ? REPORTS_PER_SITE_PER_DAY : ROUTINE_PER_SITE_PER_DAY,
    perDay: urgent ? REPORTS_PER_DAY : ROUTINE_PER_DAY,
  });
  if (stored !== true) return { ok: true, response: REPORT_RECEIVED, stored: false, limited: true };
  return { ok: true, response: REPORT_RECEIVED, stored: true };
}

// Founder review. The caller must have checked the founder role. Marking a
// report "actioned" records the decision; it does not perform the takedown.
export async function resolveReport({ store, id, outcome, now }) {
  if (!REPORT_ID.test(id ?? "")) return false;
  if (!["dismissed", "actioned"].includes(outcome)) return false;
  if (!Number.isSafeInteger(now) || now < 0) return false;
  return (await store.resolve({ id, outcome, now })) === true;
}

export function d1AbuseReportStore(db) {
  const count = (scope) =>
    `COALESCE((SELECT count FROM abuse_report_counts WHERE scope = ${scope} AND day = ?6), 0)`;
  const bumpIfStored = (scope) =>
    `INSERT INTO abuse_report_counts (scope, day, count)
     SELECT ${scope}, ?2, 1 WHERE EXISTS (SELECT 1 FROM abuse_reports WHERE id = ?1)
     ON CONFLICT (scope, day) DO UPDATE SET count = count + 1`;
  return {
    // Admission and insert in one D1 batch (one transaction): the report is
    // written only while both the per-site and the shared daily counts are
    // under their limits, and the counts move only if it was written. A
    // failure leaves neither (closes open item 4 in V0.6-abuse-reports.md).
    async record({ id, siteId, reason, note, now, day, perSite, perDay }) {
      const site = "site:" + siteId;
      const [inserted] = await db.batch([
        db
          .prepare(
            `INSERT INTO abuse_reports (id, site_id, reason, note, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5
             WHERE ${count("?7")} < ?8 AND ${count("'all'")} < ?9`,
          )
          .bind(id, siteId, reason, note, now, day, site, perSite, perDay),
        db.prepare(bumpIfStored("?3")).bind(id, day, site),
        db.prepare(bumpIfStored("'all'")).bind(id, day),
      ]);
      return inserted?.meta?.changes === 1;
    },
    // Open reports grouped by site, most reported first.
    async listOpen(limit = 50) {
      const { results } = await db
        .prepare(
          `SELECT site_id AS siteId, COUNT(*) AS reports, MIN(created_at) AS firstAt,
                  MAX(created_at) AS lastAt, GROUP_CONCAT(DISTINCT reason) AS reasons
           FROM abuse_reports WHERE state = 'open'
           GROUP BY site_id ORDER BY reports DESC, lastAt DESC LIMIT ?1`,
        )
        .bind(Math.max(1, Math.min(200, limit)))
        .all();
      return results.map((r) => ({ ...r, reasons: String(r.reasons ?? "").split(",") }));
    },
    // Per-site detail for the founder queue. Notes are plain text: render
    // them with textContent, never as HTML.
    async listForSite(siteId, limit = 100) {
      const { results } = await db
        .prepare(
          `SELECT id, reason, note, created_at AS createdAt FROM abuse_reports
           WHERE site_id = ?1 AND state = 'open' ORDER BY created_at DESC LIMIT ?2`,
        )
        .bind(siteId, Math.max(1, Math.min(200, limit)))
        .all();
      return results;
    },
    async resolve({ id, outcome, now }) {
      const row = await db
        .prepare(
          `UPDATE abuse_reports SET state = ?2, resolved_at = ?3
           WHERE id = ?1 AND state = 'open' RETURNING id`,
        )
        .bind(id, outcome, now)
        .first();
      return Boolean(row);
    },
    // Resolve every open report for one site, e.g. after a takedown.
    async resolveSite({ siteId, outcome, now }) {
      const res = await db
        .prepare(
          `UPDATE abuse_reports SET state = ?2, resolved_at = ?3
           WHERE site_id = ?1 AND state = 'open'`,
        )
        .bind(siteId, outcome, now)
        .run();
      return res?.meta?.changes ?? res?.changes ?? 0;
    },
    async prune(now, keepDays = 180) {
      const day = Math.floor(now / DAY_MS);
      await db
        .prepare("DELETE FROM abuse_report_counts WHERE day < ?1")
        .bind(day - 1)
        .run();
      await db
        .prepare("DELETE FROM abuse_reports WHERE state != 'open' AND resolved_at < ?1")
        .bind(now - keepDays * DAY_MS)
        .run();
    },
  };
}
