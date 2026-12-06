# Current production: founder pilot

Production snapshot verified on December 6, 2026 at 10:35 UTC. This page
describes the **serving build**, not everything on the roadmap or in open PRs.

- [Studio](https://liveward.liveward-studio.workers.dev/) and
  [founder dashboard](https://liveward.liveward-studio.workers.dev/ops.html).
- [Health](https://liveward.liveward-studio.workers.dev/api/health) returned
  HTTP 200, `ok`, `configured: true`, and version `0.5.0`. That version label
  is not an exact build identifier.
- Cloudflare Workers Builds matched the successful version
  `ca52c62b-2464-4be0-a7e7-d5291cb0f020` (100% of traffic) to
  [GitHub commit `ea03ecbe`](https://github.com/kiumwong/liveward/commit/ea03ecbedde3f2ab89c7dec0dac043b645e171bf).
- [Effective model](https://liveward.liveward-studio.workers.dev/api/model-default)
  returned Gemma 4 26B. No inference, publishing, migration or billing change
  was made to verify this snapshot.

## Available today

- **Create and refine:** Generate a complete standalone HTML website from a
  brief or refine the current draft. Import HTML or load the built-in sample.
  A failed generation leaves the previous draft unchanged.
- **Models:** The four explicit choices are Gemma 4 26B, Qwen 2.5 Coder 32B,
  GLM 4.7 Flash, and GPT-OSS 120B. Auto uses the effective configured default.
  [PR #44](https://github.com/kiumwong/liveward/pull/44) raises the GLM-only
  requested completion cap to 16,384 without disabling reasoning or changing
  the other models. A live GLM run has not verified that the provider honors
  the higher cap. See [model catalog and dispatch limits](model-catalog.md).
- **Design inspiration:** Optionally add up to three authorized public HTTPS
  URLs. Bounded analysis and isolated desktop/mobile layout measurements can
  inform colors, typography, hierarchy, and spacing. The brief takes
  precedence. Blocked or JavaScript-heavy sites can return limited evidence;
  the product does not clone the reference, copy source assets, or capture
  a full live-site screenshot.
- **Edit, preview, and artwork:** Edit HTML directly, preview in sandboxed
  desktop/mobile views, embed a local JPEG/PNG/WebP, or insert one of six
  bundled illustrations. The picker starts on Match my brief. Repair
  diagnostics show common unsupported image, link, or embed repairs;
  repair is not a general-purpose sanitizer.
- **Publish and export:** Export standalone HTML, publish a static snapshot
  at a public HTTPS Liveward URL, or unpublish that release. Publishing and
  other mutations require founder access. The Studio documents a 160 KB HTML limit; see the implementation for
  operation-specific checks.
- **Operations:** Generate, refine, and publish show activity and errors.
  The authenticated dashboard shows product, reference, and repair metrics
  where available; it does not show provider billing or account-wide
  remaining quota. The app reserves attempts and estimated neurons before
  dispatch, within its UTC-day limits; provider and shared-account limits
  remain separate.

## Not deployed in this snapshot

- Expanded model catalog beyond the four above, the live benchmark, and
  runtime build identity in health. See
  [#33](https://github.com/kiumwong/liveward/issues/33),
  [#26](https://github.com/kiumwong/liveward/issues/26), and
  [#40](https://github.com/kiumwong/liveward/issues/40).
- Curated licensed photography, built-in AI image generation, reference
  palette verification, cloud browser fallback, and resumable generation.
  See [#51](https://github.com/kiumwong/liveward/pull/51),
  [#47](https://github.com/kiumwong/liveward/pull/47),
  [#27](https://github.com/kiumwong/liveward/issues/27), and
  [#45](https://github.com/kiumwong/liveward/issues/45).
- Public signup, persistent editable projects and revision history, custom
  domains, customer backends, or full-stack application hosting.

Use [RFC-001](https://github.com/kiumwong/liveward/issues/23) for approved
sequencing and [the deployment runbook](DEPLOYMENT.md) for release
verification. A proposal, passing CI, or a merge alone does not prove a
feature is serving. Update this snapshot only after matching the serving
Cloudflare version to the GitHub commit and checking the relevant endpoints.
