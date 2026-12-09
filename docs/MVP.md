# Liveward — MVP implementation brief

Working brand: Liveward. Tagline: Bring your vision to life.
This is a concise implementation derivative of the combined BRD/PRD v0.1, not the full document.

## Goal

A founder can create or import a static website, preview it, refine with AI, and publish it to an actual HTTPS URL without a separate hosting account for the eventual customer.

## Phase 1 acceptance

- Private source repository and reviewable changes.
- Founder-only API access; missing token fails closed.
- Generate complete standalone HTML with Workers AI; a failed generation preserves the existing document.
- Import, edit, preview responsive HTML in an isolated iframe; export source.
- Publish a snapshot to D1, serve at /s/:uuid with restrictive sandbox CSP, and unpublish the current release.
- Limit generation to 25 attempts and 10,000 reserved neurons per UTC day for the pilot (raised from 10 attempts on Dec 8, 2026); provider free quotas may be lower.
- Verify deployed URL independently, including mobile layout, permissions and quota failure.

## Deferred

Customer auth, persistent project management, release history and rollback, custom domains, cross-origin customer hosting, dynamic app code, payments, MCP and monitoring. The private pilot is not a public SaaS.

## Approved scope (2026-12-03, updated 2026-12-08)

Founder decision ([issue #23, comment 7381703891](https://github.com/kiumwong/liveward/issues/23#issuecomment-7381703891)): RFC-001 phase order approved (V0.5.1 benchmark/QA → V0.5.2 composition/assets → V0.5.3 reference intelligence → V0.6 workspace → V0.7 editing → V0.8 readiness). Authorized now: The V0.5.1 benchmark remains a four-model, eight-attempt screening at $0 within existing free quota (Qwen 2.5 Coder 32B control; Gemma 4 26B, Qwen 3.8 27B, GPT-OSS 120B challengers; guided/unguided), authorized by the founder's direction ([issue #23, comment 7408231008](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408231008), 2026-12-04: maximum eight screening attempts), which superseded the six-generation pilot authorization in [comment 7381703891](https://github.com/kiumwong/liveward/issues/23#issuecomment-7381703891) (restated in [comment 7408141978](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408141978)). Proposed top-two validation (20 further attempts) remains separately gated; benchmark retention is 30 days; measure repaired HTML, not raw-output capture; manual Cloudflare quota check before each benchmark generation; mandatory independent UX/design acceptance per release. Scoring update (2026-12-06): everyone rates — Kiu, Muse, ChatGPT and Dot — replacing the earlier founder-only scoring / undesignated second rater; the rubric and how ratings combine remain open. Protocol #28 merged 2026-12-04 (merge commit `a5f82e9e`). No benchmark attempts have run yet. The harness is now draft PR #70 (superseding PR #34), fixture-gated on runner capability (the capability probe reports `capability_unavailable` in CI; a sysctl proposal is pending ChatGPT's security sign-off). Issue #33 is no longer P0-pending: the four-model allowlist with Gemma 4 26B as the configured/effective default is live (#35/#37 merged; PR #35 is not a draft). Browser feasibility is research-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) — no activation, no cloud browser execution, no paid changes. Later phases, browser activation, remote migrations, and quota increases each need separate founder approval.

## Decisions

Use dependency-light HTML/CSS/JS initially rather than React for speed; revisit once the vertical slice is proven. Cloudflare Worker serves static UI and API; D1 persists published HTML. Use a configurable model binding. No R2 needed for text-only MVP. Do not activate paid resources without approval.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work; browser feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) (Gate A conditional GO given by ChatGPT 2026-12-05 to Gate B local/offline only; Gate B blocked until PR #70 qualifies; Gate C not authorized), with no activation, binding, or cloud execution authorized.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation; feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). No new paid resources or automatic production migrations.
