# Liveward — combined BRD/PRD implementation summary

Based on the founding product blueprint v0.1 (November 29, 2026); this is an engineering summary, not a verbatim copy of the 16-page original.

## Business

Vision: turn imagination into functioning, maintainable digital products. Target: nontechnical founders and creators who struggle to move AI prototypes into production. Differentiation hypothesis: interoperability, ownership/export, safe releases and managed operation rather than just code generation. Subscription economics and willingness to pay remain unvalidated. No paid infrastructure without founder approval. Interview 15–20 prospects and recruit 10 design partners after safety gates. Benchmark time to live, cost, export, recovery and retained use against alternatives. North Star: monthly active published projects; proposed pilot targets: first publish >=60%, median time <=10 minutes, publishing success >=95%, 30-day retention >=40%, willingness to pay >=30%. Targets are hypotheses.

## Product

Founder pilot: describe/import standalone HTML, edit and preview it, generate/refine with an eligible AI model, publish to HTTPS and unpublish. Maintain previous draft on generation failure. Explicitly warn before public publishing. Export source. Reject unsupported full-stack capabilities. Current release has no persistent draft projects or rollback UI. See MVP.md for acceptance criteria.

## Future customer requirements

Authenticated accounts and tenant-scoped projects, immutable revisions, validation, release approval, rollback, export/deletion, audit trail, quotas, clear errors, abuse review, separate public content origin, custom domains, provider-neutral AI adapter, managed dynamic backends, external assistant integrations and subscriptions. Full-stack/mobile are deferred. No arbitrary code execution in current pilot. No public signup before security review, isolation, terms, privacy and takedown process.

## Release gates

Review source; run automated tests; validate cloud bindings and secret presence without reading values; verify HTTPS, generation, preview, publish, read and unpublish. No claims of success based only on deployment API response. Protect production data, maintain zero incremental spend, record actual limitations and decisions.

## Approved scope (2026-12-03, updated 2026-12-08)

Founder decision ([issue #23, comment 7381703891](https://github.com/kiumwong/liveward/issues/23#issuecomment-7381703891)): RFC-001 phase order approved (V0.5.1 benchmark/QA → V0.5.2 composition/assets → V0.5.3 reference intelligence → V0.6 workspace → V0.7 editing → V0.8 readiness). Authorized now: The V0.5.1 benchmark remains a four-model, eight-attempt screening at $0 within existing free quota (Qwen 2.5 Coder 32B control; Gemma 4 26B, Qwen 3.8 27B, GPT-OSS 120B challengers; guided/unguided), authorized by the founder's direction ([issue #23, comment 7408231008](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408231008), 2026-12-04: maximum eight screening attempts), which superseded the six-generation pilot authorization in [comment 7381703891](https://github.com/kiumwong/liveward/issues/23#issuecomment-7381703891) (restated in [comment 7408141978](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408141978)). Proposed top-two validation (20 further attempts) remains separately gated; benchmark retention is 30 days; measure repaired HTML, not raw-output capture; manual Cloudflare quota check before each benchmark generation; mandatory independent UX/design acceptance per release. Scoring update (2026-12-06): everyone rates — Kiu, Muse, ChatGPT and Dot — replacing the earlier founder-only scoring / undesignated second rater; the rubric and how ratings combine remain open. Protocol #28 merged 2026-12-04 (merge commit `a5f82e9e`). No benchmark attempts have run yet. The harness is now draft PR #70 (superseding PR #34), fixture-gated on runner capability (the capability probe reports `capability_unavailable` in CI; a sysctl proposal is pending ChatGPT's security sign-off). Issue #33 is no longer P0-pending: the four-model allowlist with Gemma 4 26B as the configured/effective default is live (#35/#37 merged; PR #35 is not a draft). Browser feasibility is research-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) — no activation, no cloud browser execution, no paid changes. Later phases, browser activation, remote migrations, and quota increases each need separate founder approval. Pilot targets in this document (first publish ≥60%, median time ≤10 minutes, publishing success ≥95%, 30-day retention ≥40%, willingness to pay ≥30%) remain hypotheses, not achieved results.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work; browser feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) (Gate A conditional GO given by ChatGPT 2026-12-05 to Gate B local/offline only; Gate B blocked until PR #70 qualifies; Gate C not authorized), with no activation, binding, or cloud execution authorized.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation; feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). No new paid resources or automatic production migrations.
