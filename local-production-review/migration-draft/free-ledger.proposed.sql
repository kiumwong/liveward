-- LOCAL REVIEW PROPOSAL ONLY. NOT A NUMBERED MIGRATION. DO NOT APPLY REMOTELY.
-- Requires closure/erasure and restore integration, exact schema review, freeze/drain and founder approval.
-- V0.6 per-account plan allowances (#117, #128). PROPOSED, NOT APPLIED.
-- Applying this to any remote database needs the founder's explicit
-- approval for this exact file. Additive only: one new table, an index and
-- triggers. Depends on 0001 (generation_quota), 0007 (auth_accounts,
-- auth_account_sessions), both applied, and 0008 (account_entitlements),
-- proposed. This unapproved draft variant only rehearses the Free reservation
-- boundary. No paid feature, cleanup, release/refund, or route is enabled.
--
-- One row per charged operation, keyed by account and a stable operation
-- key: no prompts, HTML or personal data, only a fingerprint of the input.
-- Usage counts are a projection (rows not released), so there is no
-- separate counter to drift. Kind, day, fingerprint, units, plan and
-- receipt never change; state moves only reserved -> dispatched or
-- reserved -> released, once.
--
-- Retention (PROVISIONAL, Dec 13, #128; to be revisited with the founder
-- before this is applied, wired or charged): rows are kept for the current
-- and previous UTC month only. Deletion is refused except through the
-- privileged cleanup path below: an operator, never the Worker, writes a
-- short-lived grant in account_operations_cleanup and deletes in the same
-- D1 batch (one transaction), then removes the grant. Closed-month cleanup
-- can only reach rows dated before the first day of the previous UTC month,
-- so no open op key or current count changes. Account deletion uses the same
-- path with an account-scoped grant.
CREATE TABLE account_operations (
    account_id TEXT NOT NULL REFERENCES auth_accounts(id),
    op_key TEXT NOT NULL CHECK (length(op_key) BETWEEN 16 AND 128),
    receipt TEXT NOT NULL UNIQUE CHECK (length(receipt) BETWEEN 16 AND 128),
    kind TEXT NOT NULL CHECK (kind IN ('generation', 'refine', 'rewrite')),
    day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
    units INTEGER NOT NULL CHECK (units > 0),
    plan TEXT NOT NULL CHECK (plan IN ('free', 'creator', 'pro')),
    state TEXT NOT NULL CHECK (state IN ('reserved', 'dispatched', 'unknown', 'finished', 'failed_counted', 'released')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    dispatch_key TEXT UNIQUE CHECK (length(dispatch_key) BETWEEN 16 AND 128),
    PRIMARY KEY (account_id, op_key)
  ) STRICT;

CREATE INDEX account_operations_usage ON account_operations(account_id, kind, day, state);

-- Cover one-day shared COUNT/SUM without visiting historical rows.
CREATE INDEX account_operations_shared_day ON account_operations(day, units);

-- One account-wide active operation across dates, sessions and operation types.
CREATE UNIQUE INDEX account_operations_single_active ON account_operations(account_id)
  WHERE state IN ('reserved', 'dispatched', 'unknown');

-- A new operation is charged to the shared daily budget in the same
-- statement (attempts and neurons, as reserveGeneration does), so a shared
-- cap refusal debits neither ledger. Releasing gives back only the account
-- allowance; like today's path, the shared budget is never refunded.
CREATE TRIGGER account_operations_charge AFTER INSERT ON account_operations BEGIN
    INSERT INTO generation_quota(day, count) VALUES (NEW.day, 1), ('!neurons:' || NEW.day, NEW.units)
      ON CONFLICT(day) DO UPDATE SET count = count + excluded.count;
  END;

CREATE TRIGGER account_operations_fixed BEFORE UPDATE ON account_operations
  WHEN NEW.account_id IS NOT OLD.account_id OR NEW.op_key IS NOT OLD.op_key
    OR NEW.receipt IS NOT OLD.receipt OR NEW.kind IS NOT OLD.kind OR NEW.day IS NOT OLD.day
    OR NEW.fingerprint IS NOT OLD.fingerprint OR NEW.units IS NOT OLD.units
    OR NEW.plan IS NOT OLD.plan OR NEW.created_at IS NOT OLD.created_at
    OR NOT (
      (OLD.state = 'reserved' AND NEW.state = 'dispatched' AND OLD.dispatch_key IS NULL
        AND (NEW.dispatch_key IS NOT NULL OR OLD.plan <> 'free' OR OLD.kind = 'rewrite'))
      OR (OLD.state = 'reserved' AND NEW.state = 'released' AND NEW.dispatch_key IS OLD.dispatch_key)
      OR (OLD.state = 'dispatched' AND NEW.state IN ('unknown', 'finished', 'failed_counted')
        AND NEW.dispatch_key IS OLD.dispatch_key)
      OR (OLD.state = 'unknown' AND NEW.state IN ('finished', 'failed_counted')
        AND NEW.dispatch_key IS OLD.dispatch_key)
    )
  BEGIN
    SELECT RAISE(ABORT, 'account operation is immutable');
  END;

-- Cleanup grants. Written only by the operator runbook (docs/V0.6-plans.md),
-- inside the same batch as the delete. D1 has no roles, so "privileged" is
-- enforced by the Worker never referencing this table (a test checks src/).
CREATE TABLE account_operations_cleanup (
    scope TEXT PRIMARY KEY CHECK (
      scope = 'closed_months' OR (scope GLOB 'account:*' AND length(scope) > 8)
    ),
    created_at INTEGER NOT NULL
  ) STRICT;

CREATE TRIGGER account_operations_kept BEFORE DELETE ON account_operations
  WHEN OLD.state IN ('reserved', 'dispatched', 'unknown') OR NOT (
    (OLD.day < date('now', 'start of month', '-1 month')
      AND EXISTS (SELECT 1 FROM account_operations_cleanup WHERE scope = 'closed_months'))
    OR EXISTS (SELECT 1 FROM account_operations_cleanup WHERE scope = 'account:' || OLD.account_id)
  )
  BEGIN
    SELECT RAISE(ABORT, 'account operations are kept');
  END;

