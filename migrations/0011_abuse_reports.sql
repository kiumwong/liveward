-- V0.6 abuse reports for published sites (#64, #117). PROPOSED, NOT APPLIED.
-- Applying this to any remote database needs the founder's explicit
-- approval for this exact file. Additive only: two new tables. Must match
-- ABUSE_REPORT_SCHEMA in src/abuse-reports.mjs (tests/report-route.test.mjs).
CREATE TABLE IF NOT EXISTS abuse_reports (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'actioned')),
    resolved_at INTEGER
  );
CREATE INDEX IF NOT EXISTS abuse_reports_open ON abuse_reports (state, created_at);
CREATE TABLE IF NOT EXISTS abuse_report_counts (
    scope TEXT NOT NULL,
    day INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (scope, day)
  );
