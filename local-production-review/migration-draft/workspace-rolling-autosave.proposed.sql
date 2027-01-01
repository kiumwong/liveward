-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- One mutable private working draft per project; immutable revision and receipt
-- schema is unchanged. Existing usage ledger counts bytes but not a history slot.
CREATE TABLE workspace_rolling_drafts (
  project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id) ON DELETE CASCADE,
  owner TEXT NOT NULL REFERENCES auth_accounts(id),
  base_revision_id TEXT NOT NULL,
  base_draft_version INTEGER NOT NULL CHECK(base_draft_version>=1),
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
  content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 2 AND 960128),
  written_at INTEGER NOT NULL,
  UNIQUE(owner,operation_id)
) STRICT;

-- Provisional shared daily admission budget. No identity or document data.
-- Successful automatic replacements alone count. Do not reset on discard,
-- promotion or owner deletion. Keep this singleton in any restored source;
-- a backwards day fails closed rather than reopening the day's allowance.
CREATE TABLE workspace_rolling_daily_budget (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  utc_day INTEGER NOT NULL CHECK(utc_day>=0),
  accepted_writes INTEGER NOT NULL CHECK(accepted_writes BETWEEN 1 AND 500)
) STRICT;

CREATE TRIGGER workspace_rolling_daily_insert AFTER INSERT ON workspace_rolling_drafts BEGIN
  INSERT INTO workspace_rolling_daily_budget(singleton,utc_day,accepted_writes)
    VALUES(1,CAST(NEW.written_at/86400000 AS INTEGER),1)
  ON CONFLICT(singleton) DO UPDATE SET
    accepted_writes=CASE WHEN excluded.utc_day=utc_day THEN accepted_writes+1 ELSE 1 END,
    utc_day=excluded.utc_day WHERE excluded.utc_day>=utc_day;
  SELECT RAISE(ABORT,'rolling budget clock reversed') WHERE changes()<>1;
END;

CREATE TRIGGER workspace_rolling_daily_update AFTER UPDATE ON workspace_rolling_drafts BEGIN
  INSERT INTO workspace_rolling_daily_budget(singleton,utc_day,accepted_writes)
    VALUES(1,CAST(NEW.written_at/86400000 AS INTEGER),1)
  ON CONFLICT(singleton) DO UPDATE SET
    accepted_writes=CASE WHEN excluded.utc_day=utc_day THEN accepted_writes+1 ELSE 1 END,
    utc_day=excluded.utc_day WHERE excluded.utc_day>=utc_day;
  SELECT RAISE(ABORT,'rolling budget clock reversed') WHERE changes()<>1;
END;

CREATE TRIGGER workspace_rolling_draft_insert_guard BEFORE INSERT ON workspace_rolling_drafts BEGIN
  SELECT RAISE(ABORT,'rolling draft invalid base') WHERE NOT EXISTS (
    SELECT 1 FROM workspace_projects p JOIN workspace_revisions r ON r.id=p.revision_id
    WHERE p.id=NEW.project_id AND p.owner=NEW.owner AND r.project_id=p.id AND r.owner=p.owner
      AND p.revision_id=NEW.base_revision_id AND p.draft_version=NEW.base_draft_version
      AND json_extract(r.content,'$.documentContractVersion')=1
  );
END;

CREATE TRIGGER workspace_rolling_draft_update_guard BEFORE UPDATE ON workspace_rolling_drafts BEGIN
  SELECT RAISE(ABORT,'rolling draft invalid replacement') WHERE
    NEW.project_id<>OLD.project_id OR NEW.owner<>OLD.owner
    OR NEW.base_revision_id<>OLD.base_revision_id OR NEW.base_draft_version<>OLD.base_draft_version
    OR NEW.operation_id=OLD.operation_id OR NOT EXISTS (
    SELECT 1 FROM workspace_projects p JOIN workspace_revisions r ON r.id=p.revision_id
    WHERE p.id=NEW.project_id AND p.owner=NEW.owner AND r.project_id=p.id AND r.owner=p.owner
      AND p.revision_id=NEW.base_revision_id AND p.draft_version=NEW.base_draft_version
      AND json_extract(r.content,'$.documentContractVersion')=1
  );
END;

CREATE TRIGGER workspace_rolling_draft_usage_insert AFTER INSERT ON workspace_rolling_drafts BEGIN
  INSERT INTO workspace_revision_usage(scope,scope_id,content_bytes,documents) VALUES
    ('project',NEW.project_id,length(CAST(NEW.content AS BLOB)),0),
    ('account',NEW.owner,length(CAST(NEW.content AS BLOB)),0),
    ('database','all',length(CAST(NEW.content AS BLOB)),0)
  ON CONFLICT(scope,scope_id) DO UPDATE SET content_bytes=content_bytes+excluded.content_bytes;
END;

CREATE TRIGGER workspace_rolling_draft_usage_update AFTER UPDATE ON workspace_rolling_drafts BEGIN
  UPDATE workspace_revision_usage SET
    content_bytes=content_bytes-length(CAST(OLD.content AS BLOB))+length(CAST(NEW.content AS BLOB))
  WHERE (scope='project' AND scope_id=OLD.project_id)
     OR (scope='account' AND scope_id=OLD.owner)
     OR (scope='database' AND scope_id='all');
  SELECT RAISE(ABORT,'rolling usage counters inconsistent') WHERE changes()<>3;
END;

CREATE TRIGGER workspace_rolling_draft_usage_delete AFTER DELETE ON workspace_rolling_drafts BEGIN
  UPDATE workspace_revision_usage SET content_bytes=content_bytes-length(CAST(OLD.content AS BLOB))
  WHERE (scope='project' AND scope_id=OLD.project_id)
     OR (scope='account' AND scope_id=OLD.owner)
     OR (scope='database' AND scope_id='all');
  SELECT RAISE(ABORT,'rolling usage counters inconsistent') WHERE changes()<>3;
  DELETE FROM workspace_revision_usage WHERE content_bytes=0 AND documents=0
    AND ((scope='project' AND scope_id=OLD.project_id)
      OR (scope='account' AND scope_id=OLD.owner)
      OR (scope='database' AND scope_id='all'));
END;

-- Single statement command: no persistent command rows. Existing immutable
-- apply receipt remains authoritative and idempotent. Slot delete and Save
-- either both commit, or both roll back. Capacity and actor are guarded in
-- the INSERT SELECT supplied by the bound store.
CREATE TABLE workspace_rolling_promote_commands (
  owner TEXT NOT NULL REFERENCES auth_accounts(id),
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  slot_operation_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  from_revision_id TEXT NOT NULL,
  base_version INTEGER NOT NULL CHECK(base_version>=1),
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
  pending_content TEXT NOT NULL CHECK(length(CAST(pending_content AS BLOB)) BETWEEN 2 AND 960128),
  written_at INTEGER NOT NULL,
  PRIMARY KEY(owner,operation_id)
) STRICT;

CREATE TRIGGER workspace_rolling_promote_commit AFTER INSERT ON workspace_rolling_promote_commands BEGIN
  DELETE FROM workspace_rolling_drafts
    WHERE project_id=NEW.project_id AND owner=NEW.owner AND operation_id=NEW.slot_operation_id
      AND base_revision_id=NEW.from_revision_id AND base_draft_version=NEW.base_version;
  SELECT RAISE(ABORT,'rolling promotion slot changed') WHERE changes()<>1;
  INSERT INTO workspace_draft_operations
    (owner,operation_id,fingerprint,kind,project_id,revision_id,from_revision_id,
     base_version,committed_version,content_hash,pending_content,written_at)
  VALUES
    (NEW.owner,NEW.operation_id,NEW.fingerprint,'apply',NEW.project_id,NEW.revision_id,
     NEW.from_revision_id,NEW.base_version,NEW.base_version+1,NEW.content_hash,
     NEW.pending_content,NEW.written_at);
  DELETE FROM workspace_rolling_promote_commands WHERE owner=NEW.owner AND operation_id=NEW.operation_id;
END;
