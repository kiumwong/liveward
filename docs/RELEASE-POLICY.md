# Liveward release policy

Use three records with different purposes:

1. **[GitHub Releases](https://github.com/kiumwong/liveward/releases)** describe approved product milestones. Use one immutable SemVer tag for the exact verified source commit; use GitHub’s generated notes as a starting point, then curate user-facing changes, limitations, and known issues. Do not tag an unverified commit or move an existing release tag. If history is incomplete, label it as such; do not invent dates or version numbers.
2. **[Deployment ledger](releases/README.md)** records each production rollout, retry, rollback, and documentation-only build without implying a new product version. Append records instead of overwriting history. The last verified serving snapshot is not a live status feed.
3. **[Capability registry](CAPABILITIES.md)** describes what the observed serving build actually provides and to whom. Development and fixture-only work belongs in the [roadmap](https://github.com/kiumwong/liveward/issues/84), not the live inventory.

## Checklist

- Decide whether the change needs a SemVer release. For future deliberate releases, use patch for backward-compatible fixes, minor for backward-compatible features and the existing pre-1.0 policy for incompatible changes; announce any breaking change explicitly. A deployment alone never changes a version.
- Record PRs, exact source SHA, required checks (including browser where applicable), independent review and founder authorization before merging. A docs-only merge to main also triggers the current Cloudflare build. Do not use tags to trigger production or create a second deployment path.
- Record the UTC deployment time/ID, Cloudflare Worker version and build IDs, source mapping and outcome, traffic split, migrations (or none), cost and quota evidence, and prior known-good version. Confirm what is serving from the control plane; never infer it from main or health semver.
- Verify read-only health and effective model separately. Add feature-level results with dates, test context and limitations. Do not run live inference, customer data tests or mutations absent separate authorization. Record unknown as unknown.
- Keep rollback instructions with the record: identify the previous healthy Worker version, review migration compatibility and obtain authorization before rollback. Verify traffic, exact source mapping and health again afterwards. Record any failed or rolled-back rollout without calling it current.
- Only then draft the product release against the exact verified commit. Check existing refs and releases before tagging. A tag/release publication requires a supported authorized GitHub surface, independent approval of notes and explicit release authorization. Neither opening this docs PR nor merging it publishes a tag or release.

## Roles and notes

- Dot prepares and maintains the records and sends concise verified updates. Claude supplies technical deployment and rollback evidence. Muse checks customer wording and product acceptance. ChatGPT reviews policy and release acceptance; Kiu authorizes production release and material scope/expense decisions.
- `.github/release.yml` proposes label categories. It creates no labels, permissions, workflow or deployment; use the catch-all for unlabelled changes until labels are approved and provisioned. Generated notes do not establish production availability.
- Use stable IDs, UTC timestamps, exact links, and concise wording. Do not store credentials, prompts, customer data, or unpublished site content. The dashboard tab is a separate reviewed project; if built, it should read a version-controlled manifest and display last-verified time and stale/unknown states.
