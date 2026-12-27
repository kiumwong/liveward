-- REVIEW DRAFT ONLY: source workspace lifecycle expansion, not a numbered migration.
-- Apply only after verified compatible workspace/Free ledger DDL, external ingress/drain, explicit approval.
CREATE TABLE workspace_erasure_authority (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    incarnation TEXT NOT NULL,
    protected_account_id TEXT NOT NULL CHECK(length(protected_account_id)=36)
  ) STRICT;

CREATE TABLE workspace_erasure_receipts (
    account_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    incarnation TEXT,
    restore_run_id TEXT,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    committed_at INTEGER NOT NULL CHECK(committed_at>=closed_at),
    CHECK ((incarnation IS NULL) <> (restore_run_id IS NULL))
  ) STRICT;

CREATE TRIGGER workspace_erasure_evidence_immutable BEFORE UPDATE ON workspace_erasure_receipts
    BEGIN SELECT RAISE(ABORT,'workspace erasure evidence is immutable'); END;

CREATE TRIGGER workspace_erasure_source_guard BEFORE INSERT ON workspace_erasure_receipts BEGIN
    SELECT RAISE(ABORT,'workspace erasure source prerequisites not met')
    WHERE NEW.committed_at<>unixepoch() OR NOT EXISTS (
      SELECT 1 FROM deployment_identity d
      JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
      JOIN auth_accounts a ON a.id=NEW.account_id
      JOIN public_account_erasure_queue q ON q.account_id=a.id
      WHERE d.singleton=1 AND d.id=NEW.source_id
        AND a.id<>h.protected_account_id AND a.active=0 AND a.issuer='https://accounts.google.com'
        AND q.closed_at=NEW.closed_at
        AND (
          (NEW.incarnation=h.incarnation AND NEW.restore_run_id IS NULL
             AND d.restore_ready=1 AND q.eligible_at<=unixepoch() AND q.retry_after<=unixepoch())
          OR (NEW.incarnation IS NULL AND d.restore_ready=0 AND EXISTS (
             SELECT 1 FROM workspace_restore_run r JOIN workspace_restore_receipts c ON c.run_id=r.run_id
             WHERE r.singleton=1 AND r.source_id=d.id AND r.run_id=NEW.restore_run_id
               AND c.account_id=a.id AND c.closed_at=NEW.closed_at AND c.erased_at IS NOT NULL))
        )
        AND NOT EXISTS (SELECT 1 FROM auth_account_sessions s WHERE s.account_id=a.id
          AND (s.revoked<>1 OR NOT EXISTS (
            SELECT 1 FROM public_oauth_session_links l JOIN public_oauth_flows f ON f.state_digest=l.state_digest
            WHERE l.digest=s.digest AND f.phase=3 AND f.verifier='' AND f.nonce='')))
        AND NOT EXISTS (SELECT 1 FROM account_operations o WHERE o.account_id=a.id
          AND o.state IN ('reserved','dispatched','unknown'))
    );
  END;

CREATE TRIGGER workspace_erasure_commit AFTER INSERT ON workspace_erasure_receipts BEGIN
    INSERT INTO account_operations_cleanup(scope,created_at)
      VALUES ('account:'||NEW.account_id,NEW.committed_at*1000);
    DELETE FROM account_operations WHERE account_id=NEW.account_id;
    DELETE FROM workspace_projects WHERE owner=NEW.account_id;
    INSERT INTO public_account_erasure_write(account_id) VALUES (NEW.account_id);
    DELETE FROM account_operations_cleanup WHERE scope='account:'||NEW.account_id;
    SELECT RAISE(ABORT,'workspace erasure incomplete') WHERE
      EXISTS (SELECT 1 FROM auth_accounts WHERE id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM auth_account_sessions WHERE account_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM public_account_erasure_queue WHERE account_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_projects WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_revisions WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_operations WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_draft_operations WHERE owner=NEW.account_id) OR
      EXISTS (SELECT 1 FROM workspace_revision_usage WHERE scope='account' AND scope_id=NEW.account_id) OR
      EXISTS (SELECT 1 FROM account_operations WHERE account_id=NEW.account_id);
  END;

CREATE TRIGGER workspace_erasure_project_cleanup_guard AFTER DELETE ON workspace_projects
    WHEN EXISTS (SELECT 1 FROM account_operations_cleanup WHERE scope='account:'||OLD.owner)
    BEGIN
      SELECT RAISE(ABORT,'workspace project accounting remains') WHERE
        EXISTS (SELECT 1 FROM workspace_revision_usage WHERE scope='project' AND scope_id=OLD.id);
    END;

CREATE TABLE workspace_restore_run (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    artifact_digest TEXT NOT NULL
  ) STRICT;

CREATE TABLE workspace_restore_receipts (
    account_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT;

CREATE TRIGGER workspace_restore_evidence_immutable BEFORE UPDATE ON workspace_restore_receipts
    BEGIN SELECT RAISE(ABORT,'workspace restore evidence is immutable'); END;

CREATE TRIGGER workspace_restore_source_guard BEFORE INSERT ON workspace_restore_receipts BEGIN
    SELECT RAISE(ABORT,'workspace restore source prerequisites not met')
    WHERE NEW.closed_at>unixepoch() OR NEW.erased_at>unixepoch() OR NOT EXISTS (
      SELECT 1 FROM deployment_identity d
      JOIN workspace_restore_run r ON r.singleton=1 AND r.source_id=d.id
      JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
      WHERE d.singleton=1 AND d.restore_ready=0 AND r.run_id=NEW.run_id
        AND h.protected_account_id<>NEW.account_id
        AND (NEW.erased_at IS NOT NULL OR EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id))
        AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE id=NEW.account_id
          AND issuer<>'https://accounts.google.com')
        AND NOT EXISTS (SELECT 1 FROM public_account_erasure_queue
          WHERE account_id=NEW.account_id AND closed_at<NEW.closed_at)
        AND (NEW.erased_at IS NULL OR NOT EXISTS (
          SELECT 1 FROM account_operations WHERE account_id=NEW.account_id
            AND state IN ('reserved','dispatched','unknown')))
    );
  END;

CREATE TRIGGER workspace_restore_apply AFTER INSERT ON workspace_restore_receipts BEGIN
    UPDATE auth_account_sessions SET revoked=1 WHERE account_id=NEW.account_id;
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest IN (
      SELECT l.state_digest FROM public_oauth_session_links l JOIN auth_account_sessions s
      ON s.digest=l.digest WHERE s.account_id=NEW.account_id);
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    UPDATE auth_accounts SET active=0 WHERE id=NEW.account_id;
    INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at)
      SELECT NEW.account_id,NEW.closed_at,unixepoch()+660
      WHERE EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id)
      ON CONFLICT(account_id) DO UPDATE SET closed_at=excluded.closed_at,
        eligible_at=max(public_account_erasure_queue.eligible_at,excluded.eligible_at);
    INSERT INTO workspace_erasure_receipts(account_id,source_id,restore_run_id,closed_at,committed_at)
      SELECT NEW.account_id,source_id,run_id,NEW.closed_at,unixepoch()
      FROM workspace_restore_run
      WHERE singleton=1 AND run_id=NEW.run_id AND NEW.erased_at IS NOT NULL
        AND EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id);
  END;
