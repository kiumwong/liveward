-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- Requires lifecycle schema attestation, restore/erasure proof and founder approval.
ALTER TABLE workspace_projects ADD COLUMN metadata_version INTEGER NOT NULL DEFAULT 1 CHECK(metadata_version>=1);

CREATE TABLE workspace_metadata_operations (
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'rename' CHECK(kind IN ('rename','cancel')),
    title TEXT,
    base_version INTEGER NOT NULL CHECK(base_version>=1),
    committed_version INTEGER NOT NULL,
    written_at INTEGER NOT NULL,
    CHECK((kind='rename' AND title IS NOT NULL AND length(title) BETWEEN 1 AND 65 AND committed_version=base_version+1)
       OR (kind='cancel' AND title IS NULL AND committed_version=base_version)),
    PRIMARY KEY (owner, operation_id)
) STRICT;

CREATE TRIGGER workspace_metadata_operation_commit AFTER INSERT ON workspace_metadata_operations
WHEN NEW.kind='rename' BEGIN
    UPDATE workspace_projects
      SET title=NEW.title,metadata_version=NEW.committed_version
      WHERE id=NEW.project_id AND owner=NEW.owner AND metadata_version=NEW.base_version;
    SELECT RAISE(ABORT,'metadata compare-and-swap failed') WHERE changes()<>1;
END;

-- Preserve receipts while the project exists. The only supported retirement
-- is a project/owner erase; SQLite applies parent deletion before the cascade.
CREATE TRIGGER workspace_metadata_operation_immutable BEFORE UPDATE ON workspace_metadata_operations BEGIN
    SELECT RAISE(ABORT,'metadata receipt is immutable');
END;

CREATE TRIGGER workspace_metadata_operation_no_retire BEFORE DELETE ON workspace_metadata_operations
WHEN EXISTS (SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
BEGIN
    SELECT RAISE(ABORT,'metadata receipt belongs to a live project');
END;

-- The existing erasure transaction deletes projects first. Explicitly
-- refuse deletion of an account if any metadata receipt remains.
CREATE TRIGGER workspace_metadata_erasure_guard BEFORE DELETE ON auth_accounts
WHEN EXISTS (SELECT 1 FROM workspace_metadata_operations WHERE owner=OLD.id)
BEGIN
    SELECT RAISE(ABORT,'workspace metadata erasure incomplete');
END;
