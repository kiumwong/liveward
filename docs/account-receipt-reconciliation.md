# Pending closure receipt reconciliation (draft)

Owner: ChatGPT. Review: Dot and Claude. Operator-only adapter; not mounted or deployed.

If hard erasure commits but the independent ledger completion acknowledgment fails, the receipt remains pending and cannot age out. A later bounded sweep checks whether the exact internal account UUID is absent from the application database. Only confirmed absence permits recording completion. Existing accounts remain pending, and unknown results do not change the receipt. Separate receipt and source databases are mandatory; verify actual binding identities before production. No provider identity or profile data is copied.

A page processes at most ten receipts (one selection and up to twenty source/ledger queries). The operator advances the private cursor through all pages, restarts a future sweep from the beginning, and tracks only aggregate outcomes in logs. Failed or pending entries must not be silently dropped. A successful completion receipt is not proof of full erasure of future dependencies or external billing. Never run this sweep against an unverified restored database, during restore, or while the source is unavailable; first reconcile actual source state and restore coverage. No resource is provisioned.

Still needed: operator restore executor, restore drill, trusted runtime binding and schedule, combined query capacity analysis, alert routing, approved dependency erasure, independent acceptance. This separate staging branch does not disturb PR #145 CI.

## Source identity and scheduling gate

Each absence check now requires an exact operator-configured source UUID, a source deployment_identity singleton with restore_ready=1, and the expected queue table. The marker is a defense against accidental wrong bindings, not proof of restore completeness. Provisioning, marker initialization and verification of distinct actual database IDs are pending; no migration is applied. Never set restore_ready until operator reconciliation and source coverage are independently verified. A frozen or unrecognized source cannot mark receipts completed.

Run reconciliation and five-account erasure in separate invocations: reconciliation uses at most 21 queries, erasure up to 31; combined 52 exceeds the Free invocation limit before cleanup. Keep cron disabled until the complete schedule and budget are tested.
