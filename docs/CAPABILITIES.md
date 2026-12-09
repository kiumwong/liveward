# Liveward capability registry

This is a private inventory, not a customer announcement. The **Preview summary** is the only section intended as a starting point for customer copy. live/limited/disabled/preview/planned/retired are status labels; read them together with availability. Maintainers and verification links are internal.

**Observed serving snapshot:** the [deployment ledger](releases/README.md#verified-serving-snapshot) records the exact source and December 9, 2026 verification for 0.5.1. Source evidence is not a fresh end-to-end test. Introduction versions and feature-level production acceptance are unknown unless explicitly linked.

## Preview summary

Liveward is an internal preview and isn't open to customers. The founder can describe a site, ask for changes, preview it on a phone or computer, and publish or take down a snapshot. You can share up to three sites for inspiration; large pages may only contribute some design cues. Publishing again creates a new link. Customer accounts and stable site addresses are [planned](https://github.com/kiumwong/liveward/issues/84), without a promised date.

### Shared generation limits

The entire preview shares a ceiling of **25 generation attempts per UTC day**. Generation can pause sooner if the shared compute allowance runs out. An attempt that has started can count even if it fails to produce a site. If the allowance is exhausted, wait until the next UTC day. This is not a per-person allowance or a guarantee of 25 finished sites.

## Founder preview capabilities

| ID       | Capability                                          | Status  | Availability | Verification and limits                                                                                                                                                      | Maintainer   |
| -------- | --------------------------------------------------- | ------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| AI-001   | Describe a site and ask for changes                 | limited | Founder only | Static HTML; [generation source](../src/generation.mjs); no fresh inference.                                                                                                 | Claude       |
| AI-003   | Generate within a shared daily allowance            | limited | Founder only | [Current limits](#shared-generation-limits); [#89](https://github.com/kiumwong/liveward/pull/89) and the [Worker](../src/worker.mjs) establish application counters.         | Claude / Dot |
| REF-001  | Share up to three sites for inspiration             | limited | Founder only | [Reference architecture](ARCHITECTURE.md); no live JavaScript screenshots or exact visual match.                                                                             | Muse         |
| REF-002  | Use partial design cues from large reference pages  | limited | Founder only | [#55](https://github.com/kiumwong/liveward/pull/55) is in the serving build; individual site retrieval and visual match are not production-verified.                         | Dot          |
| EDIT-001 | Import, edit, preview and export your site          | limited | Founder only | [Studio source](../public/index.html); static HTML and document-size limits apply.                                                                                           | Muse         |
| IMG-001  | Add your own images and use simple built-in artwork | limited | Founder only | [Studio source](../public/index.html) and [quality notes](V0.5-quality.md); no fresh live upload test or external photography rollout established here.                      | Muse         |
| HOST-001 | Publish or take down a snapshot                     | limited | Founder only | [Worker source](../src/worker.mjs); each publish creates a fresh link. [Stable addresses and isolated hosting](https://github.com/kiumwong/liveward/issues/62) are not live. | Claude       |

## Internal operations and verification

| ID      | Capability                                  | Status  | Availability           | Verification and limits                                                                                                                    | Maintainer    |
| ------- | ------------------------------------------- | ------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| AI-002  | Model catalog and default                   | limited | Founder only           | December 9 default endpoint showed Gemma 4 26B. The remaining [source-listed models](model-catalog.md) were not exercised for this record. | Claude        |
| AI-004  | Generation progress and truncation handling | limited | Founder only           | [#44](https://github.com/kiumwong/liveward/pull/44) and [Worker source](../src/worker.mjs); no fresh long-generation test.                 | Claude / Muse |
| OPS-001 | Quota and metrics dashboard                 | limited | Founder only           | [Application counters and available telemetry](V0.4-operations.md), not provider billing.                                                  | Dot           |
| SEC-001 | Internal preview access and sandbox         | limited | Founder only           | [Architecture](ARCHITECTURE.md); customer sign-in and tenant isolation are not live.                                                       | ChatGPT       |
| OPS-002 | Main-branch safeguards                      | live    | Repository maintainers | [#93](https://github.com/kiumwong/liveward/pull/93): local hook and post-push alert, not server-enforced protection.                       | Claude        |

The fallback code is deployed but disabled. It does not add generation attempts and no external provider is configured for this snapshot. The quota uses an additional **10,000 reserved-neuron ceiling per UTC day** in the application. Provider-wide remaining capacity, actual billing and live exhaustion behavior were not verified. Do not copy this operational number into customer notes as a provider balance.
