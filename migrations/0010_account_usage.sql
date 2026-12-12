-- V0.6 per-account plan allowances (#117). PROPOSED, NOT APPLIED.
-- Applying this to any remote database needs the founder's explicit
-- approval for this exact file. Additive only: one new table. Depends on
-- 0007 (auth_accounts), which is applied.
--
-- One row per account, kind and UTC day, holding a count only: no prompts,
-- HTML or personal data. The month total is the sum of that month's days.
-- The shared daily pilot cap (generation_quota) still applies on top.
CREATE TABLE account_usage (
    account_id TEXT NOT NULL REFERENCES auth_accounts(id),
    kind TEXT NOT NULL CHECK (kind IN ('generation', 'rewrite')),
    day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    count INTEGER NOT NULL CHECK (count >= 0),
    PRIMARY KEY (account_id, kind, day)
  ) STRICT;
