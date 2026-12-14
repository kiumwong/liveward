# Google sign-in profile requirements (founder approved, Dec 13, 2026 ET)

Public sign-in requests openid email profile; controlled testing remains openid-only.
Persist only the stable issuer/subject and allowlisted optional Google profile claims:
email, email_verified, name, given_name, family_name, picture (HTTPS URL, not image bytes),
hd (Workspace domain), locale (language tag). Missing/invalid values become null.
A successful public login updates the profile snapshot in the same atomic D1 trigger
as account reuse and session creation. Record first and latest public login timestamps.
Never link accounts by email, grant roles by domain, infer location from locale,
or log/store raw provider payloads, ID/access/refresh tokens. No People API or additional scope.
Public authenticated session response exposes only name, email, verification, domain and locale to the same-origin session owner. Studio renders these as text, clears them on logout/unknown state, and does not fetch the stored picture URL or expose provider identifiers. Other claims remain server-side.
Privacy notice, retention periods, account deletion, independent reviews and exact-head CI
are required before public activation. No remote migration or additional spend authorized.

## Scheduled cleanup (draft)

Hourly Worker cron, one transaction of at most 50 records per statement. Disabled unless PUBLIC_AUTH_CLEANUP_ENABLED is true and explicit retention-hour settings pass bounds. Session retention is measured from expiry, not logout, to preserve replay/provenance and avoid deleting controlled sessions. Proposed 48h attempts and 168h sessions are test values only. No account/profile deletion by this job. No deployed schedule or production retention promise until policy, independent review and release approval.

## Account closure transaction (draft)

The unmounted server-only transaction closes a recently issued public account session after a confirmed identity check, revokes all sessions, removes Google profile data, and retains the inactive canonical identity to fence concurrent callbacks. It is not a complete account deletion flow. No public route or UI is exposed. The identity reconfirmation flow, protected-account inventory, account/project/site/billing dependency handling, final erasure or justified tombstone retention, backups, privacy notice and founder policy approval must be completed before activation.

## Identity reconfirmation verifier (draft)

Deletion requires a separate short-lived server-owned intent bound to the existing public session and exact Google subject. The verifier accepts only cryptographically verified `auth_time` within the intent window and no later than token issue time. A new token or account selection alone is insufficient. Google requires enabling the auth_time claim in settings and requesting `claims={"id_token":{"auth_time":{"essential":true}}}`. See [Google security guidance](https://developers.google.com/identity/siwg/security-bundle). Missing or stale evidence denies closure; no fallback. The verifier is not yet mounted: separate one-use intent storage, start/callback routes, session binding and live Google claim verification remain required. No Google settings or production changes in this draft.

## Reconfirmation intent storage (draft)

One active, five-minute server-owned intent per public session, bound to its canonical Google subject, state digest, nonce and PKCE verifier. Database-clock checks reject revoked, expired or controlled sessions. Atomic consume removes the secrets before exchange; repeated or cross-session callbacks fail. Expired records require bounded cleanup before activation. No public routes or closure calls are mounted. Separate Google callback configuration and final confirmation remain open.

## Reconfirmation HTTP adapter (draft)

Dedicated POST start and GET callback adapters are unmounted. Start requires same-origin cookie-authenticated mutation; callback consumes session-bound state, uses the signed recent-authentication verifier, checks the session again and returns only a non-authorizing status. The new callback URL must be registered in Google; account selection alone cannot establish fresh authentication. No deletion, approval token or product privileges are issued. Atomic closure proof, customer confirmation and browser/provider acceptance remain open.

## Atomic closure authorization (draft)

Reconfirmation now records a claimed phase before exchange, a verified phase after signed identity checks, and scrubs secrets on verification. A proof stays server-side, bound to the original public session, exact subject and database expiry. The closure transaction requires that proof plus explicit confirmation and approved policy; it removes all account proofs atomically with revocation/profile removal. A failed exchange cannot retry its claimed intent. Expired or failed intents still require bounded cleanup. No public deletion route, no actual erasure or production activation is authorized.

## Account deletion interface (draft)

Hidden Studio markup and an unmounted controller require authoritative server verification before typed DELETE confirmation. Start alone cannot unlock deletion. Cancellation and ambiguous outcomes fail closed; no account data or credentials are persisted in the browser. The controller requires an injected approved client and is not imported by Studio. Final copy must explain approved deletion scope, export, subscriptions, retained records and backups. No destructive API or real account deletion is exposed.

## Expired reconfirmation cleanup (draft)

Scheduled cleanup deletes expired reconfirmation records of every phase using database time, ordered by expiry and bounded by the existing batch limit. Unexpired proofs remain intact. A supporting expiry index is included. The five-minute validity window is enforced independently of cleanup; physical removal is subject to the hourly schedule and backlog. The cleanup flag and approved retention configuration remain prerequisites. No production cleanup is enabled.

## Closure HTTP boundary (draft)

A separate unmounted status/cancel/confirm adapter returns only a session-owned status, requires approved policy and exact same-origin typed confirmation, and invokes an injected atomic closure primitive. Cancellation retains a scrubbed phase-3 fence until expiry. Closure returns `closed`, not `deleted`: data erasure is not yet complete. A production client, callback landing experience, dependency checks and full erasure remain gated. No actual account action is enabled.

The draft client validates exact Google origin, path, callback, scope, claims and PKCE parameters, uses same-origin mutations, and accepts only an acknowledged closure. It requires injected navigation and remains unmounted. The final callback landing and draft preservation need browser acceptance.

## Dependency safety fence (staging draft)

Until integrated erasure is implemented and approved, the closure transaction refuses to run if known billing, entitlement, usage or workspace dependency tables exist, even if they are empty. This is a conservative stopgap, not a complete dependency detector. Current legacy sites have no account ownership link, so no website deletion is promised or attempted. The final design must reconcile the exact applied schema, external subscriptions, usage history, content ownership, exports, backup retention and future re-registration policy before enabling closure. Integrated SQLite tests exercise the real status/cancel/confirm boundary and proof consumption; no production data is touched.

## Session provenance retention correction (staging draft)

Without an explicit session retention policy, cleanup preserves both the canonical session and its public provenance link. Removing a link alone would make an expired public session indistinguishable from controlled history and could wrongly deny account closure. With an approved session policy, eligible links and sessions are removed together in one bounded atomic batch. Tests cover expired and revoked sessions and transition from conservative cleanup to explicit retention. No retention duration is newly approved by this change.

## Retention direction approved (Dec 13, 2026 ET)

Founder approved revised policy: 24h eligible OAuth attempts, 7d expired public sessions, up to 30d necessary minimal audit, five-minute proof, account-lifetime approved profile and email, 30-day internal deletion target, hard erasure with re-registration. Marketing is deferred to #146. The draft bounded hard-erasure queue keeps an inactive identity only for an 11-minute minimum callback fence and is not mounted. Remaining capacity, backup, dependent erasure, review and release gates are unchanged. See [account retention decision](account-retention-release-decision.md).
