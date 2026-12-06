# Resumable generation (#45)

Owner: ChatGPT. Independent reviewer: Muse.

## Offline vertical slice

The decision kernel validates a sequential checkpoint and identifies the first unfinished step. The orchestrator requests a fresh quota snapshot, obtains an atomic claim before dispatch, validates and commits the artifact, and repeats until it must pause or can assemble and validate a final draft. It does not publish. The disk-backed integration fixture simulates a daily quota reset and creates a new runner from persisted state.

## Required runtime adapter contract

- `load` authenticates the job and returns its immutable plan, revision and ordered steps.
- `quota` supplies independently verified, fresh account-wide free allowance after reservations and safety headroom.
- `claim` atomically checks authorization, job revision, pending step, evidence freshness and available quota, reserves the worst-case charge and persists a fenced running ticket. A rejected claim must not dispatch.
- `generate` makes exactly one bounded provider request for that ticket with reasoning preserved.
- `validateArtifact` checks the artifact's type, bounds and content. `complete` atomically persists the validated artifact and completed checkpoint with ticket fencing.
- `markUncertain` retains the reservation and stops automatic retries after ambiguous failure. A lost process must leave its running checkpoint fenced until reconciliation.
- `assemble` and `validateWebsite` are deterministic local operations. `saveFinal` atomically records the validated draft if the revision and authorization still match. This is not publication.

## Release boundaries

The offline fixture is not the production storage adapter and does not establish distributed concurrency safety. Before enabling the feature, implement authenticated durable storage and atomic reservations, verified quota/reset evidence, a bounded scheduler with cancellation and expiry, real component generation and validation, and Studio progress controls. Verify free-tier storage and scheduler costs before activation. Remote migrations, new resources and live inference retain their existing authorization gates.

The initial implementation is isolated from the serving Worker, model configuration, image pipeline and frozen benchmark. No production behavior changes, new credentials, remote migrations or inference calls are included. Rollback: revert the isolated modules, tests and this document.
