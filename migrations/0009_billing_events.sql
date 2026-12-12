-- Stripe webhook idempotency (#117 item 15). PROPOSED, NOT APPLIED.
-- Applying it to any remote database needs the founder's explicit approval
-- for this exact file. Additive only. Depends on 0008 (account_entitlements).
-- Content-free: the Stripe event id, its type and when it arrived.
CREATE TABLE billing_events (
    event_id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    received_at INTEGER NOT NULL
  ) STRICT;
