## Summary

- Accountable delivery owner:
- Authoring contributor(s) / implementation owner (ChatGPT, Muse, Dot or other):
- Independent reviewer (qualified non-author; third agent for mixed authorship):
- Assignment acknowledgment / development and test capability evidence (if newly assigned):
- Founder authorization link:
- Task status / handoff (if applicable):
- Risk tier and rationale (low / standard / high):
- Next action / owner / blocker (if any):
- Related issue / PR:
- Scope and user outcome:
- Base branch / dependent PRs:
- Version (or docs-only):

## Changes and acceptance

Describe what changed, why, and how to reproduce the intended behavior. Include screenshots or browser evidence for visual changes where available; do not include secrets, customer content or private data.

## Validation

- [ ] Checked open issues and PRs for overlapping work.
- [ ] Installed locked dependencies with Node 22 and npm ci.
- [ ] Ran npm run format and npm run check (Prettier, ESLint, syntax, unit tests).
- [ ] Ran npm run test:browser (real runtime/browser integration).
- [ ] Added relevant regression tests and updated documentation, or explained why not applicable.
- [ ] Reviewed security, privacy, accessibility, performance and licensing impact.

Evidence / CI links, test counts, failures or checks not run:

For high-risk changes, document threat/failure analysis, negative tests and rollback evidence. For low-risk changes, a concise diff-focused review is appropriate; all required checks and independent review still apply.

## UX and design acceptance (required for customer-facing releases)

- Customer-facing change? Yes / No (reason if not applicable):
- Design owner and independent design reviewer:
- Reviewed design revision / implementation head and base:
- User journey and acceptance criteria:
- Desktop/mobile, keyboard/accessibility, error and recovery evidence:
- Independent UX/design disposition and review link:
- Blocking findings resolved / limitations:

Non-author reviewer confirms applicability and acceptance; do not release customer-facing changes without independent UX/design acceptance. Re-review material revisions.

## Operational impact

- Incremental cost and quota impact:
- Dependencies, secrets, bindings and migrations (none or details):
- Risks, known limitations and rollback plan:
- Production acceptance steps:
- Studio: https://liveward.liveward-studio.workers.dev/
- Dashboard: https://liveward.liveward-studio.workers.dev/ops.html
- Health: https://liveward.liveward-studio.workers.dev/api/health

## Review and release

- [ ] Named non-author independently reviewed the exact current head and intended base; blocking findings resolved.
- Independent reviewer / disposition / review link:
- Reviewed head SHA / base:
- [ ] No author self-approval (including another session of the same agent); mixed authorship has a qualified uninvolved reviewer or explicit founder review.
- [ ] Required CI passed on the current head commit.
- [ ] Release is within founder-approved scope (standing merge authorization or specific approval link).
- [ ] Separately gated actions have explicit approval, or are not included.
- Merge owner / post-merge verification:
- Delivery outcome / verification evidence / unresolved blockers:

Do not merge until these release gates are met. Main triggers production deployment. Update the PR with actual deployment and verification status after the approved release.
