# Deployment runbook

## Current production

Worker liveward, D1 liveward (UUID in wrangler.jsonc), Workers AI binding, PILOT_TOKEN runtime secret, workers.dev URL enabled. Initial deployment used API-embedded assets. Existing DB schema was applied via SQL; do not recreate it. Secret value must never appear in GitHub, logs, or chat. No browser binding is configured; Browser Rendering is not activated. Migrations 0005 and 0006 are NOT applied; applying either needs separate founder approval. Migration 0004 (quality_metrics) is applied. For the serving feature/limits snapshot see [Current production](CURRENT-PRODUCTION.md); the exact serving build is tracked in [#40](https://github.com/kiumwong/liveward/issues/40) and the release ledger proposed in [PR #95](https://github.com/kiumwong/liveward/pull/95) (`docs/releases/README.md` and `docs/CAPABILITIES.md` once that PR merges) — do not duplicate that ledger here.

## Local checks

Node 22.13 or later (`.nvmrc`): `npm ci`, then `npm test` and `npm run check`. `npm ci` installs the locked Wrangler and the pre-push hook that refuses pushes to `main`. Use a distinct local .dev.vars and local D1 only. Run npx wrangler d1 migrations apply liveward --local, then npm run dev. Do not run remote migrations in CI or previews.

## Production migration / continuous delivery

Workers Builds is connected and deploys every merge to `main`. Steps 1–4 record the one-time setup; step 5 is the ongoing process.

1. Review foundation PR and require passing CI. Founder approves merge. Confirm free plan and eligible model in Cloudflare dashboard. Record current deployed version for rollback.
2. In existing liveward Worker > Settings > Builds connect GitHub (only kiumwong/liveward). Production branch main; root /; build command npm run check; deploy command npx wrangler deploy. Disable non-production builds. Do not create a duplicate Worker or use Pages.
3. Runtime PILOT_TOKEN already exists; do not set it as a build variable. Confirm Cloudflare preserves dashboard secrets on deployment; wrangler config keep_vars=true protects dashboard vars (not a substitute for verifying secret bindings).
4. Initial connection may trigger deployment. Verify root and static assets, GET /api/health (configured=true), unauthorized POST /api/publish returns 401, then founder manually tests AI and publish/read/unpublish. Never run AI calls automatically in CI. If failure, disable builds and roll back to previous Worker deployment in Cloudflare dashboard; rollback does not restore database contents.
5. For future changes: feature branch -> PR -> CI -> founder review -> main -> Workers Builds -> smoke check. Do not enable a second deployer. Migrations are separately approved and backward compatible; first migration is idempotent.

## Smoke check

Run `npm run smoke -- https://liveward.liveward-studio.workers.dev/` after a deployment. No token needed. It checks health, asset routes, the effective default model endpoint and unauthorized publishing. To verify a specific release with GET requests only, pass the expected model and actual package version from the reviewed release:

```sh
npm run smoke -- https://liveward.liveward-studio.workers.dev/ --read-only --expected-model @cf/google/gemma-4-26b-a4b-it --expected-version 0.5.1
```

The example uses the configured Gemma model and the current hardcoded health version. The version check detects a different reported version, not a stale build sharing the same version. Exact build identity and version reconciliation are tracked in [#40](https://github.com/kiumwong/liveward/issues/40); verify the deployed build against the reviewed commit separately. Accepted flags are `--read-only`, `--expected-model`, and `--expected-version`, with at most one positional HTTPS URL. Unknown flags and extra positionals fail before network requests. Update the expectations for subsequent releases. A mismatch, unavailable endpoint, or network error fails acceptance. The GET-only mode skips the unauthorized publishing check. Neither mode proves AI inference or authorized publishing; founder must test those privately. No AI quota is consumed by these smoke checks.

## Budget

No paid service or plan changes; use available free quotas, monitor usage in dashboard. Billing access is not API-verified: the billing/subscription API returns 403, so the Workers plan cannot be verified via API. Founder dashboard evidence on 2026-12-05 showed Workers Free — manual evidence only, not an API verification or a measurement of remaining quota — and a manual dashboard check is required before any cloud browser step (Gate C prerequisite in [issue #27](https://github.com/kiumwong/liveward/issues/27)). References: https://developers.cloudflare.com/workers/ci-cd/builds/ ; https://developers.cloudflare.com/workers/configuration/secrets/ ; https://developers.cloudflare.com/workers/static-assets/ ; https://developers.cloudflare.com/d1/

## Code quality

Use `npm ci` with the committed lockfile, `npm run lint:fix`, `npm run format`, and `npm run check` before commits. CI installs dependencies and checks formatting, lint, syntax and tests before merge. Cloudflare Builds already invokes `npm run check` before deploying. No paid tooling or runtime dependency is required.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation; feasibility research follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). No new paid resources or automatic production migrations.
