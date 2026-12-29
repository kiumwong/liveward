-- Undoes migrations/0013_publication.sql. Erases every publishing record, so
-- unpublish every site first. The founder approves any run on the live database.
DROP TRIGGER publication_account_delete_guard;
DROP TRIGGER publication_project_delete_guard;
DROP INDEX publications_unserved;
DROP INDEX publications_unfinished;
DROP TABLE publication_closures;
DROP TABLE ownership_transfers;
DROP TABLE publication_artifacts;
DROP TABLE publication_ops;
DROP TABLE publications;
DROP VIEW revisions;
DROP VIEW projects;
