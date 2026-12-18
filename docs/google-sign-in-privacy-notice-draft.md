# Public Google sign-in privacy notice — publication draft

Status: review-only, not customer-facing. Do not publish until every statement matches the deployed release and the founder-approved privacy/support mailbox and manual request process are verified. This is a product copy draft, not a legal-compliance determination.

## V0.5.8 sign-in-only customer copy (draft)

The sign-in and security sections below remain applicable, except references to self-service closure, reconfirmation and closure audit records. Replace the full-lifecycle closure section with:

> To request access to, correction of, or deletion of your account information, email Liveward at job1000@muse.ai. We handle these requests manually and may need to verify account ownership. Self-service account deletion is not available in this release. We will explain the outcome, applicable retention requirements and any backup limitations when responding to your request.

**Temporary contact:** founder approved Muse's email on December 14, 2026. The address matches Muse's Liveward Slack profile. External delivery, authorized mailbox access, privacy safeguards, and request handling remain unverified; do not publish until they are verified. No legal-compliance claim is made.

### Manual request procedure — internal draft

- Assign a responsible operator and verify that the private request channel receives messages; never request passwords, Google tokens or pilot secrets. Record only necessary request details and verify identity via an approved method tied to the requesting account, not an unverified email assertion.
- Before deletion, inspect account dependencies and confirm that account-owned projects, billing and publishing are disabled for this release. Preserve the founder identity. Revoke the verified account's sessions, disable its login, remove eligible account data in a reviewed transaction, and verify the resulting state. Do not run an unreviewed database command against customer data.
- Establish an appropriately protected record of completed requests and a restoration procedure that prevents reactivation of deleted accounts; test the manual procedure on synthetic data and agree the retention policy before accepting public registrations. Escalate any unexpected dependency or uncertain outcome; do not report deletion as complete until verified.
- Confirm applicable obligations and approved response handling with the responsible owner before launch. Do not promise automatic erasure or an unsupported deadline. Keep the full-lifecycle design below for V0.6.0.

## Proposed full-lifecycle customer copy (V0.6.0)

### Signing in with Google

When you sign in or create a Liveward account with Google, Google provides a unique account identifier and may provide your email address, email verification status, name, given and family names, profile picture link, Google Workspace domain and language preference. We use this information to identify your account, display account details, maintain your sign-in and help protect against unauthorized access. We record the first and most recent public sign-in times.

We request the OpenID, email and profile permissions. We do not use your email for promotional messages in this release. We do not use your email address or Workspace domain to assign administrative privileges. We do not request access to your Gmail, contacts or Google Drive. Your Google profile picture link is stored if provided; the Studio account panel does not load the picture.

### Security and retention

We use Google for identity verification and Cloudflare Turnstile for sign-in abuse protection. We store the records necessary to manage sessions, prevent replay and enforce sign-in limits. We do not retain raw Google authentication tokens in the account database.

Our retention policy targets removal of expired sign-in attempts after 24 hours and expired public sessions after seven days, subject to scheduled cleanup and records needed for security or recovery. Account profile information is retained while your account remains active. Identity verification for closure is valid for five minutes. Necessary minimal security audit records may be retained for up to 30 days.

### Closing your account

Before requesting closure, save any work that you need to keep. You must verify your identity again and explicitly confirm the request. Closure revokes account sessions and removes the stored Google profile. Permanent deletion is a separate process; a closure confirmation is not proof that all information has already been erased. The target for completing the deletion process is 30 days, subject to verifying ownership, resolving applicable dependencies and completing recovery safeguards. You may register again only after permanent account erasure is complete. Backup copies may temporarily retain information; restoration safeguards are designed to prevent deleted account records from being reactivated. A separate internal closure receipt contains the account's internal identifier and closure and erasure timestamps, not your Google profile. The receipt is retained while erasure is pending and targeted for removal eight days after erasure, subject to scheduled cleanup and recovery safeguards.

If the outcome is uncertain, do not repeat the request until your account status is checked. Contact Liveward through the verified privacy/support channel listed in the final published notice.

## Publication gates (internal; not part of customer copy)

- Founder-approved verified privacy/support contact and working request intake; no invented email address or placeholder link in production.
- Confirm deployed sign-in claims, actual retention configuration, restored-session revocation and recovery window, real provider behavior and account deletion eligibility.
- Confirm the actual applied dependency schema; do not promise deletion of websites, billing records or workspace data until the integrated dependency handling and export path are verified.
- Independent UX review by Muse, security/privacy review by Dot, and appropriate legal review before making legal assurances.
- Update customer-facing copy to match the actual launch scope, then add the accessible notice link before Google sign-in. Test navigation, readability, keyboard access, closure states, and verified support intake.
- No marketing consent, promotional email or campaign features in v0.5.6; tracked separately in #146.
- No production activation or spend. The proposed 30-day target is not a guarantee of legal compliance.
