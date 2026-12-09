# Roadmap

## Approved plan (2026-12-03)

Founder decision ([issue #23, comment 7381703891](https://github.com/kiumwong/liveward/issues/23#issuecomment-7381703891)): RFC-001 phase order approved — V0.5.1 benchmark/QA → V0.5.2 composition/assets → V0.5.3 reference intelligence → V0.6 workspace → V0.7 editing → V0.8 readiness. V0.5.1 benchmark is a four-model, eight-attempt screening at $0 within existing free quota (Qwen 2.5 Coder 32B control; Gemma 4 26B, Qwen 3.8 27B, GPT-OSS 120B challengers; guided/unguided), authorized by the founder's latest direction ([issue #23, comment 7408231008](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408231008), 2026-12-04: maximum eight screening attempts), which supersedes the six-generation pilot authorization in 7381703891 (restated in [comment 7408141978](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408141978)); proposed top-two validation (20 further attempts) remains separately gated; benchmark retention 30 days; founder-only scoring; measure repaired HTML, not raw-output capture; manual Cloudflare quota check before each benchmark generation; mandatory independent UX/design acceptance per release. Protocol #28 merged 2026-12-04 (merge commit `a5f82e9e`). Issue #33 (free model catalog, Gemma 4 intended default; draft PR #35) is P0 to ship before the benchmark; no benchmark attempts have run yet. Browser feasibility research is docs-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27): Gate A evidence posted 2026-12-04 (Muse's report recommends a conditional GO to Gate B, local/offline only — a recommendation, not a founder approval; ChatGPT's independent review requested changes, so Gate B has NOT started and requires an explicit positive independent disposition); Gate B local POC only after Gate A acceptance; Gate C cloud pilot NOT authorized; Gate D PR #25 rebase/redesign only after feasibility acceptance. PR #24 merged 2026-12-03 (merge commit `eb3f5bf6`); PR #25 stays draft, unchanged, pending feasibility acceptance. Migrations 0005 and 0006 are NOT applied and separately gated.

The numbered list below is the earlier roadmap; sequencing now follows the approved phase order above.

1. Foundation: reviewed source, deterministic validation, documented deployment and secret handling.
2. Founder acceptance: verify live health, desktop/mobile preview, one generation, publish/read/unpublish and error handling.
3. Persistent projects, revision history, approval and rollback.
4. Separate public origin, tenant auth, quotas and abuse controls, monitoring and recovery.
5. Design partner validation and external AI integration.
6. Commercial readiness: provider terms, pricing validation, privacy, payments and security review.
7. Full-stack and mobile expansion only after evidence of demand.

## Status (Dec 8, 2026)

Released to production: V0.2 through V0.5 (see GitHub Releases). Merged to `main` since V0.5.0: Gemma 4 default with a narrowed four-model allowlist and neuron-reserving dispatch quota (#35, #37), read-only release smoke checks for model and version (#39), GLM completion cap fix (#44), bounded partial evidence for oversized inspiration pages (#55), Node 22.13+ toolchain (#81), main-branch safeguards (#93) and the daily attempt cap raised from 10 to 25 (#89).

## V0.6 customer pilot (in progress)

Not released. Open pull requests under review: guest generation and signup-at-publish architecture ([#74](https://github.com/kiumwong/liveward/pull/74)), isolated public hosting design ([#88](https://github.com/kiumwong/liveward/pull/88)), free fallback provider after the Cloudflare daily ceiling ([#90](https://github.com/kiumwong/liveward/pull/90)) and offline publication core with projection fixtures ([#91](https://github.com/kiumwong/liveward/pull/91)). Related V0.6 proposals remain open separately (#66, #75, #77, #78, #79). Customer onboarding still requires the separate public origin, tenant isolation and security/legal review above.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

See [V0.2.1 reliability scope](V0.2.1.md): model-specific prompts and caps, complete HTML extraction, structured failures, per-request usage and elapsed time, real inference acceptance protocol.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work; browser feasibility research is underway under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) (Gate A evidence posted 2026-12-04), with no activation, binding, or cloud execution authorized.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

V0.4.1: multi-provider public DNS verification, bounded retry, typed reference errors and optional reference outcome metrics. Founder-only DNS rebinding limitation remains; full browser retrieval and REA integration remain deferred.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation; feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). No new paid resources or automatic production migrations.

## Reference system roadmap

See [reference system roadmap](reference-system-roadmap.md): failure-rate fixes (IPv6, fail-closed both-family DNS, distinct DNS kinds, 429 split, failure visibility, additive telemetry), merged as PR #24 (merge commit `eb3f5bf6`, 2026-12-03). Future phases (per-section UX pattern extraction, evidence-and-limitations surfacing, typed network signals, optional screenshots) are proposed by Muse as independent-review input to RFC-001 in [issue #23](https://github.com/kiumwong/liveward/issues/23), not decided; browser feasibility for those phases follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27).
