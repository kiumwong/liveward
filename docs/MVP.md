# Liveward — MVP implementation brief

Compare the implemented user journey against V8 on desktop and mobile. Keep the functional acceptance criteria below. See the [Studio V8 design standard](STUDIO-DESIGN.md).

Release scope update (December 23, 2026): this is the original pilot brief. The next inactive private Workspace release does not include public publishing or guest generation. See [V0.5.9 scope and acceptance](V0.5.9.md) for current gates.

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

## Decisions

Use dependency-light HTML/CSS/JS initially rather than React for speed; revisit once the vertical slice is proven. Cloudflare Worker serves static UI and API; D1 persists published HTML. Use a configurable model binding. No R2 needed for text-only MVP. Do not activate paid resources without approval.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.
