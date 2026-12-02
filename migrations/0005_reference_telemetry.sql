-- Additive reference telemetry; apply only after founder approval.
-- Adds per-operation diagnosis fields to reference_metrics without changing
-- existing columns: hostname SHA-256 (never the URL), full timestamp,
-- session id, analysis stage and DNS failure kind. Existing rows keep NULL
-- for the new columns. The Worker writes these columns only when they exist
-- and falls back to the original six columns otherwise.
ALTER TABLE reference_metrics ADD COLUMN host_hash TEXT;
ALTER TABLE reference_metrics ADD COLUMN created_at TEXT;
ALTER TABLE reference_metrics ADD COLUMN session_id TEXT;
ALTER TABLE reference_metrics ADD COLUMN stage TEXT;
ALTER TABLE reference_metrics ADD COLUMN dns_kind TEXT;
CREATE INDEX IF NOT EXISTS reference_metrics_created_at ON reference_metrics(created_at);
