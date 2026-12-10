// Candidate schema for section revisions (#117 item 10), local D1 only.
// Not a numbered migration: applying it remotely needs founder approval.
export const sectionRevisionSchema = [
  `CREATE TABLE workspace_revisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    owner TEXT NOT NULL,
    parent_id TEXT REFERENCES workspace_revisions(id),
    operation_id TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 2 AND 65536),
    created_at INTEGER NOT NULL,
    UNIQUE(owner, operation_id)
  ) STRICT`,
  `CREATE INDEX workspace_revisions_project ON workspace_revisions(project_id, created_at)`,
  // Immutable history: revisions are never changed or removed in place.
  `CREATE TRIGGER workspace_revisions_no_update BEFORE UPDATE ON workspace_revisions
    BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END`,
  `CREATE TRIGGER workspace_revisions_no_delete BEFORE DELETE ON workspace_revisions
    BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END`,
  `CREATE TABLE workspace_drafts (
    project_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    revision_id TEXT NOT NULL REFERENCES workspace_revisions(id),
    version INTEGER NOT NULL CHECK(version>=1),
    updated_at INTEGER NOT NULL
  ) STRICT`,
  // Applying a revision moves the draft pointer in the same statement.
  `CREATE TRIGGER workspace_revisions_advance AFTER INSERT ON workspace_revisions BEGIN
    INSERT INTO workspace_drafts(project_id, owner, revision_id, version, updated_at)
      VALUES (NEW.project_id, NEW.owner, NEW.id, 1, NEW.created_at)
      ON CONFLICT(project_id) DO UPDATE SET
        revision_id=excluded.revision_id, version=workspace_drafts.version+1,
        updated_at=excluded.updated_at
      WHERE workspace_drafts.owner=NEW.owner AND workspace_drafts.revision_id=NEW.parent_id;
  END`,
];
