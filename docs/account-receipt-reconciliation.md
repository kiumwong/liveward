# Pending closure receipt reconciliation (draft)

Owner: ChatGPT. Review: Dot and Claude. Operator-only adapter; not mounted or deployed.

If hard erasure commits but the independent ledger completion acknowledgment fails, the receipt remains pending and cannot age out. A later bounded sweep checks whether the exact internal account UUID is absent from the application database. Only confirmed absence permits recording completion. Existing accounts remain pending, and unknown results do not change the receipt. Separate receipt and source databases are mandatory; verify actual binding identities before production. No provider identity or profile data is copied.

A page processes at most ten receipts (one selection and up to twenty source/ledger queries). The operator advances the private cursor through all pages, restarts a future sweep from the beginning, and tracks only aggregate outcomes in logs. Failed or pending entries must not be silently dropped. A successful completion receipt is not proof of full erasure of future dependencies or external billing. Never run this sweep against an unverified restored database, during restore, or while the source is unavailable; first reconcile actual source state and restore coverage. No resource is provisioned.

Still needed: operator restore executor, restore drill, trusted runtime binding and schedule, combined query capacity analysis, alert routing, approved dependency erasure, independent acceptance. This separate staging branch does not disturb PR #145 CI.
