// Unmounted draft closure primitive. No public HTTP route or production activation.
// Caller must have completed a separate identity reconfirmation and policy approval.
// Retains canonical identity as an inactive fence; not full account erasure.
export const publicClosureSchema = [
  `CREATE TABLE public_account_closure_write (
    account_id TEXT PRIMARY KEY REFERENCES auth_accounts(id)
  ) STRICT`,
  `CREATE TRIGGER public_account_closure_commit AFTER INSERT ON public_account_closure_write BEGIN
    UPDATE auth_accounts SET active=0 WHERE id=NEW.account_id;
    UPDATE auth_account_sessions SET revoked=1 WHERE account_id=NEW.account_id;
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest IN (
      SELECT l.state_digest FROM public_oauth_session_links l
      JOIN auth_account_sessions s ON s.digest=l.digest WHERE s.account_id=NEW.account_id);
    DELETE FROM public_account_closure_write WHERE account_id=NEW.account_id;
  END`,
];

const digest = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";

export async function closePublicAccount(db, context) {
  const { sessionDigest, verifiedSubject, protectedSubject, approved, confirmed } = context ?? {};
  if (
    approved !== true ||
    confirmed !== true ||
    typeof sessionDigest !== "string" ||
    !digest.test(sessionDigest) ||
    typeof verifiedSubject !== "string" ||
    !verifiedSubject ||
    typeof protectedSubject !== "string" ||
    !protectedSubject ||
    verifiedSubject === protectedSubject
  )
    return false;
  try {
    // A single write and trigger, fenced by DB time and the verified subject.
    // Refuse non-public session history and known future dependency schemas.
    // This conservative fence is removed only by a reviewed integrated erasure transaction.
    const result = await db
      .prepare(
        `INSERT INTO public_account_closure_write(account_id)
        SELECT a.id FROM auth_accounts a
        JOIN auth_account_sessions s ON s.account_id=a.id
        JOIN public_oauth_session_links l ON l.digest=s.digest
        JOIN public_oauth_flows f ON f.state_digest=l.state_digest
        WHERE s.digest=?1 AND a.issuer='https://accounts.google.com'
          AND a.subject=?2 AND a.subject<>?3 AND a.active=1
          AND s.revoked=0 AND s.expires_at>${now} AND f.phase=2
          AND EXISTS (SELECT 1 FROM public_account_reconfirmation p
            WHERE p.session_digest=s.digest AND p.subject=a.subject AND p.phase=2
              AND p.expires_at>unixepoch())
          AND NOT EXISTS (
            SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN (
              'account_entitlements','billing_events','account_operations',
              'workspace_projects','workspace_operations','workspace_revisions'
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM pragma_table_info('sites') WHERE name IN ('owner','account_id','owner_id')
          )
          AND NOT EXISTS (
            SELECT 1 FROM auth_account_sessions other
            WHERE other.account_id=a.id AND NOT EXISTS (
              SELECT 1 FROM public_oauth_session_links p WHERE p.digest=other.digest
            )
          )
        RETURNING account_id`,
      )
      .bind(sessionDigest, verifiedSubject, protectedSubject)
      .all();
    return result?.success === true && result.results?.length === 1;
  } catch {
    return false;
  }
}
