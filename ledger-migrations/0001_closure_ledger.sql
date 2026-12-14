-- Apply only to the separate verified closure ledger database. No seeded control row.

CREATE TABLE closure_reconcile_cursor (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    cursor TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0,
    sweep_failed INTEGER NOT NULL DEFAULT 0 CHECK(sweep_failed IN (0,1))
  ) STRICT;

CREATE TABLE closure_lifecycle_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    frozen INTEGER NOT NULL DEFAULT 1 CHECK(frozen IN (0,1))
  ) STRICT;

CREATE TABLE closure_restore_ledger (
    account_id TEXT PRIMARY KEY,
    closed_at INTEGER NOT NULL,
    erased_at INTEGER,
    CHECK (erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT;

CREATE INDEX closure_ledger_expiry ON closure_restore_ledger(erased_at);
