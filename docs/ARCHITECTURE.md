# Architecture

GitHub is the source of truth. Contributors (the founder and AI agents such as ChatGPT, Muse, Claude, Dot and Perplexity) propose changes via feature branches and pull requests. GitHub Actions validates code without cloud credentials. Cloudflare Workers Builds is the sole production deployer: every merge to `main` builds with `npm run check` and deploys. `main` changes only through merged pull requests; a pre-push hook and the `Main guard` workflow stand in for branch protection (see AGENTS.md).

Current runtime: Worker serves trusted static studio assets, API and sandboxed public HTML. D1 stores published snapshots and atomic UTC daily generation counters. Workers AI uses a configurable model from a narrow allowlist (Gemma 4 26B default; see model-catalog.md); attempts and reserved neurons are bounded per UTC day (25 attempts, 10,000 neurons). PILOT_TOKEN is a Cloudflare runtime secret, never a build variable or GitHub secret. The first API-upload deployment embedded UI assets; subsequent Wrangler releases use the source-controlled Worker Static Assets binding. This was an intentional migration, not a byte-for-byte match; automated deployment from `main` is now enabled.

Public content is restricted by CSP and sandbox, but shares a hostname with the pilot. Separate public serving origin and tenant isolation are mandatory before onboarding customers. Preview environments must use separate database and secrets; preview builds are disabled until that is implemented.

## Browser rendering (candidate, not deployed)

No browser binding exists in production and no cloud browser service is enabled. Browser Rendering is a candidate architecture for bot-blocked reference sites only, not a deployed component: feasibility is researched under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). Gate A evidence was posted 2026-12-04 ([comment 7403522812](https://github.com/kiumwong/liveward/issues/27#issuecomment-7403522812)): Muse's report recommended a conditional GO to Gate B (local/offline only) — that was Muse's recommendation, not the disposition. ChatGPT then gave the independent CONDITIONAL GO on 2026-12-05 ([comment 7438409829](https://github.com/kiumwong/liveward/issues/27#issuecomment-7438409829)) to Gate B local/offline only. Gate B remains blocked until the harness in PR #70 (which supersedes PR #34) qualifies; Gate C (restricted cloud pilot) is NOT authorized; Gate D (PR #25 rebase/redesign, still draft at `fdb6bf4e`, held unchanged) follows feasibility acceptance only. The draft implementation in PR #25 is held unchanged pending feasibility acceptance and must not be treated as the deployed architecture. Activation, migration 0006, and any paid change each need separate founder approval. Migrations 0005 and 0006 remain unapplied.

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
