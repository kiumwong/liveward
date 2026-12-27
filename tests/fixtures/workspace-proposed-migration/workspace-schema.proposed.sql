-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- Requires closure/erasure and restore integration, exact schema review, freeze/drain and founder approval.
CREATE TABLE workspace_projects (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
    brief TEXT NOT NULL CHECK(length(CAST(brief AS BLOB))<=12000),
    input_version INTEGER NOT NULL CHECK(input_version>=1),
    updated_at INTEGER NOT NULL
  ) STRICT;

CREATE INDEX workspace_project_owner ON workspace_projects(owner,updated_at DESC,id);

CREATE TABLE workspace_operations (
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('create','save')),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    title TEXT NOT NULL,
    input_version INTEGER NOT NULL,
    pending_brief TEXT,
    written_at INTEGER NOT NULL,
    PRIMARY KEY (owner,operation_id)
  ) STRICT;

CREATE TRIGGER workspace_operation_write AFTER INSERT ON workspace_operations BEGIN
    INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at)
      SELECT NEW.project_id,NEW.owner,NEW.title,NEW.pending_brief,1,NEW.written_at
      WHERE NEW.kind='create';
    UPDATE workspace_projects
      SET brief=NEW.pending_brief,input_version=NEW.input_version,updated_at=NEW.written_at
      WHERE NEW.kind='save' AND id=NEW.project_id AND owner=NEW.owner
        AND input_version=NEW.input_version-1;
    UPDATE workspace_operations SET pending_brief=NULL
      WHERE owner=NEW.owner AND operation_id=NEW.operation_id;
  END;

ALTER TABLE workspace_projects ADD COLUMN revision_id TEXT;

ALTER TABLE workspace_projects ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0 CHECK(draft_version>=0);

CREATE TABLE workspace_revisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    parent_id TEXT,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 2 AND 960128),
    created_at INTEGER NOT NULL
  ) STRICT;

CREATE INDEX workspace_revisions_project ON workspace_revisions(project_id, created_at);

CREATE TABLE workspace_revision_usage (
    scope TEXT NOT NULL CHECK(scope IN ('project','account','database')),
    scope_id TEXT NOT NULL,
    content_bytes INTEGER NOT NULL CHECK(content_bytes>=0),
    documents INTEGER NOT NULL CHECK(documents>=0),
    PRIMARY KEY(scope,scope_id)
  ) STRICT;

CREATE TRIGGER workspace_revision_usage_insert AFTER INSERT ON workspace_revisions BEGIN
    INSERT INTO workspace_revision_usage(scope,scope_id,content_bytes,documents) VALUES
      ('project',NEW.project_id,length(CAST(NEW.content AS BLOB)),CASE WHEN json_extract(NEW.content,'$.documentContractVersion')=1 THEN 1 ELSE 0 END),
      ('account',NEW.owner,length(CAST(NEW.content AS BLOB)),CASE WHEN json_extract(NEW.content,'$.documentContractVersion')=1 THEN 1 ELSE 0 END),
      ('database','all',length(CAST(NEW.content AS BLOB)),CASE WHEN json_extract(NEW.content,'$.documentContractVersion')=1 THEN 1 ELSE 0 END)
    ON CONFLICT(scope,scope_id) DO UPDATE SET
      content_bytes=content_bytes+excluded.content_bytes, documents=documents+excluded.documents;
  END;

CREATE TRIGGER workspace_revision_usage_delete AFTER DELETE ON workspace_revisions BEGIN
    UPDATE workspace_revision_usage SET
      content_bytes=content_bytes-length(CAST(OLD.content AS BLOB)),
      documents=documents-CASE WHEN json_extract(OLD.content,'$.documentContractVersion')=1 THEN 1 ELSE 0 END
    WHERE (scope='project' AND scope_id=OLD.project_id)
       OR (scope='account' AND scope_id=OLD.owner)
       OR (scope='database' AND scope_id='all');
    SELECT RAISE(ABORT,'workspace usage counters inconsistent') WHERE changes()<>3;
    DELETE FROM workspace_revision_usage WHERE content_bytes=0 AND documents=0
      AND ((scope='project' AND scope_id=OLD.project_id)
        OR (scope='account' AND scope_id=OLD.owner)
        OR (scope='database' AND scope_id='all'));
  END;

CREATE TRIGGER workspace_revisions_no_update BEFORE UPDATE ON workspace_revisions
    BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END;

CREATE TABLE workspace_draft_operations (
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
    kind TEXT NOT NULL CHECK(kind IN ('apply','undo')),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    revision_id TEXT NOT NULL,
    from_revision_id TEXT,
    base_version INTEGER NOT NULL CHECK(base_version>=0),
    committed_version INTEGER NOT NULL CHECK(committed_version=base_version+1),
    content_hash TEXT,
    pending_content TEXT,
    written_at INTEGER NOT NULL,
    PRIMARY KEY (owner, operation_id)
  ) STRICT;

CREATE TRIGGER workspace_draft_operation_commit AFTER INSERT ON workspace_draft_operations BEGIN
    INSERT INTO workspace_revisions(id, project_id, owner, parent_id, content_hash, content, created_at)
      SELECT NEW.revision_id, NEW.project_id, NEW.owner, NEW.from_revision_id,
             NEW.content_hash, NEW.pending_content, NEW.written_at
      WHERE NEW.kind='apply';
    UPDATE workspace_projects
      SET revision_id=NEW.revision_id, draft_version=NEW.committed_version
      WHERE id=NEW.project_id AND owner=NEW.owner
        AND draft_version=NEW.base_version AND revision_id IS NEW.from_revision_id;
    SELECT RAISE(ABORT, 'draft compare-and-swap failed')
      WHERE NOT EXISTS (SELECT 1 FROM workspace_projects
        WHERE id=NEW.project_id AND revision_id=NEW.revision_id
          AND draft_version=NEW.committed_version);
    UPDATE workspace_draft_operations SET pending_content=NULL
      WHERE owner=NEW.owner AND operation_id=NEW.operation_id;
  END;
