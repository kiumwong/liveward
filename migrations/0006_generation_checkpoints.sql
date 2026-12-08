-- Additive, offline-only until explicitly approved for remote application.
CREATE TABLE IF NOT EXISTS generation_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'cancelled', 'expired')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  expires_at INTEGER NOT NULL,
  plan_json TEXT NOT NULL CHECK (length(plan_json) <= 48000)
);
CREATE TABLE IF NOT EXISTS generation_steps (
  job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 99),
  max_neurons INTEGER NOT NULL CHECK (max_neurons BETWEEN 1 AND 10000),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'complete', 'uncertain')),
  claim_token TEXT UNIQUE,
  quota_day TEXT,
  artifact TEXT CHECK (length(artifact) <= 160000),
  PRIMARY KEY (job_id, id),
  UNIQUE (job_id, position)
);
-- A claim and its shared pilot quota debit succeed or roll back together.
-- Caps must equal DAILY_ATTEMPT_LIMIT - 1 (24) and DAILY_NEURON_LIMIT (10000)
-- in src/generation.mjs; tests/checkpoint-store.test.mjs enforces this.
CREATE TRIGGER IF NOT EXISTS generation_step_reservation
AFTER UPDATE OF state ON generation_steps
WHEN OLD.state = 'pending' AND NEW.state = 'running'
BEGIN
  SELECT CASE WHEN NEW.quota_day IS NULL OR NEW.claim_token IS NULL
    OR COALESCE((SELECT count FROM generation_quota WHERE day = NEW.quota_day), 0) NOT BETWEEN 0 AND 24
    OR COALESCE((SELECT count FROM generation_quota WHERE day = '!neurons:' || NEW.quota_day), 0) NOT BETWEEN 0 AND 10000 - NEW.max_neurons
    OR ((SELECT count FROM generation_quota WHERE day = NEW.quota_day) > 0
      AND NOT EXISTS (SELECT 1 FROM generation_quota WHERE day = '!neurons:' || NEW.quota_day))
    THEN RAISE(ABORT, 'checkpoint quota unavailable') END;
  INSERT INTO generation_quota(day, count) VALUES (NEW.quota_day, 1)
    ON CONFLICT(day) DO UPDATE SET count = count + 1;
  INSERT INTO generation_quota(day, count) VALUES ('!neurons:' || NEW.quota_day, NEW.max_neurons)
    ON CONFLICT(day) DO UPDATE SET count = count + excluded.count;
END;
CREATE TRIGGER IF NOT EXISTS generation_step_revision
AFTER UPDATE OF state ON generation_steps
WHEN OLD.state <> NEW.state
BEGIN
  UPDATE generation_jobs SET revision = revision + 1 WHERE id = NEW.job_id;
END;
