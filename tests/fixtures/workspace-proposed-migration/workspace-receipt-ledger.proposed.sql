-- REVIEW DRAFT ONLY; independent workspace receipt database, not a numbered migration.
-- No production initialization, source IDs, protected account IDs, secrets or traffic.
CREATE TABLE workspace_lifecycle_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    frozen INTEGER NOT NULL CHECK(frozen IN (0,1)),
    role TEXT NOT NULL CHECK(role='workspace_receipt_ledger')
  ) STRICT;

CREATE TABLE workspace_closure_receipts (
    account_id TEXT PRIMARY KEY,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT;

CREATE TRIGGER workspace_closure_receipt_no_replace BEFORE INSERT ON workspace_closure_receipts
    WHEN EXISTS (SELECT 1 FROM workspace_closure_receipts WHERE account_id=NEW.account_id)
    BEGIN SELECT RAISE(ABORT,'workspace closure receipt already exists'); END;

CREATE TRIGGER workspace_closure_receipt_preserve BEFORE UPDATE ON workspace_closure_receipts
    WHEN NEW.account_id IS NOT OLD.account_id OR NEW.closed_at IS NOT OLD.closed_at
      OR (OLD.erased_at IS NOT NULL AND NEW.erased_at IS NOT OLD.erased_at)
    BEGIN SELECT RAISE(ABORT,'workspace closure receipt is immutable'); END;

CREATE TRIGGER workspace_closure_receipt_no_retire BEFORE DELETE ON workspace_closure_receipts
    BEGIN SELECT RAISE(ABORT,'workspace receipt retirement is unavailable'); END;

CREATE TABLE workspace_erasure_authority (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    incarnation TEXT NOT NULL,
    protected_account_id TEXT NOT NULL CHECK(length(protected_account_id)=36)
  ) STRICT;
