# Liveward agent instructions

Mission: bring any vision to life through creation and managed deployment. Read docs/BRD-PRD.md, MVP.md, ARCHITECTURE.md, ROADMAP.md, DECISIONS.md and DEPLOYMENT.md before changes. Keep scope founder-only static pilot until release gates are met.

- Use feature branches and PRs; do not push directly to main or deploy unreviewed changes. Founder approves production release, paid services and destructive migrations.
- Run npm run check before claiming completion; disclose unrun tests and live verification. Keep tests credential-free and mock inference. No production calls that consume AI quota in CI.
- Never expose, rotate, replace or commit production secrets. Do not log prompts, HTML or tokens. Keep production database and preview/local data separate. Do not automatically run remote migrations.
- Treat all imported/generated code as untrusted. Keep API auth fail-closed, strict sandbox/CSP, size and quota guards. Do not onboard customers before origin/tenant isolation and security/legal review.
- Update requirements, acceptance tests, roadmap and decisions when behavior changes. Keep free-tier budget; no paid upgrade or new billed resources without founder approval. Report uncertainty, rollback plan and operational impact in every release PR.

## Required code quality gate

- Install the locked development dependencies with `npm ci` before editing or validating code (use Node 22). Run `npm run lint:fix` when helpful, then `npm run format`, then `npm run check` **before every source commit**. Never knowingly commit unformatted or failing source. Formatting covers JavaScript, CSS, HTML, JSON/config, Markdown and workflow YAML; ESLint checks JavaScript. Report any inability to run the gate and do not merge until CI passes.
- Keep formatting-only changes separate from behavior changes where practical. Do not reformat generated customer HTML or embedded data merely to satisfy repository tooling. Keep dependencies development-only, commit the package lock, and never commit secrets, node_modules or local state.
