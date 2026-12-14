# Account retention and deletion release decision (proposal)

Status: proposed; not approved. Owner: ChatGPT. Independent review: Dot (privacy and security), Muse (customer experience), Claude (billing and account dependencies). Founder approval required.

## Recommended launch scope

Public Google sign-in and profile display may be activated only after an approved, tested deletion request process, notice, data-retention configuration, independent reviews, migration checks, and real-provider smoke. Do not grant website generation, publishing, paid entitlements or other product permissions based on Google profile claims. Self-service destructive closure stays disabled until the full data lifecycle is verified. A manual verified deletion request process is an option only if the founder approves an actual support channel, response process and tested erasure procedure; it is not yet implemented.

## Proposed retention schedule

| Record | Proposed retention | Rationale |
| --- | --- | --- |
| Google account identity and approved profile fields | Active account lifetime | Authentication and account display |
| Provider tokens | Never persist | Minimize credentials |
| Reconfirmation proof | Five-minute validity; bounded cleanup at next eligible run | One-use sensitive action |
| OAuth attempts | 48 hours after creation, subject to expiry and session provenance | Abuse and replay fence |
| Expired public sessions | Seven days after expiry | Security and operational cleanup |
| Minimal security audit | Up to 30 days if necessary; no raw tokens or provider payload | Investigate abuse |
| Account deletion request | Resolve within 30 days, subject to justified exceptions and applicable law | Target, not a legal guarantee |
| Billing and legal records | Documented applicable retention, separately restricted | Compliance and accounting |

Backups and restored data require a documented restoration/erasure procedure. Verify actual Cloudflare retention and legal requirements before customer-facing promises. Do not retain the raw Google subject indefinitely solely to prevent quota reset. A bounded pseudonymous anti-abuse record needs separate approval and review; it remains personal data where linkable. Re-registration, deletion scope and backup policy are unresolved.

## Required closure sequence

Verify the account owner; offer export where account-owned content exists; resolve recurring subscriptions without further charges; revoke sessions and fence racing operations; erase approved profile, account-owned workspace data and eligible account-linked usage and entitlement records in a tested sequence; settle external provider data; report completed or partial outcomes accurately. Legacy published sites lack an owner link, so no deletion may be inferred from email, title or user claims. Existing usage cleanup grants remain operator-only. Do not bypass foreign keys or billing requirements.

## Release gate

Until the actual applied schema and dependency inventory are reconciled, the staged closure primitive fails closed for known unresolved dependency tables. A successful closure is not proof of full data erasure. Do not deploy or activate based on this proposal alone. The founder must approve retention periods, re-registration approach, request process and release scope; reviewers must confirm the exact tested head. All work must remain within existing free resources.
