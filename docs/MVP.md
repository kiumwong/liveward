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
- Limit generation to 10 attempts per UTC day for the pilot; provider free quotas may be lower.
- Verify deployed URL independently, including mobile layout, permissions and quota failure.

## Deferred

Customer auth, persistent project management, release history and rollback, custom domains, cross-origin customer hosting, dynamic app code, payments, MCP and monitoring. The private pilot is not a public SaaS.

## Decisions

Use dependency-light HTML/CSS/JS initially rather than React for speed; revisit once the vertical slice is proven. Cloudflare Worker serves static UI and API; D1 persists published HTML. Use a configurable model binding. No R2 needed for text-only MVP. Do not activate paid resources without approval.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). Create from authorized website snapshots, public GitHub repository metadata, and local REA summaries; normalize evidence, preserve source identifiers, and ground generation in bounded observations. This release does not crawl arbitrary websites, reuse external code, run REA remotely, or execute customer applications. Next: visual analysis, licensed composition, project persistence and isolated browser evaluation.
