## Summary

- Authoring contributor / agent:
- Related issue / PR:
- Scope and user outcome:
- Base branch / dependent PRs:
- Version (or docs-only):

## Changes and acceptance

Describe what changed, why, and how to reproduce the intended behavior. Include screenshots or browser evidence for visual changes where available; do not include secrets, customer content or private data.

## Studio V8 design review

For customer-facing changes, follow the [approved V8 reference](https://github.com/kiumwong/liveward/blob/main/docs/STUDIO-DESIGN.md). For other changes, enter N/A.

- Screen, state and matching V8 pattern:
- Desktop and mobile evidence with viewport widths:
- Compare font family, size, weight, line height, formatting, spacing, brand, controls and interaction states:
- Placeholder image changes, usage rights, framing and alternative text:
- Any deviation and link to Kiu’s decision:

## Validation

- [ ] Checked open issues and PRs for overlapping work.
- [ ] Installed locked dependencies with Node 22 and npm ci.
- [ ] Ran npm run format and npm run check (Prettier, ESLint, syntax, unit tests).
- [ ] Ran npm run test:browser (real runtime/browser integration).
- [ ] Added relevant regression tests and updated documentation, or explained why not applicable.
- [ ] Reviewed security, privacy, accessibility, performance and licensing impact.

Evidence / CI links, test counts, failures or checks not run:

## Operational impact

- Incremental cost and quota impact:
- Dependencies, secrets, bindings and migrations (none or details):
- Risks, known limitations and rollback plan:
- Production acceptance steps:
- Studio: https://liveward.liveward-studio.workers.dev/
- Dashboard: https://liveward.liveward-studio.workers.dev/ops.html
- Health: https://liveward.liveward-studio.workers.dev/api/health

## Review and release

- [ ] Independent review completed; blocking findings resolved.
- [ ] Required CI passed on the current head commit.
- [ ] Founder explicitly approved this release and any remote migration / paid changes.

Do not merge until these release gates are met. Main triggers production deployment. Update the PR with actual deployment and verification status after the approved release.
