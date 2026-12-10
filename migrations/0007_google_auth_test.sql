CREATE TABLE auth_google_flows (
    state_digest TEXT PRIMARY KEY, browser_digest TEXT NOT NULL UNIQUE,
    previous_digest TEXT, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
    expires_at INTEGER NOT NULL, phase INTEGER NOT NULL CHECK (phase IN (0, 1, 2)),
    next_digest TEXT
  ) STRICT;

CREATE TABLE auth_accounts (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    UNIQUE (issuer, subject)
  ) STRICT;

CREATE TABLE auth_account_sessions (
    digest TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES auth_accounts(id),
    expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL CHECK (revoked IN (0, 1))
  ) STRICT;

CREATE TABLE auth_login_write (
    digest TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
    candidate TEXT NOT NULL, previous_digest TEXT, expires_at INTEGER NOT NULL,
    flow_digest TEXT NOT NULL
  ) STRICT;

CREATE TRIGGER auth_login_commit AFTER INSERT ON auth_login_write BEGIN
    INSERT INTO auth_accounts(id, issuer, subject, active)
      VALUES (NEW.candidate, NEW.issuer, NEW.subject, 1)
      ON CONFLICT(issuer, subject) DO NOTHING;
    INSERT INTO auth_account_sessions(digest, account_id, expires_at, revoked)
      SELECT NEW.digest, id, NEW.expires_at, 0 FROM auth_accounts
        WHERE issuer=NEW.issuer AND subject=NEW.subject AND active=1;
    UPDATE auth_account_sessions SET revoked=1 WHERE digest=NEW.previous_digest;
    UPDATE auth_google_flows SET phase=2, next_digest=NEW.digest, verifier='', nonce=''
      WHERE state_digest=NEW.flow_digest AND phase=1;
    DELETE FROM auth_login_write WHERE digest=NEW.digest;
  END;
