# Architecture

GitHub is the source of truth. ChatGPT/Codex propose changes via feature branches and pull requests. GitHub Actions validates code without cloud credentials. Cloudflare Workers Builds is the intended sole production deployer, after approval and configuration.

Current runtime: Worker serves trusted static studio assets, API and sandboxed public HTML. D1 stores published snapshots and atomic UTC daily generation counters. Workers AI uses a configurable model. PILOT_TOKEN is a Cloudflare runtime secret, never a build variable or GitHub secret. The first API-upload deployment embedded UI assets; subsequent Wrangler releases use the source-controlled Worker Static Assets binding. This is an intentional migration, not a byte-for-byte match; verify browser behavior before enabling automated deployment.

Public content is restricted by CSP and sandbox, but shares a hostname with the pilot. Separate public serving origin and tenant isolation are mandatory before onboarding customers. Preview environments must use separate database and secrets; preview builds are disabled until that is implemented.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.
