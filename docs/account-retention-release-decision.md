# Account retention and deletion release decision

> **Release alignment (December 22, 2026):** This preserves the original retention decision. Implementation, custody and activation must be verified separately for the candidate. See [release status](RELEASE-STATUS.md).

Status: founder-approved retention direction, Dec 13, 2026 ET; implementation and activation gates outstanding. Owner: ChatGPT. Independent review: Dot (privacy and security), Muse (customer experience), Claude (billing and account dependencies). Separate release authorization required.

## Recommended launch scope

Public Google sign-in and profile display may be activated only after an approved, tested deletion request process, notice, data-retention configuration, independent reviews, migration checks, and real-provider smoke. Do not grant website generation, publishing, paid entitlements or other product permissions based on Google profile claims. Self-service destructive closure stays disabled until the full data lifecycle is verified. A manual verified deletion request process is an option only if the founder approves an actual support channel, response process and tested erasure procedure; it is not yet implemented.

## Approved retention direction

- **Google account identity and approved profile fields:** Active account lifetime. Authentication and account display.
- **Provider tokens:** Never persist. Minimize credentials.
- **Reconfirmation proof:** Five-minute validity; bounded cleanup at next eligible run. One-use sensitive action.
- **OAuth attempts:** 24 hours after creation, subject to expiry and session provenance. Abuse and replay fence.
- **Expired public sessions:** Seven days after expiry. Security and operational cleanup.
- **Minimal security audit:** Up to 30 days if necessary; no raw tokens or provider payload. Investigate abuse.
- **Account deletion request:** Resolve within 30 days, subject to justified exceptions and applicable law. Target, not a legal guarantee.
- **Billing and legal records:** Documented applicable retention, separately restricted. Compliance and accounting.

Backups and restored data require a documented restoration/erasure procedure. Verify actual Cloudflare retention and legal requirements before customer-facing promises. Do not retain the raw Google subject indefinitely solely to prevent quota reset. A bounded pseudonymous anti-abuse record needs separate approval and review; it remains personal data where linkable. Hard deletion and re-registration are the approved direction; actual quota, deletion scope and backup implementation still require review.

## Required closure sequence

Verify the account owner; offer export where account-owned content exists; resolve recurring subscriptions without further charges; revoke sessions and fence racing operations; erase approved profile, account-owned workspace data and eligible account-linked usage and entitlement records in a tested sequence; settle external provider data; report completed or partial outcomes accurately. Legacy published sites lack an owner link, so no deletion may be inferred from email, title or user claims. Existing usage cleanup grants remain operator-only. Do not bypass foreign keys or billing requirements.

## Release gate

Until the actual applied schema and dependency inventory are reconciled, the staged closure primitive fails closed for known unresolved dependency tables. A successful closure is not proof of full data erasure. Do not deploy or activate based on this proposal alone. The founder approved the retention direction. Request process, final erasure implementation, review and release authorization remain outstanding; reviewers must confirm the exact tested head. All work must remain within existing free resources.

## Independent review and implementation constraints (LW61-POLICY-87)

Claude's review: https://github.com/kiumwong/liveward/pull/145#issuecomment-7686756058.

Claude recommends 24h OAuth attempts, 7d expired sessions, 30d minimized security audit, five-minute reconfirmation, account-lifetime minimized profile and a 30-day internal deletion target. Claude recommends hard deletion and allowing re-registration rather than retaining a raw identity tombstone. The founder accepted the revised retention direction on Dec 13, 2026 ET; preserve previously approved profile fields, including email. The founder previously approved the broader profile allowlist; do not reduce fields without an explicit decision.

ChatGPT recommends keeping the existing scheduled bounded cleanup as well as any safe opportunistic cleanup, because lazy-only cleanup cannot guarantee removal during inactivity. A 24h window requires boundary tests against the maximum 24h admission window. IP HMAC audit collection needs necessity, key and privacy review before implementation; no new IP processing is approved. Verify the shared quota assumptions against actual launched tier gates before activation.

Dependency review: https://github.com/kiumwong/liveward/pull/145#issuecomment-7686712908.

The draft now fences known future site ownership columns. Keep other dependency fences until the applied schema is revalidated. For the final erasure procedure, settle subscriptions and export first, then atomically revoke sessions and remove owned workspace operations/projects, eligible usage under an operator-only grant, entitlements, profile, reconfirmation and session links/sessions before the canonical account. Handle late webhooks and external deletion separately with durable acknowledgment. Review the exact schema and grant boundary before implementing. Never delete legacy sites by inferred ownership.

Claude proposes a closure ledger for backup reconciliation. It must survive restoration of the main database, have independently verified retention and access controls, and remain within the free budget; a ledger restored to the same point as erased data is insufficient. Verify the provider backup window before publishing customer notice. Dot's independent review and release authorization remain outstanding.

## Founder scope and erasure implementation (LW61-POLICY-89)

No marketing consent or promotional email in v0.5.6. Marketing is deferred to #146. Store and refresh the previously approved signed Google profile fields, including email and verification, for account purposes only. Never log email or store provider tokens. The approved 24h and 168h cleanup settings still require explicit gated runtime configuration and capacity validation; no production flag is changed by this commit. Necessary audit retention is capped at 30 days; no new IP processing is approved.

The unmounted erasure candidate closes the account and removes profile data immediately, then queues the inactive canonical identity for hard deletion after an 11-minute database-clock safety fence, longer than the maximum 10-minute pre-existing public flow. The fence is a temporary race-control mechanism, not a permanent subject tombstone. Bounded erasure rechecks revocation, public provenance and unresolved dependencies and removes session links/sessions and the account atomically. Old flow rate tombstones remain unlinked until eligible cleanup. This is not yet complete erasure: verify cross-runtime races, controlled history, operator-only dependent erasure, restored-backup reconciliation, actual capacity, live callback and consent-free privacy notice before mounting. No indefinite raw subject retention is approved; a blocked erasure queue requires operator remediation and alerting before release.

## Race and dependency review follow-up (LW61-ERASURE-90)

Claude's challenge: https://github.com/kiumwong/liveward/pull/145#issuecomment-7686920475.

Existing flow allocation already requires the Worker creation timestamp to be no later than DB time, and the schema bounds expiry minus creation to ten minutes. The candidate adds an explicit SQL expiry upper bound and regression tests for a future Worker clock and DB-relative expiry. Both closure and hard erasure also check foreign keys referencing canonical account or session tables outside a reviewed allowlist, in addition to known workspace and site ownership checks. A non-account-linked billing event table alone no longer blocks closure. Unknown foreign-key dependencies fail closed; unknown ownership without a foreign key still requires schema inventory.

Do not mount the erasure scheduler before real Workerd compatibility, independent review, quota/capacity and restore-safe ledger validation. The eleven-minute fence is a minimum, not a promised re-registration delay; hourly execution and backlog affect availability. Unexpected dependency failures require operator remediation, not bypassing constraints. No new production schedule or spend.

## Erasure queue resilience (LW61-ERASURE-91)

Claude confirmed the database-clock race fence and corrected the D1 batch isolation assumption: https://github.com/kiumwong/liveward/pull/145#issuecomment-7686945921.

Each selected account now has a separately atomic erasure statement with all eligibility checks repeated. A failed or ambiguous result is not retried within the same pass; a retained queue row is deferred for one hour so later accounts are not starved. An aggregate backlog reader returns pending and overdue counts (eligible for at least 24h), not identities. No scheduler or alert transport is mounted. Tests exercise an injected per-account transaction failure, rollback, isolation, retry deferral and backlog resolution. The generalized ownership fence checks conventional account ownership columns even without a declared foreign key; provider internal table prefixes are excluded, subject to actual D1 verification. Unknown ownership conventions still require exact schema review. Preserve the operator-only usage grant boundary. Restore-safe ledger, runtime compatibility, capacity and independent acceptance remain gating.
