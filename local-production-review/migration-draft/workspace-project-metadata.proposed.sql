-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- Requires lifecycle schema attestation, restore/erasure proof and founder approval.
ALTER TABLE workspace_projects ADD COLUMN metadata_version INTEGER NOT NULL DEFAULT 1 CHECK(metadata_version>=1);

CREATE TABLE workspace_metadata_operations (
    owner TEXT NOT NULL REFERENCES auth_accounts(id),
    operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 65),
    base_version INTEGER NOT NULL CHECK(base_version>=1),
    committed_version INTEGER NOT NULL CHECK(committed_version=base_version+1),
    written_at INTEGER NOT NULL,
    PRIMARY KEY (owner, operation_id)
) STRICT;

CREATE TRIGGER workspace_metadata_operation_commit AFTER INSERT ON workspace_metadata_operations BEGIN
    UPDATE workspace_projects
      SET title=NEW.title,metadata_version=NEW.committed_version
      WHERE id=NEW.project_id AND owner=NEW.owner AND metadata_version=NEW.base_version;
    SELECT RAISE(ABORT,'metadata compare-and-swap failed') WHERE changes()<>1;
END;
