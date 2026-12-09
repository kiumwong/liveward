# Current production: founder pilot

Production snapshot updated December 8, 2026. This page describes the
**serving build's features and limits**, not everything on the roadmap or
in open PRs. It is a snapshot, not a live status feed.

- [Studio](https://liveward.liveward-studio.workers.dev/) and
  [founder dashboard](https://liveward.liveward-studio.workers.dev/ops.html).
- Version **0.5.1** is live: [health](https://liveward.liveward-studio.workers.dev/api/health)
  was verified for this update (the #96 documentation/version change merged
  and its deployment was verified). The version label is not an exact build
  identifier.
- **Exact serving build: unverified in this snapshot.** No fresh
  Cloudflare-version-to-GitHub-commit match is asserted here; a fresh
  version-to-commit match is still owed for this page. Exact build identity
  is tracked in [#40](https://github.com/kiumwong/liveward/issues/40) and in
  the deployment ledger proposed in
  [PR #95](https://github.com/kiumwong/liveward/pull/95)
  (`docs/releases/README.md`, with `docs/CAPABILITIES.md` as the capability
  registry, once that PR merges). That ledger — not this page — is the
  deployment record; this page stays the feature/limits snapshot and does
  not duplicate the ledger or capability tables.
- [Effective model](https://liveward.liveward-studio.workers.dev/api/model-default):
  Gemma 4 26B is the configured/effective default. The four-model allowlist
  is live (#35/#37 merged).
- Limits: **25 generation attempts and 10,000 reserved neurons per UTC
  day** (#89); the neuron ceiling is the hard bound, so 25 maximum-size
  attempts are not guaranteed (see [model catalog](model-catalog.md) for
  the arithmetic). Provider and shared-account limits remain separate.
- Repository safeguards (#93): a pre-push hook refuses pushes to `main` and
  the `Main guard` workflow alerts on non-PR changes to `main`. GitHub is on
  the Free plan, so these are process rules, not server-enforced branch
  protection.
- Historical note: the previous snapshot (verified December 6, 2026)
  reported version `0.5.0` serving commit `ea03ecbe`. That is a dated
  historical record, superseded by the 0.5.1 snapshot above; see the
  PR #95 ledger for the full build-mapping history.

## Available today

- **Create and refine:** Generate a complete standalone HTML website from a
  brief or refine the current draft. Import HTML or load the built-in sample.
  A failed generation leaves the previous draft unchanged.
- **Models:** The four explicit choices are Gemma 4 26B, Qwen 2.5 Coder 32B,
  GLM 4.7 Flash, and GPT-OSS 120B. Auto uses the effective configured default.
  [PR #44](https://github.com/kiumwong/liveward/pull/44) raised the GLM-only
  requested completion cap to 16,384 without disabling reasoning or changing
  the other models; that change is merged, but a live GLM run has not
  verified that the provider honors the higher cap. See
  [model catalog and dispatch limits](model-catalog.md).
- **Design inspiration:** Optionally add up to three authorized public HTTPS
  URLs. Bounded analysis and isolated desktop/mobile layout measurements can
  inform colors, typography, hierarchy, and spacing. The brief takes
  precedence. Blocked or JavaScript-heavy sites can return limited evidence;
  oversized inspiration pages yield bounded partial evidence instead of
  failing solely for size (#55, merged and live). The product does not clone
  the reference, copy source assets, or capture a full live-site screenshot.
- **Edit, preview, and artwork:** Edit HTML directly, preview in sandboxed
  desktop/mobile views, embed a local JPEG/PNG/WebP, or insert one of six
  bundled illustrations. The picker starts on Match my brief. Repair
  diagnostics show common unsupported image, link, or embed repairs;
  repair is not a general-purpose sanitizer.
- **Publish and export:** Export standalone HTML, publish a static snapshot
  at a public HTTPS Liveward URL, or unpublish that release. Publishing and
  other mutations require founder access. The Studio documents a 160 KB HTML
  limit; see the implementation for operation-specific checks.
- **Operations:** Generate, refine, and publish show activity and errors.
  The authenticated dashboard shows product, reference, and repair metrics
  where available; it does not show provider billing or account-wide
  remaining quota. The app reserves attempts and estimated neurons before
  dispatch, within its UTC-day limits; provider and shared-account limits
  remain separate. Account-plan evidence is manual only (founder dashboard
  evidence December 5, 2026 showed Workers Free; the billing API returns
  403, so the plan is not API-verified).

## Not deployed in this snapshot

- The wider model catalog beyond the four above, the live benchmark (no
  attempts have run; harness is draft PR #70, superseding #34), and runtime
  build identity in health. See
  [#33](https://github.com/kiumwong/liveward/issues/33),
  [#26](https://github.com/kiumwong/liveward/issues/26), and
  [#40](https://github.com/kiumwong/liveward/issues/40).
- Curated licensed photography, built-in AI image generation, reference
  palette verification, cloud browser fallback, and resumable generation
  are not established as serving in this snapshot. See
  [#51](https://github.com/kiumwong/liveward/pull/51),
  [#47](https://github.com/kiumwong/liveward/pull/47),
  [#27](https://github.com/kiumwong/liveward/issues/27), and
  [#45](https://github.com/kiumwong/liveward/issues/45). Browser feasibility
  is gated: ChatGPT gave a CONDITIONAL GO on December 5, 2026 to Gate B
  local/offline only, Gate B is blocked until PR #70 qualifies, Gate C is
  not authorized, and PR #25 remains a held draft. Migrations 0005 and 0006
  remain unapplied.
- Public signup, persistent editable projects and revision history, custom
  domains, customer backends, or full-stack application hosting.

Use [RFC-001](https://github.com/kiumwong/liveward/issues/23) for approved
sequencing and [the deployment runbook](DEPLOYMENT.md) for release
verification. A proposal, passing CI, or a merge alone does not prove a
feature is serving. Update this snapshot only after matching the serving
Cloudflare version to the GitHub commit and checking the relevant endpoints;
until that match is done, keep the unverified flag above.
