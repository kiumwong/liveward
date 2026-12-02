-- Additive browser-fetch telemetry; apply only after founder approval.
-- Records the actual browser seconds spent on each browser-fetched
-- reference so the daily Browser Rendering budget can be derived from this
-- table (see src/ops.mjs readBrowserBudget and src/browser-reference.mjs).
-- The Worker writes this column only when it exists and falls back to the
-- 0005/legacy inserts otherwise; while this migration is unapplied the
-- budget check fails closed (no browser fetch runs), so the free tier can
-- never be exceeded by code that cannot see its own spend. Existing rows
-- keep NULL (Worker-fetch path, no browser time).
ALTER TABLE reference_metrics ADD COLUMN browser_seconds INTEGER;
