# Account erasure restore reconciliation (draft)

Owner: ChatGPT. Independent security review: Dot. Dependency review: Claude. Not approved for production activation.

## Storage and cost

Use an independently retained database for minimal closure receipts: internal account UUID, closure time and confirmed erasure time. No Google subject, email, token or profile content. A distinct D1 database on the existing free account is the candidate; verify current free quotas, separate database IDs and authorization before provisioning. No resource has been created or bound. Keep pending receipts until verified completion and operator remediation; prune completed receipts eight days after confirmed hard erasure, conditional on verification of the seven-day backup window. Re-evaluate if the plan changes. Never put receipts in GitHub, logs or public responses.

## Required ordering

A closure commit must produce durable source evidence. Copy its exact receipt to the independent ledger and verify acknowledgment before reporting confirmed closure or permitting hard erasure. Acknowledgment loss fails closed; reconcile from the durable queue. Cross-database atomicity is not available. The draft adapter does not yet enforce these gates in the route or erasure worker.

An independent ledger cannot prove that no closure committed during an outage before its receipt was copied. Before restoring, freeze writes and access, drain all pending source receipts and verify a reconciliation checkpoint. If source evidence is unavailable or coverage cannot be established, do not reopen account traffic automatically.

## Restore drill

1. Disable account access and mutation routes, and pause destructive cleanup.
2. Verify ledger and source closure evidence; reconcile missing receipts. Preserve the independent ledger unchanged.
3. Restore only the application database. Enumerate all retained receipts in bounded pages. Reapply closure and erasure for the exact internal UUID using the reviewed operator-only dependency sequence. Never infer identity from email or Google subject; a re-registered user has a new UUID.
4. Verify no restored active account or eligible account-linked content remains for each receipt. Reconcile billing effects. Failed or uncertain outcomes block reopening.
5. Review aggregate evidence, schema and exact release version before authorizing reopening.

The operator reconciliation executor, missing-receipt recovery, real D1 permission tests and full restore drill remain deliverables. This draft adds only the adapter and local tests. No live restore, production mutation or paid resource is authorized.
