// Candidate schema for section revisions (#117 item 10), local D1 only, on
// top of #114's workspaceSchema. Not a numbered migration: applying it
// remotely needs founder approval, and the retention policy must be agreed
// first (docs/V0.6-section-revisions.md).
export const sectionRevisionSchema = [
  // The one canonical draft pointer lives on the project (LW118-REVIEW-01).
  `ALTER TABLE workspace_projects ADD COLUMN revision_id TEXT`,
  `ALTER TABLE workspace_projects ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0 CHECK(draft_version>=0)`,
  `CREATE TABLE workspace_revisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    parent_id TEXT,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 2 AND 960128),
    created_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE INDEX workspace_revisions_project ON workspace_revisions(project_id, created_at)`,
  // Content is immutable while it exists; deletion follows the project
  // (cascade) so required deletion is never blocked.
  `CREATE TRIGGER workspace_revisions_no_update BEFORE UPDATE ON workspace_revisions
    BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END`,
  // One row per Apply or Undo: the operation's own committed outcome.
  `CREATE TABLE workspace_draft_operations (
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
  ) STRICT`,
  // Commits the operation in the same statement that records it. The final
  // check aborts the whole statement if the compare-and-swap didn't land,
  // so an outcome row can never describe a write that didn't happen.
  `CREATE TRIGGER workspace_draft_operation_commit AFTER INSERT ON workspace_draft_operations BEGIN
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
  END`,
];
