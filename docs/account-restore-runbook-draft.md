# Account erasure restore reconciliation (draft)

Owner: ChatGPT. Independent security review: Dot. Dependency review: Claude. Not approved for production activation.

## Storage and cost

Use an independently retained database for minimal closure receipts: internal account UUID, closure time and confirmed erasure time. No Google subject, email, token or profile content. A distinct D1 database on the existing free account is the candidate; verify current free quotas, separate database IDs and authorization before provisioning. No resource has been created or bound. Keep pending receipts until verified completion and operator remediation; prune completed receipts eight days after confirmed hard erasure, conditional on verification of the seven-day backup window. Re-evaluate if the plan changes. Never put receipts in GitHub, logs or public responses.

## Required ordering

A closure commit must produce durable source evidence. Copy its exact receipt to the independent ledger and verify acknowledgment before reporting confirmed closure or permitting hard erasure. Acknowledgment loss fails closed; reconcile from the durable queue. Cross-database atomicity is not available. The unmounted closure and erasure primitives now require a server-injected independent ledger adapter and verify its receipt before acknowledging closure or deleting the account. The runtime route and scheduler are still not mounted.

An independent ledger cannot prove that no closure committed during an outage before its receipt was copied. Before restoring, freeze writes and access, drain all pending source receipts and verify a reconciliation checkpoint. If source evidence is unavailable or coverage cannot be established, do not reopen account traffic automatically.

## Restore drill

1. Disable account access and mutation routes, and pause destructive cleanup.
2. Verify ledger and source closure evidence; reconcile missing receipts. Preserve the independent ledger unchanged.
3. Restore only the application database. Enumerate all retained receipts in bounded pages. Reapply closure and erasure for the exact internal UUID using the reviewed operator-only dependency sequence. Never infer identity from email or Google subject; a re-registered user has a new UUID.
4. Verify no restored active account or eligible account-linked content remains for each receipt. Reconcile billing effects. Failed or uncertain outcomes block reopening.
5. Review aggregate evidence, schema and exact release version before authorizing reopening.

The operator reconciliation executor, missing-receipt recovery, real D1 permission tests and full restore drill remain deliverables. This draft adds only the adapter and local tests. No live restore, production mutation or paid resource is authorized.

## Bounded receipt gate

The source queue stores an immutable closure timestamp separately from eligibility/retry times. Erasure attempts are capped at five accounts per invocation to reserve query headroom on Workers Free; verify the actual combined request/cron budget before mounting. Missing or ambiguous receipt acknowledgment leaves the inactive account queued; no hard erasure is attempted. Confirmed erasure updates the independent receipt. If that update fails after source deletion, the receipt stays pending for operator reconciliation and cannot age out prematurely. Aggregate backlog exposes pending, due and overdue counts without account identifiers. A due queue with no eligible rows requires investigation; do not treat it as proof of erasure. Migration 0006 remains excluded from deployment; its generation_jobs.owner_id would deliberately trigger the unknown ownership fence.

Separate database IDs, restore-safe coverage, source outage handling, real Workerd/remote D1 tests, alert transport and the restore reconciliation executor remain release gates.

## Restore review follow-up

An operator re-close of the same internal UUID may have a later source closure timestamp. The ledger keeps the first closure timestamp and resets erased_at to NULL when verified source evidence shows an inactive queued account with equal or later closure time. Earlier contradictory source evidence fails closed. This prevents an old completion receipt from pruning while a restored account is queued. Never reopen traffic until all restored sessions have been revoked and the dependent erasure and external effects are reconciled. A distinct database requires founder authorization and verified free capacity. A source identity marker and freeze check are staged for pending receipt reconciliation; runtime binding and full restore executor remain unmounted.

The re-close regression exercises an already-completed receipt, restored inactive source identity, later closure evidence, pending receipt reset, and re-erasure. Earlier contradictory evidence is rejected. The test is synthetic SQLite and does not constitute a hosted D1 restore drill. The operator executor remains gated.

## Source freeze candidate

The separate source marker schema defaults to frozen and has no automatic initialization. The server-configured UUID must match the marker; closure, each erasure write, retry deferral, receipt creation and completion now also require restore_ready=1. Reconciliation already checks this predicate. The offline operator executor must use a separate reviewed frozen-state path and the independent ledger; this is not a restore executor. Keep routes and schedules paused before restore because restoring a snapshot can itself restore an older ready marker. Do not reopen traffic on the basis of a marker alone. No schema or database has been provisioned. This candidate is integrated for CI and independent acceptance.

## Independent restore freeze

Source Time Travel rewinds its own marker, so the independent ledger additionally owns a default-frozen lifecycle control keyed to the expected source UUID. Closure and erasure preflight this control; receipt writes, reconciliation updates and pruning also recheck it within ledger SQL. Missing or frozen control fails closed. A clone can retain a source marker: validate actual database IDs through operator configuration. Cross-database checks are not atomic: stop admission, disable routes and schedules, set both freeze controls, and drain all in-flight invocations before restoring. Keep the independent ledger unchanged; only a verified offline reconciliation can authorize reopening. Erasure adds one preflight query (32 maximum) and reconciliation adds one (22 maximum); keep them in separate invocations. No provisioning or production activation.

The source marker table is included in the unapplied 0012 migration. No live marker row is seeded. Equal-timestamp restoration and an aged pending receipt are covered by an additional regression test. The independent ledger schema must be applied only to its separately verified database, and both controls must be initialized and explicitly enabled before mounting lifecycle routes or cron.

## Migration and local D1 acceptance

The independent ledger DDL is staged separately in ledger-migrations/0001_closure_ledger.sql, with no seeded control row. Never apply it to the primary database. CI checks exact normalized DDL parity and exercises real local D1 source/ledger migrations, receipt-gated closure, session revocation, independent freeze and erasure. Hosted D1 permission validation and the actual restore drill remain required. Provisioning order: create the separate ledger only after founder authorization and free capacity verification; apply its schema and initialize its frozen control; initialize the source marker frozen; verify actual database IDs and restore coverage; then independently authorize enabling both controls. Stop new admission and schedules and confirm all in-flight operations have drained before restoring. No fixed elapsed time alone proves drain.

## Maintenance scheduling candidate

Default-off runner accepts one operation per invocation, erase or reconcile. The existing OAuth retention cron remains separate. Erasure uses at most 34 queries including independent control and aggregate backlog. Reconciliation uses at most 28 including independent control, persisted cursor checkpoint, source-ready check and bounded receipt pruning. The combined maximum exceeds the Free plan limit, so never run them together. Cursor state stays in the independent ledger; CAS prevents stale checkpoint overwrites. No identifiers are returned in runner metrics. A due queue not drained reports incomplete, not successful. Pending receipt rows remain unprunable. Provision the cursor singleton only with the separately authorized ledger and keep lifecycle control frozen. This is an unmounted candidate: hosted quota, actual scheduler configuration, alert routing, source coverage, restore drill and independent review are still release gates.

Maintenance review follow-up: source readiness is checked before both operations; an invalid or frozen source cannot be reported as successfully drained. Persist a sweep-failed flag with the cursor so a failed earlier page prevents pruning when a later page completes. An incomplete sweep restarts from the beginning on a later tick. Updated conservative query maxima: erase 35, reconcile 29, still separate invocations. No activation or spending.

## Operator restore executor (staged draft, Claude)

`src/auth/closure-restore-executor.mjs` is operator-only. The Worker and the closure route never import it (a test checks this), and it is not routed or scheduled. Run it only after a source restore, with the independent ledger frozen for the exact source UUID.

- `reapplyRestoredClosures({ source, ledger, expectedSourceId, after, limit })` refuses before any write if:
  - the ledger control row is missing, unfrozen, or keyed to another source;
  - the source marker does not carry the expected UUID.

  Otherwise it pins the restored source marker to frozen (`restore_ready=0`, because a restore may have rewound it to enabled). Then, for each ledger receipt in pages of at most 5, it handles the account by exact internal UUID, never by email or Google subject:
  1. Rechecks the ledger freeze.
  2. In one atomic batch, **revokes every session first**. It then deletes reconfirmation proofs, retires linked OAuth flows, deletes the restored profile, marks the account inactive, and requeues it with the ledger's first closure time and a fresh 11-minute callback fence.
  3. Every statement in the batch also requires the frozen source marker.

  It never deletes accounts, never writes the ledger, and never unfreezes. It returns aggregate counts plus the dependency fence state.

- `verifyRestoreCoverage(...)` is read-only. A page reports `ready` only if all of these hold:
  - both the ledger and the source are frozen;
  - the shared dependency fence is clear;
  - every receipt's account is absent or fully closed (inactive, no live session, no profile, queued).

  The operator must see `ready` on every page before reopening.

- Reopening is manual and needs both signals: ledger `frozen=0` and source `restore_ready=1`. After that, the normal erasure pass erases the re-closed accounts, and their receipts complete again with the first closure time.
- Budget: at most 44 D1 queries per call (4 preflight + 8 per account × 5).
- An unknown account dependency still re-closes (closing is protective), but it reports `dependencies: "blocked"`, and coverage is never ready.

The synthetic drill is `tests/auth-closure-restore-executor.test.mjs`. It uses two SQLite files, and a restore is a `VACUUM INTO` snapshot taken before closure. The drill covers:

- close and erase;
- refusal when the ledger is unfrozen;
- freeze and restore (account live again, marker rewound);
- refusal on wrong identity;
- re-close, with the unrelated account untouched and idempotency checked;
- ready, with nothing reopened;
- manual reopen, then re-erasure;
- the dependency block;
- an account absent after restore;
- paging;
- input refusal.

Negative controls: disabling session revocation or the ledger-freeze check each fails two tests. This is not a hosted D1 restore drill. Real D1 batch and pragma behavior, the operator invocation path and separate database IDs remain gates.
