-- Additive reference reliability telemetry; apply only after founder approval.
CREATE TABLE IF NOT EXISTS reference_metrics (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  dns_attempts INTEGER NOT NULL,
  fallback_used INTEGER NOT NULL,
  fallback_resolved INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reference_metrics_day ON reference_metrics(day);
