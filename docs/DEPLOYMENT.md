# Deployment runbook

## Current production

Worker liveward, D1 liveward (UUID in wrangler.jsonc), Workers AI binding, PILOT_TOKEN runtime secret, workers.dev URL enabled. Initial deployment used API-embedded assets. Existing DB schema was applied via SQL; do not recreate it. Secret value must never appear in GitHub, logs, or chat.

## Local checks

Node 22: npm test; npm run check. Install Wrangler with npm install for local development. Use a distinct local .dev.vars and local D1 only. Run npx wrangler d1 migrations apply liveward --local, then npm run dev. Do not run remote migrations in CI or previews.

## Production migration / continuous delivery

1. Review foundation PR and require passing CI. Founder approves merge. Confirm free plan and eligible model in Cloudflare dashboard. Record current deployed version for rollback.
2. In existing liveward Worker > Settings > Builds connect GitHub (only kiumwong/liveward). Production branch main; root /; build command npm run check; deploy command npx wrangler deploy. Disable non-production builds. Do not create a duplicate Worker or use Pages.
3. Runtime PILOT_TOKEN already exists; do not set it as a build variable. Confirm Cloudflare preserves dashboard secrets on deployment; wrangler config keep_vars=true protects dashboard vars (not a substitute for verifying secret bindings).
4. Initial connection may trigger deployment. Verify root and static assets, GET /api/health (configured=true), unauthorized POST /api/publish returns 401, then founder manually tests AI and publish/read/unpublish. Never run AI calls automatically in CI. If failure, disable builds and roll back to previous Worker deployment in Cloudflare dashboard; rollback does not restore database contents.
5. For future changes: feature branch -> PR -> CI -> founder review -> main -> Workers Builds -> smoke check. Do not enable a second deployer. Migrations are separately approved and backward compatible; first migration is idempotent.

## Smoke check

Run `npm run smoke -- https://liveward.liveward-studio.workers.dev/` after a deployment. No token needed. It checks health, assets, the effective model and unauthorized publishing.

For release acceptance, first verify the Cloudflare Workers Builds record matches the reviewed main commit and identify its active Worker version UUID. Use that UUID, not the deployment UUID, as the expected build ID:

```sh
npm run smoke -- https://liveward.liveward-studio.workers.dev/ --read-only --expected-model @cf/google/gemma-4-26b-a4b-it --expected-version 0.5.1 --expected-build-id "$EXPECTED_WORKER_VERSION_ID"
```

The example targets the proposed 0.5.1 release; use actual approved release values and set the expected UUID from the verified Cloudflare record. The package version is the source of the health version; the [version metadata binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/) supplies the serving Worker version ID. Only the opaque UUID is exposed; missing or invalid metadata returns null and exact-ID smoke acceptance fails. The semantic version alone cannot identify a specific build. A successful health request verifies the serving version for that request, not every request during gradual rollout or a Git commit mapping by itself.

Accepted flags are `--read-only`, `--expected-model`, `--expected-version`, and `--expected-build-id`, with at most one positional HTTPS URL. Unknown flags and extra positionals fail before requests. A mismatch, unavailable endpoint, or network error fails acceptance. GET-only mode skips the unauthorized publishing check. Neither mode proves AI inference or authorized publishing; founder must test those privately. No AI quota is consumed.

## Budget

No paid service or plan changes; use available free quotas, monitor usage in dashboard. Billing access not verified. References: https://developers.cloudflare.com/workers/ci-cd/builds/ ; https://developers.cloudflare.com/workers/configuration/secrets/ ; https://developers.cloudflare.com/workers/static-assets/ ; https://developers.cloudflare.com/d1/

## Code quality

Use `npm ci` with the committed lockfile, `npm run lint:fix`, `npm run format`, and `npm run check` before commits. CI installs dependencies and checks formatting, lint, syntax and tests before merge. Cloudflare Builds already invokes `npm run check` before deploying. No paid tooling or runtime dependency is required.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.
