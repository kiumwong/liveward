-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- Owner store half of publishing (#62), applied after workspace-schema.proposed.sql.
-- Requires closure/erasure integration, exact schema review and founder approval.
CREATE VIEW projects AS SELECT id AS project_id, owner FROM workspace_projects;

CREATE VIEW revisions AS
    SELECT project_id, id AS revision_id,
      CASE WHEN json_extract(content,'$.documentContractVersion')=1
        THEN json_extract(content,'$.html') ELSE content END AS html
    FROM workspace_revisions;

CREATE TABLE publications (
  project_id TEXT PRIMARY KEY, site_id TEXT NOT NULL UNIQUE,
  epoch INTEGER NOT NULL CHECK (epoch >= 0), desired_revision TEXT,
  taken_down INTEGER NOT NULL DEFAULT 0 CHECK (taken_down IN (0, 1)),
  confirmed_epoch INTEGER NOT NULL DEFAULT 0, confirmed_revision TEXT, confirmed_state TEXT,
  served_epoch INTEGER NOT NULL DEFAULT 0, served_revision TEXT, served_state TEXT,
  served_at INTEGER, closed_epoch INTEGER, job_at INTEGER NOT NULL DEFAULT 0);

CREATE INDEX publications_unfinished ON publications (job_at, project_id)
  WHERE confirmed_epoch < epoch;

CREATE INDEX publications_unserved ON publications (job_at, project_id)
  WHERE served_epoch < confirmed_epoch;

CREATE TABLE publication_ops (
  op_key TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('publish','unpublish')), revision_id TEXT,
  site_id TEXT NOT NULL, epoch INTEGER NOT NULL, expected_epoch INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','superseded')),
  artifact_digest TEXT, PRIMARY KEY (owner, op_key),
  CHECK ((kind = 'publish') = (artifact_digest IS NOT NULL)));

CREATE TABLE publication_artifacts (
  owner TEXT NOT NULL, op_key TEXT NOT NULL, project_id TEXT NOT NULL,
  epoch INTEGER NOT NULL, html TEXT NOT NULL, PRIMARY KEY (owner, op_key));

CREATE TABLE ownership_transfers (
  transfer_key TEXT PRIMARY KEY, project_id TEXT NOT NULL, from_owner TEXT NOT NULL,
  to_owner TEXT NOT NULL, site_id TEXT, epoch INTEGER,
  state TEXT NOT NULL CHECK (state IN ('new', 'recorded')));

CREATE TABLE publication_closures (
  owner TEXT PRIMARY KEY, closed_at INTEGER NOT NULL);

CREATE TRIGGER publication_project_delete_guard BEFORE DELETE ON workspace_projects
    WHEN EXISTS (SELECT 1 FROM publications x WHERE x.project_id=OLD.id AND x.epoch > 0 AND NOT (x.served_epoch = x.epoch AND x.served_state IN ('revoked', 'blocked')))
    BEGIN SELECT RAISE(ABORT,'site removal is not confirmed'); END;

CREATE TRIGGER publication_account_delete_guard BEFORE DELETE ON auth_accounts
    WHEN EXISTS (SELECT 1 FROM publication_ops WHERE owner=OLD.id)
      AND NOT EXISTS (SELECT 1 FROM publication_closures WHERE owner=OLD.id)
    BEGIN SELECT RAISE(ABORT,'account sites are not closed'); END;
