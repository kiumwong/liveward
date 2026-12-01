-- Additive telemetry; apply only after explicit founder approval.
CREATE TABLE IF NOT EXISTS operation_metrics (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  session_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  model TEXT,
  reference_count INTEGER,
  inference INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  neurons REAL
);
CREATE INDEX IF NOT EXISTS operation_metrics_day ON operation_metrics(day);
