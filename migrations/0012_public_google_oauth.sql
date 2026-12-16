-- Additive public Google OAuth schema; requires canonical auth migration 0007.
-- Remote application requires explicit release approval; public mode remains off.
CREATE TABLE public_oauth_challenges (
    intent TEXT PRIMARY KEY, browser_digest TEXT NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0,1)),
    CHECK (expires_at > issued_at AND expires_at-issued_at <= 300000)
  ) STRICT;

CREATE TABLE public_oauth_flows (
    state_digest TEXT PRIMARY KEY, challenge_intent TEXT NOT NULL UNIQUE,
    token_digest TEXT NOT NULL UNIQUE, browser_digest TEXT NOT NULL,
    verifier TEXT NOT NULL, nonce TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    phase INTEGER NOT NULL DEFAULT 0 CHECK (phase IN (0,1,2,3)),
    CHECK (expires_at > created_at AND expires_at-created_at <= 600000)
  ) STRICT;

CREATE INDEX public_oauth_created ON public_oauth_flows(created_at);

CREATE INDEX public_oauth_browser_created ON public_oauth_flows(browser_digest,created_at);

CREATE TABLE auth_google_profiles (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id) ON DELETE CASCADE,
    profile_json TEXT NOT NULL CHECK (json_valid(profile_json) AND json_type(profile_json)='object'),
    first_public_login_at INTEGER NOT NULL,
    last_public_login_at INTEGER NOT NULL
  ) STRICT;

CREATE TABLE public_oauth_session_links (
    state_digest TEXT PRIMARY KEY REFERENCES public_oauth_flows(state_digest),
    digest TEXT NOT NULL UNIQUE REFERENCES auth_account_sessions(digest)
  ) STRICT;

CREATE TABLE public_oauth_login_write (
    state_digest TEXT PRIMARY KEY, browser_digest TEXT NOT NULL,
    digest TEXT NOT NULL, subject TEXT NOT NULL, candidate TEXT NOT NULL,
    expires_at INTEGER NOT NULL, profile_json TEXT NOT NULL
  ) STRICT;

CREATE TRIGGER public_oauth_login_commit AFTER INSERT ON public_oauth_login_write BEGIN
    INSERT INTO auth_accounts(id,issuer,subject,active)
      VALUES (NEW.candidate,'https://accounts.google.com',NEW.subject,1)
      ON CONFLICT(issuer,subject) DO NOTHING;
    INSERT INTO auth_google_profiles(account_id,profile_json,first_public_login_at,last_public_login_at)
      SELECT id,NEW.profile_json,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)
      FROM auth_accounts WHERE issuer='https://accounts.google.com' AND subject=NEW.subject AND active=1
      ON CONFLICT(account_id) DO UPDATE SET profile_json=excluded.profile_json,last_public_login_at=excluded.last_public_login_at;
    INSERT INTO auth_account_sessions(digest,account_id,expires_at,revoked)
      SELECT NEW.digest,id,NEW.expires_at,0 FROM auth_accounts
      WHERE issuer='https://accounts.google.com' AND subject=NEW.subject AND active=1;
    INSERT INTO public_oauth_session_links(state_digest,digest) VALUES (NEW.state_digest,NEW.digest);
    UPDATE public_oauth_flows SET phase=2,verifier='',nonce='' WHERE state_digest=NEW.state_digest;
    DELETE FROM public_oauth_login_write WHERE state_digest=NEW.state_digest;
  END;

CREATE INDEX public_oauth_challenge_issued ON public_oauth_challenges(issued_at);

CREATE INDEX public_oauth_challenge_browser_issued ON public_oauth_challenges(browser_digest,issued_at);

CREATE INDEX public_oauth_flow_expiry ON public_oauth_flows(expires_at);

CREATE TABLE public_oauth_cleanup_sessions (digest TEXT PRIMARY KEY) STRICT;

CREATE TABLE public_account_erasure_queue (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id),
    closed_at INTEGER NOT NULL,
    eligible_at INTEGER NOT NULL,
    retry_after INTEGER NOT NULL DEFAULT 0
  ) STRICT;

CREATE INDEX public_account_erasure_due ON public_account_erasure_queue(retry_after,eligible_at);

CREATE TABLE public_account_erasure_write (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id)
  ) STRICT;

CREATE TRIGGER public_account_erasure_commit AFTER INSERT ON public_account_erasure_write BEGIN
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    DELETE FROM public_oauth_session_links WHERE digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    DELETE FROM auth_account_sessions WHERE account_id=NEW.account_id;
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    DELETE FROM public_account_erasure_queue WHERE account_id=NEW.account_id;
    DELETE FROM public_account_erasure_write WHERE account_id=NEW.account_id;
    DELETE FROM auth_accounts WHERE id=NEW.account_id AND active=0;
  END;

CREATE TABLE public_account_closure_write (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id)
  ) STRICT;

CREATE TRIGGER public_account_closure_commit AFTER INSERT ON public_account_closure_write BEGIN
    UPDATE auth_accounts SET active=0 WHERE id=NEW.account_id;
    UPDATE auth_account_sessions SET revoked=1 WHERE account_id=NEW.account_id;
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest IN (
      SELECT l.state_digest FROM public_oauth_session_links l
      JOIN auth_account_sessions s ON s.digest=l.digest WHERE s.account_id=NEW.account_id);
    INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at)
      VALUES (NEW.account_id,unixepoch(),unixepoch()+660);
    DELETE FROM public_account_closure_write WHERE account_id=NEW.account_id;
  END;

CREATE TABLE public_account_reconfirmation (
    session_digest TEXT PRIMARY KEY REFERENCES auth_account_sessions(digest) ON DELETE CASCADE,
    state_digest TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    phase INTEGER NOT NULL DEFAULT 0 CHECK (phase IN (0,1,2,3)),
    CHECK (expires_at=started_at+300)
  ) STRICT;

CREATE INDEX public_account_reconfirmation_expiry ON public_account_reconfirmation(expires_at);

CREATE TABLE deployment_identity (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    id TEXT NOT NULL,
    restore_ready INTEGER NOT NULL DEFAULT 0 CHECK(restore_ready IN (0,1))
  ) STRICT;
