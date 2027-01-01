# Liveward capability registry

This is a private, dated inventory, not current customer copy or a live status feed. Read status labels and availability in the context of the dated evidence. Maintainers and verification links are internal.

**Historical baseline:** the [deployment ledger](releases/README.md#december-9-serving-snapshot-historical) records the exact source and December 9, 2026 verification for 0.5.1. The baseline rows below describe that period, not availability today.

## Later verification and source evidence

- **December 15, 2026 (production):** [Public Google sign-in was independently verified](https://github.com/kiumwong/liveward/issues/61#issuecomment-7745815634) on the v0.5.8 Worker serving at the time. [Founder acceptance](https://github.com/kiumwong/liveward/issues/61#issuecomment-7745742692) covers sign-in, sign-out and returning to the same account. This does not establish private project saving, public generation, or public hosting.
- **December 20, 2026 (repository source only):** [Studio HTML on exact main `2c92c8e0`](https://github.com/kiumwong/liveward/blob/2c92c8e0575deaeee40c60840a328a73dc187ea4/public/index.html#L130-L140) describes a temporary session-only workspace and says account saving and publishing are not available. That wording is source evidence, not a production smoke check or a new release announcement.

## December 9 preview summary (historical)

The December 9 inventory described a founder-only preview, including describing, refining, and previewing a site. It listed up to three reference sites and snapshot publishing that created a new link each time; those are historical inventory descriptions, not current availability promises or fresh end-to-end results. Stable site addresses were [planned](https://github.com/kiumwong/liveward/issues/84) without a promised date.

### Shared generation limits

The preview baseline recorded a shared ceiling of **25 generation attempts per UTC day**, subject to an earlier stop if the shared compute allowance ran out. An attempt could count even if it failed to produce a site. This was not a per-person allowance, a guarantee of finished sites, or a current capacity check.

## December 9 founder preview capabilities (historical)

| ID       | Capability                                          | Status  | Availability | Verification and limits                                                                                                                                                      | Maintainer   |
| -------- | --------------------------------------------------- | ------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| AI-001   | Describe a site and ask for changes                 | limited | Founder only | Static HTML; [generation source](../src/generation.mjs); no fresh inference.                                                                                                 | Claude       |
| AI-003   | Generate within a shared daily allowance            | limited | Founder only | [Baseline limits](#shared-generation-limits); [#89](https://github.com/kiumwong/liveward/pull/89) and the [Worker](../src/worker.mjs) establish application counters.        | Claude / Dot |
| REF-001  | Share up to three sites for inspiration             | limited | Founder only | [Reference architecture](ARCHITECTURE.md); no live JavaScript screenshots or exact visual match.                                                                             | Muse         |
| REF-002  | Use partial design cues from large reference pages  | limited | Founder only | [#55](https://github.com/kiumwong/liveward/pull/55) is in the serving build; individual site retrieval and visual match are not production-verified.                         | Dot          |
| EDIT-001 | Import, edit, preview and export your site          | limited | Founder only | [Studio source](../public/index.html); static HTML and document-size limits apply.                                                                                           | Muse         |
| IMG-001  | Add your own images and use simple built-in artwork | limited | Founder only | [Studio source](../public/index.html) and [quality notes](V0.5-quality.md); no fresh live upload test or external photography rollout established here.                      | Muse         |
| HOST-001 | Publish or take down a snapshot                     | limited | Founder only | [Worker source](../src/worker.mjs); each publish creates a fresh link. [Stable addresses and isolated hosting](https://github.com/kiumwong/liveward/issues/62) are not live. | Claude       |

## December 9 internal operations and verification (historical)

| ID      | Capability                                  | Status  | Availability           | Verification and limits                                                                                                                    | Maintainer    |
| ------- | ------------------------------------------- | ------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| AI-002  | Model catalog and default                   | limited | Founder only           | December 9 default endpoint showed Gemma 4 26B. The remaining [source-listed models](model-catalog.md) were not exercised for this record. | Claude        |
| AI-004  | Generation progress and truncation handling | limited | Founder only           | [#44](https://github.com/kiumwong/liveward/pull/44) and [Worker source](../src/worker.mjs); no fresh long-generation test.                 | Claude / Muse |
| OPS-001 | Quota and metrics dashboard                 | limited | Founder only           | [Application counters and available telemetry](V0.4-operations.md), not provider billing.                                                  | Dot           |
| SEC-001 | Internal preview access and sandbox         | limited | Founder only           | [Architecture](ARCHITECTURE.md); this snapshot did not verify customer sign-in or tenant isolation.                                        | ChatGPT       |
| OPS-002 | Main-branch safeguards                      | live    | Repository maintainers | [#93](https://github.com/kiumwong/liveward/pull/93): local hook and post-push alert, not server-enforced protection.                       | Claude        |

The fallback code was deployed but disabled in this snapshot. It did not add generation attempts and no external provider was configured. The application used an additional **10,000 reserved-neuron ceiling per UTC day** in the application. Provider-wide remaining capacity, actual billing and live exhaustion behavior were not verified. Do not copy this operational number into customer notes as a provider balance.
