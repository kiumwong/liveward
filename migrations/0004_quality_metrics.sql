-- Additive quality telemetry; apply only after explicit founder approval.
CREATE TABLE IF NOT EXISTS quality_metrics (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  operation TEXT NOT NULL,
  success INTEGER NOT NULL,
  images INTEGER NOT NULL,
  navigation INTEGER NOT NULL,
  embeds INTEGER NOT NULL,
  styles INTEGER NOT NULL,
  unsupported INTEGER NOT NULL,
  visual_references INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS quality_metrics_day ON quality_metrics(day);
