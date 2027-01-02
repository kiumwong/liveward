# Deployment runbook

**V0.5.9 hold (December 23, 2026):** follow the [current release gates](V0.5.9.md), [capacity cutover review](V0.5.9-capacity-review.md) and [receipt review](V0.5.9-receipt-provisioning-review.md) before using this historical runbook. No remote migration or generic deployment command may be run for this candidate without scoped approval. Merge to main can trigger production deployment; a flag-off deployment and activation are separate decisions. The existing receipt schema is empty and not proof of authority.

## Current production

Worker liveward, D1 liveward (UUID in wrangler.jsonc), Workers AI binding, PILOT_TOKEN runtime secret, workers.dev URL enabled. Initial deployment used API-embedded assets. Existing DB schema was applied via SQL; do not recreate it. Secret value must never appear in GitHub, logs, or chat.

## Local checks

Node 22.13 or later (`.nvmrc`): `npm ci`, then `npm test` and `npm run check`. `npm ci` installs the locked Wrangler and the pre-push hook that refuses pushes to `main`. Use a distinct local .dev.vars and local D1 only. Run npx wrangler d1 migrations apply liveward --local, then npm run dev. Do not run remote migrations in CI or previews.

## Production migration / continuous delivery

Workers Builds is connected and deploys every merge to `main`. Steps 1–4 record the one-time setup; step 5 is the ongoing process.

1. Review foundation PR and require passing CI. Founder approves merge. Confirm free plan and eligible model in Cloudflare dashboard. Record current deployed version for rollback.
2. In existing liveward Worker > Settings > Builds connect GitHub (only kiumwong/liveward). Production branch main; root /; build command npm run check; deploy command npx wrangler deploy. Disable non-production builds. Do not create a duplicate Worker or use Pages (founder-approved exception, Dec 10, 2026: the static-only `liveward-sites` Worker and its deployer per V0.6-static-hosting.md; the deployer's code also deploys only from `main` through Workers Builds).
3. Runtime PILOT_TOKEN already exists; do not set it as a build variable. Confirm Cloudflare preserves dashboard secrets on deployment; wrangler config keep_vars=true protects dashboard vars (not a substitute for verifying secret bindings).
4. Initial connection may trigger deployment. Verify root and static assets, GET /api/health (configured=true), unauthorized POST /api/publish returns 401, then founder manually tests AI and publish/read/unpublish. Never run AI calls automatically in CI. If failure, disable builds and roll back to previous Worker deployment in Cloudflare dashboard; rollback does not restore database contents.
5. For future changes: feature branch -> PR -> CI -> founder review -> main -> Workers Builds -> smoke check. Do not enable a second deployer (sole exception: customer site files to the static `liveward-sites` Worker, founder decision Dec 10, 2026; see V0.6-static-hosting.md). Migrations are separately approved and backward compatible; first migration is idempotent.

## Hourly sign-in cleanup

`wrangler.jsonc` owns the live schedule: one trigger, `17 * * * *` UTC, which runs the bounded sign-in retention in `src/auth/public-oauth-retention.mjs`. It keeps the privacy notice's targets: expired sign-in attempts after 24 hours, expired public sessions after seven days. `PUBLIC_AUTH_CLEANUP_ENABLED` must also be `true`.

Every deployment resets the live schedules to that list, so a trigger removed in the dashboard returns with the next merge. For a maintenance window that must stop the cleanup across deployments, set `WORKSPACE_MAINTENANCE_FENCE` or commit `"crons": []`; deleting the `triggers` key leaves the live schedule running. The account closure schedules (minutes 37 and 57) stay out until separately approved.

A successful scheduled event is not proof of deletion, because disabled cleanup also returns normally. After a deployment, confirm the trigger is listed, a run succeeded, and the aggregate count of sign-in challenges older than 25 hours that no sign-in flow references is zero.

## Generation Durable Object

`wrangler.jsonc` declares one Durable Object class, `GenerationObject`, bound as `GENERATIONS` (#245). It is SQLite-backed, the only kind Workers Free offers. No route uses it yet, so it receives no requests and costs nothing.

**Its first deployment is one-way.** Cloudflare refuses to roll a Worker back to a version from before a Durable Object class was added ([rollback limits](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings)). From then on, undo an older release by reverting its commit and deploying again; a dashboard rollback works only to this deployment or a later one. That is why the class ships alone. When reverting, keep the class export in `src/worker.mjs`, its file, the `durable_objects` block and the `migrations` list exactly as deployed, even if the reverted commit is the one that added them. Wrangler compares the live `v1` tag with that list and sends the migration only when it is new, so such a deployment creates and deletes nothing. `npx wrangler deploy` applies the migration; `wrangler versions upload` cannot. Never edit or remove the `v1` migration entry.

After that deployment, confirm in the dashboard that the Worker lists the `GENERATIONS` binding, then run the smoke check below and record the new version as the earliest rollback target.

## Smoke check

Run `npm run smoke -- https://liveward.liveward-studio.workers.dev/` after a deployment. No token needed. It checks health, asset routes and the Studio security headers (`nosniff`, `frame-ancestors 'none'`), that health reports feature switches only as booleans, that `/api/auth/session` without a cookie is signed out with no capabilities, the effective default model endpoint, and that a tokenless publish and generate are both refused (401) before any quota is charged. Pass `--expect-guest off` (or `on`) to check the guest generation switch. To verify a specific release with GET requests only, pass the expected model and actual package version from the reviewed release:

```sh
npm run smoke -- https://liveward.liveward-studio.workers.dev/ --read-only --expected-model @cf/google/gemma-4-26b-a4b-it --expected-version 0.5.1
```

The example uses the configured Gemma model and the current hardcoded health version. The version check detects a different reported version, not a stale build sharing the same version. Exact build identity and version reconciliation are tracked in [#40](https://github.com/kiumwong/liveward/issues/40); verify the deployed build against the reviewed commit separately. Accepted flags are `--read-only`, `--expected-model`, and `--expected-version`, with at most one positional HTTPS URL. Unknown flags and extra positionals fail before network requests. Update the expectations for subsequent releases. A mismatch, unavailable endpoint, or network error fails acceptance. The GET-only mode skips the unauthorized publishing check. Neither mode proves AI inference or authorized publishing; founder must test those privately. No AI quota is consumed by these smoke checks.

## Budget

No paid service or plan changes; use available free quotas, monitor usage in dashboard. Billing access not verified. References: https://developers.cloudflare.com/workers/ci-cd/builds/ ; https://developers.cloudflare.com/workers/configuration/secrets/ ; https://developers.cloudflare.com/workers/static-assets/ ; https://developers.cloudflare.com/d1/

## Code quality

Use `npm ci` with the committed lockfile, `npm run lint:fix`, `npm run format`, and `npm run check` before commits. CI installs dependencies and checks formatting, lint, syntax and tests before merge. Cloudflare Builds already invokes `npm run check` before deploying. No paid tooling or runtime dependency is required.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.
