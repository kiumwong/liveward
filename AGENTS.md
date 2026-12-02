# Liveward agent instructions

Mission: bring any vision to life through creation and managed deployment. Read docs/BRD-PRD.md, MVP.md, ARCHITECTURE.md, ROADMAP.md, DECISIONS.md and DEPLOYMENT.md before changes. Keep scope founder-only static pilot until release gates are met.

- Use feature branches and PRs; do not push directly to main or deploy unreviewed changes. Founder explicitly approves production releases, paid services and all remote database migrations (including additive migrations).
- Run npm run check before claiming completion; disclose unrun tests and live verification. Keep tests credential-free and mock inference. No production calls that consume AI quota in CI.
- Never expose, rotate, replace or commit production secrets. Do not log prompts, HTML or tokens. Keep production database and preview/local data separate. Do not automatically run remote migrations.
- Treat all imported/generated code as untrusted. Keep API auth fail-closed, strict sandbox/CSP, size and quota guards. Do not onboard customers before origin/tenant isolation and security/legal review.
- Update requirements, acceptance tests, roadmap and decisions when behavior changes. Keep free-tier budget; no paid upgrade or new billed resources without founder approval. Report uncertainty, rollback plan and operational impact in every release PR.

## Required code quality gate

- Install the locked development dependencies with `npm ci` before editing or validating code (use Node 22). Run `npm run lint:fix` when helpful, then `npm run format`, then `npm run check` **before every source commit**. Never knowingly commit unformatted or failing source. Formatting covers JavaScript, CSS, HTML, JSON/config, Markdown and workflow YAML; ESLint checks JavaScript. Report any inability to run the gate and do not merge until CI passes.
- Keep formatting-only changes separate from behavior changes where practical. Do not reformat generated customer HTML or embedded data merely to satisfy repository tooling. Keep dependencies development-only, commit the package lock, and never commit secrets, node_modules or local state.

## Multi-agent collaboration (ChatGPT, Muse and other contributors)

All contributors follow the same rules. GitHub is the source of truth; the founder owns priorities and release authorization. Agent identity does not confer approval or production access.

- Before starting, read this file and the current requirements, fetch the latest main, and check open issues and PRs. Record the task, contributor, scope, expected acceptance criteria and related issue/PR. Coordinate overlapping files or dependencies before editing; do not duplicate, overwrite or silently supersede another contributor's work.
- Use a separate branch per task, preferably `agent/<contributor>/<short-task>` (existing branch names are valid). Keep PRs small and focused. Declare stacked PR dependencies explicitly; review the diff against the intended base and revalidate after retargeting or resolving conflicts. Never force-push another contributor's branch.
- Open a draft PR for incomplete or unvalidated work; use the repository PR template. Identify yourself as the authoring agent in the description. Review another agent's PR independently when requested; inspect the actual diff, requirements, test results and failure paths. Do not approve your own work or misrepresent a founder approval.
- Review priorities: security and privacy, data integrity, functional correctness, architecture, accessibility, visual quality, performance, cost, dependencies and licensing. Leave actionable findings with severity, file/location, impact and proposed fix. Block release for unresolved critical/high findings or failing required checks. Distinguish findings from optional suggestions; retest changes before resolving findings.
- Required checks: `npm ci`, `npm run format`, `npm run check`, and `npm run test:browser` using Node 22 and the locked dependencies. Keep CI credential-free. Browser integration is mandatory for a release; add regression coverage for changed behavior and verify desktop/mobile rendering for UI changes. Do not treat mocked tests as production acceptance. Disclose checks not run and their reasons; keep such work in draft until validated.
- Release ownership: only merge to main after required checks, independent review and explicit founder authorization for that release. Main triggers Cloudflare production builds, including documentation-only merges. No direct production changes, remote migrations, new credentials, paid resources or altered quotas without the relevant founder approval. Do not create a second deployment path.
- After an approved merge, verify the matching commit and successful Cloudflare build, public health/version, secret binding names/types only, and non-destructive database checks when applicable. Run authorized production acceptance separately without exposing tokens or silently consuming AI quota. Record rollback, known limitations and any unverified checks. Do not claim production success from a merge alone.
- Every handoff and development update should include the PR link, version or documentation-only scope, CI status, deployment status, current Studio and dashboard links, testing steps, known issues and incremental cost. Keep unavailable metrics explicit rather than reporting fabricated values or scores.
