# Resumable generation (#45)

Match V8 typography, navigation and controls in progress and recovery screens. Keep task-specific generation and resume behavior. See the [Studio V8 design standard](STUDIO-DESIGN.md).

Original author: ChatGPT. Delivery owner since Dec 8, 2026 (LW-CLAUDE-03): Claude. Storage contract: Dot. Independent reviewer: Muse.

## Offline vertical slice

The decision kernel validates a sequential checkpoint and identifies the first unfinished step. The orchestrator requests a fresh quota snapshot, obtains an atomic claim before dispatch, validates and commits the artifact, and repeats until it must pause or can assemble and validate a final draft. It does not publish. The disk-backed integration fixture simulates a daily quota reset and creates a new runner from persisted state. It demonstrates orchestration and restart behavior only, not production claim semantics. `src/checkpoint-store.mjs` and additive migration `0006_generation_checkpoints.sql` implement the storage-side atomic claim and fenced completion contract, exercised against SQLite. `scripts/d1-checkpoint-recovery.mjs` (part of `npm run test:browser`) runs the migration, claim and completion against **real local D1** (workerd via Miniflare, persisted state). It proves that the trigger's abort rolls back a claim and its quota debit, that a concurrent Studio debit through `reserveGeneration` fences a stale claim, and that after a simulated process loss a running step is reported for reconciliation. The reservation is kept, a forged or late token is rejected, and a completed job resumes with its next step. Remote D1, parallel isolates and the provider dispatch itself remain unverified.

Shared limits: `claimCheckpoint` uses `DAILY_ATTEMPT_LIMIT` and `DAILY_NEURON_LIMIT` from `src/generation.mjs` (25 attempts, 10,000 neurons since #89). The migration 0006 reservation trigger allows attempts 0..24, and `tests/checkpoint-store.test.mjs` fails if the trigger caps drift from those constants.

## Required runtime adapter contract

- `load` authenticates the job and returns its immutable plan, revision and ordered steps.
- `quota` supplies independently verified, fresh account-wide free allowance after reservations and safety headroom.
- `claim` atomically checks authorization, job revision, pending step, evidence freshness and available quota, reserves the worst-case charge and persists a fenced running ticket. A rejected claim must not dispatch.
- `generate` makes exactly one bounded provider request for that ticket with reasoning preserved.
- `validateArtifact` checks the artifact's type, bounds and content. `complete` atomically persists the validated artifact and completed checkpoint with ticket fencing.
- `markUncertain` retains the reservation and stops automatic retries after ambiguous failure. A lost process must leave its running checkpoint fenced until reconciliation.
- `assemble` and `validateWebsite` are deterministic local operations. `saveFinal` atomically records the validated draft if the revision and authorization still match. This is not publication.

## Release boundaries

The offline fixture is not the production storage adapter and does not establish distributed concurrency safety. The checkpoint store implements atomic shared pilot-quota debits, ordered claims, freshness and revision checks, and token-fenced completion. Before enabling the feature, wire and validate the storage adapter in D1, implement authenticated job creation/loading, independently verified account-wide quota/reset evidence, a bounded scheduler with cancellation and expiry, real component generation and validation, final draft storage, and Studio progress controls. Verify free-tier storage and scheduler costs before activation. Remote migrations, new resources and live inference retain their existing authorization gates.

The initial implementation is isolated from the serving Worker, model configuration, image pipeline and frozen benchmark. No production behavior changes, new credentials, remote migrations or inference calls are included. Rollback: revert the isolated modules, tests, unapplied migration file and this document; do not automatically reverse a remote migration.
