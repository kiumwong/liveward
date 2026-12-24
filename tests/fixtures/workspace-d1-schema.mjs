// Candidate schema used on local D1 only. This is not a numbered migration.
export const workspaceSchema = [
  `CREATE TABLE workspace_projects (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
    brief TEXT NOT NULL CHECK(length(CAST(brief AS BLOB))<=12000),
    input_version INTEGER NOT NULL CHECK(input_version>=1),
    updated_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE INDEX workspace_project_owner ON workspace_projects(owner,updated_at DESC,id)`,
  `CREATE TABLE workspace_operations (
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
  ) STRICT`,
  `CREATE TRIGGER workspace_operation_write AFTER INSERT ON workspace_operations BEGIN
    INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at)
      SELECT NEW.project_id,NEW.owner,NEW.title,NEW.pending_brief,1,NEW.written_at
      WHERE NEW.kind='create';
    UPDATE workspace_projects
      SET brief=NEW.pending_brief,input_version=NEW.input_version,updated_at=NEW.written_at
      WHERE NEW.kind='save' AND id=NEW.project_id AND owner=NEW.owner
        AND input_version=NEW.input_version-1;
    UPDATE workspace_operations SET pending_brief=NULL
      WHERE owner=NEW.owner AND operation_id=NEW.operation_id;
  END`,
];
