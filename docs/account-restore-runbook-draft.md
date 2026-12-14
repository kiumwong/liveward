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

`src/auth/closure-restore-executor.mjs` is operator-only. The Worker and the closure route never import it (a test checks this), and it is not routed or scheduled. Run it only after the external freeze and drain steps above, after a source restore, and with the independent ledger frozen for the exact source UUID. A source without the expected marker is refused.

- **`reapplyRestoredClosures({ source, ledger, expectedSourceId, after, limit })`**
  - Refuses before any write unless the ledger control is frozen for the expected source and the source marker carries that UUID.
  - Pins the restored source marker to frozen (`restore_ready=0`), because a restore can rewind it.
  - Handles each ledger receipt in pages of at most 5, by exact internal UUID only, never by email or Google subject. For each one it:
    1. rechecks the ledger freeze;
    2. runs one atomic six-statement batch. The batch **revokes every session first**, then deletes reconfirmation proofs, retires and scrubs linked OAuth flows, deletes the restored profile and marks the account inactive. Last, it performs a **bounded idempotent requeue**:
       - the queue's `closed_at` becomes the ledger's first verified closure time;
       - `eligible_at` becomes at least now + 660 s and is never shortened;
       - `retry_after` is cleared;
       - a restored queue row with an _earlier_, contradictory `closed_at` is left untouched and counted as `contradictory`;
    3. inspects the acknowledgment, which counts only when all six statements report success. A short, failed or thrown batch counts as `unavailable` and is not verified in the same pass; a separate `verifyRestoreCoverage` run inspects the real state.
  - Never deletes accounts, never writes the ledger, and never unfreezes.
- **`verifyRestoreCoverage(...)`** is read-only and checks a single page. An account counts as **closed** only when every one of these holds:
  - the account is inactive;
  - it has no live session;
  - no reconfirmation proof survives;
  - every linked flow is retired (phase 3) and scrubbed;
  - it has no profile;
  - its queue `closed_at` equals the ledger's;
  - its fence outlasts every open public flow by at least 60 s.

  The page is `ready` only when both freezes hold, the shared dependency fence is clear, and every account is absent or closed.

- **`verifyRestoreSweep(...)`** is the reopen check. It sweeps from the first receipt for up to 5 pages, at most 45 queries. It reports `ready` only when it reaches the last receipt and every page was ready. A larger ledger is never `ready` here; sweep it from an operator path without the Worker per-invocation limit, with no executor run in between.
- **Reopening** is manual and needs both signals: ledger `frozen=0` and source `restore_ready=1`. It comes only after a ready full sweep and the external drain checks. The normal erasure pass then erases the re-closed accounts, and their receipts complete again with the first closure time.
- **Budget:** at most 44 D1 queries per executor call (4 preflight + 8 per account × 5) and 9 per coverage page.
- **Unknown dependencies:** an account with an unknown dependency is still re-closed, because closing is protective, but the result reports `dependencies: "blocked"` and the account is never ready.

**Synthetic drill** (`tests/auth-closure-restore-executor.test.mjs`, two SQLite files, restore by `VACUUM INTO`) covers:

- restore after erasure: re-close → ready → manual reopen → re-erase;
- restore between closure and erasure: fresh fence, first closure time, deferral cleared, fence never shortened;
- contradictory earlier evidence;
- incomplete, failed and thrown batch acknowledgments;
- coverage negative controls (surviving proof, unscrubbed flow, wrong closure time, fence too short for an open flow);
- full sweep versus partial sweep;
- dependency block, account absent after restore, paging, and refusal of bad input or identity.

Negative controls: reverting the requeue to `DO NOTHING`, dropping the acknowledgment check, or dropping the proof check each fails its test. This is not a hosted D1 restore. Real D1 batch and pragma behaviour, the operator invocation path, and separate database IDs remain gates.
