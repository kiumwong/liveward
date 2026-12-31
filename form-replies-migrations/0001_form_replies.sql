-- Replies to forms on published sites (docs/V0.6-forms.md). Its own database:
-- never accounts, drafts or public pages. form_id is a one-way ID of the
-- website; answers is a JSON list of [question, answer].
CREATE TABLE IF NOT EXISTS form_replies (
  id TEXT PRIMARY KEY CHECK (length(id) = 32),
  form_id TEXT NOT NULL CHECK (length(form_id) = 32),
  form_no INTEGER NOT NULL CHECK (form_no BETWEEN 1 AND 3),
  received_at INTEGER NOT NULL,
  answers TEXT NOT NULL CHECK (length(answers) <= 100000));
CREATE INDEX IF NOT EXISTS form_replies_by_form ON form_replies (form_id, received_at, id);
-- What the owner set for a website's forms, and when its forms were first
-- found offline. seen_at: replies up to then were shown to the owner.
-- last_at: the time given to the newest reply so far, kept when it is deleted.
CREATE TABLE IF NOT EXISTS form_sites (
  form_id TEXT PRIMARY KEY CHECK (length(form_id) = 32),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  seen_at INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  offline_at INTEGER);
