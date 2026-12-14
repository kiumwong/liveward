# Public Google sign-in: launch preflight (draft)

Owner: ChatGPT. This is a read-only operator contract, not a public endpoint or automatic release authority. The preflight module checks configuration categories and requires external evidence. It does not retrieve secret values into reports, provision databases, change runtime flags, or activate public sign-in.

## V0.5.7 sign-in-only release (founder direction, December 14)

Public Google registration, persistent sessions, profile, logout and abuse protection only. Self-service closure, automated account erasure, separate ledger and recovery automation are deferred to V0.6.0. Use `inspectAuthLaunch(env, evidence, "signin-only")` with a proposed configuration snapshot; the default full-scope preflight remains unchanged.

- Set Google mode to public and public Google auth and public auth cleanup switches to true only after authorization. Keep closure and lifecycle maintenance switches false or unset. No closure ledger, erasure or reconciliation trigger is required for this scope.
- Retain the single hourly authentication cleanup trigger (`17 * * * *` UTC) and approved 24-hour attempt and seven-day expired-session retention; prove the hosted tick works. Existing migration 0012 includes the reconfirmation table required by cleanup. Do not edit or partially apply this reviewed migration; its dormant closure objects are not activation.
- Verify the exact source schema, existing Google callback allowlist, actual Turnstile challenge, bounded admission policy, free capacity, and independently accepted hosted sign-in/logout. No customer project or generation entitlement is granted.
- Publish an accurate privacy notice only with a verified request intake and tested manual request procedure, including ownership verification, revocation, dependency inspection, minimal request records, and safeguards for backups. Do not promise automated erasure. The manual procedure is a launch gate, not a waiver.
- Before live changes, obtain explicit migration and activation authorization. Preserve existing credentials and verify rollback. Public sign-in remains off until all gates pass.

## Full account lifecycle configuration proposal (V0.6.0 follow-up)

Keep Google mode in test and public auth disabled until explicit activation approval. Inspect a **proposed** configuration snapshot with public mode and all four switches set to true: PUBLIC_GOOGLE_AUTH_ENABLED, PUBLIC_ACCOUNT_CLOSURE_ENABLED, PUBLIC_AUTH_CLEANUP_ENABLED and ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED. Verify the existing protected Google test subject without recording its value. Never change live flags to obtain a ready result. Preserve existing Google and AI credentials and runtime configuration. Proposed initial admission window is one hour, with at most 20 starts and 30 challenges globally, 4 per browser, and 10 active starts. These are conservative proposed launch limits, not a founder-approved production rate policy. Hourly retention batches can process up to 50 per category; monitor backlog and actual account-wide quota. Use 24-hour OAuth attempt retention and 168-hour expired public-session retention, as approved.

Run three distinct cron triggers at minute 17, 37 and 57 UTC. The first is retention, then erasure, then reconciliation. Do not enable any trigger until verified bindings, approved configuration, drain and restore evidence, and independent acceptance are available.

## Required evidence before activation

- Verify separate physical D1 database IDs, schema, cursor and marker rows, free resource and query headroom, and reviewed migrations. The same dependency fence used by the closure runtime must pass; do not enable account-owned workspace, entitlement or operation schemas before integrated erasure is accepted. Do not rely on binding object identity alone. Provision only after authorization.
- Verify real Google and Turnstile configuration, both OAuth callback allowlists, fresh signed authentication evidence for closure, and hosted end-to-end smoke using an authorized test identity. Record separate evidence of hosted closure and scheduled maintenance, actual free capacity and founder-approved admission policy. Never paste credentials into GitHub.
- Verify the operator restore procedure, provider-compatible D1 queries and data dependency inventory in a non-production drill. Never restore the live source for a test.
- Verify an accessible privacy notice with actual support/deletion request channel and implemented retention, plus independent security and UX acceptance for the exact candidate.
- Review the live deployment, rollback controls and approved release scope. A ready preflight result is evidence, not authorization. No provider sign-in, account closure route, or schedule activation is performed by the module.

## Current read-only account evidence

The December 13 ET preflight found one D1 database, one Worker, no active cron triggers, Google mode test and no independent ledger or Turnstile bindings. Resource counts leave headroom, but hosted provider/restore checks and ledger provisioning are still outstanding. No spending or production changes were initiated.
