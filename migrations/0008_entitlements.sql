-- V0.6 plans and entitlements (#117 item 14). PROPOSED, NOT APPLIED.
-- Applying this to any remote database needs the founder's explicit
-- approval for this exact file. Additive only: one new table, no change to
-- existing tables. Depends on 0007 (auth_accounts), which is applied.
--
-- One row per account with a paid plan. No row means the Free plan. The
-- row is written only by the Stripe webhook (item 15, test mode first) or
-- by a founder grant. It holds no card data; the Stripe customer and
-- subscription ids are personal data linked to the account. There is no
-- ON DELETE CASCADE: D1 enforces foreign keys, so the account-deletion path
-- (not built yet) must delete this row in the same batch, before the
-- auth_accounts row. current_period_end and updated_at are epoch
-- milliseconds (UTC).
CREATE TABLE account_entitlements (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id),
    plan TEXT NOT NULL CHECK (plan IN ('creator', 'pro')),
    status TEXT NOT NULL CHECK (status IN ('active', 'trialing', 'past_due', 'canceled')),
    source TEXT NOT NULL CHECK (source IN ('stripe_test', 'stripe_live', 'founder')),
    current_period_end INTEGER NOT NULL CHECK (current_period_end > 0),
    stripe_customer TEXT,
    stripe_subscription TEXT,
    updated_at INTEGER NOT NULL
  ) STRICT;

-- Lookups by Stripe id (webhook support, refunds, disputes). A subscription
-- belongs to exactly one account.
CREATE UNIQUE INDEX account_entitlements_subscription
    ON account_entitlements(stripe_subscription)
    WHERE stripe_subscription IS NOT NULL;
CREATE INDEX account_entitlements_customer
    ON account_entitlements(stripe_customer)
    WHERE stripe_customer IS NOT NULL;
