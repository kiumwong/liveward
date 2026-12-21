# Offline photography intent benchmark — LW165-PHOTO-MATCH-02

Review-only synthetic evaluation set. No provider API, network photo search, AI inference, user data, or production enablement. Labels are proposed product/design judgments, not independently adjudicated ground truth. A recognized category is **not** permission to use all its images.

- 120 briefs: eight per existing industry (including two multilingual per group) and 24 unsupported/ambiguous business types.
- Expected values indicate primary business intent; null indicates an unsupported/ambiguous type where the current taxonomy should abstain. Several supported labels intentionally represent specialties without suitable current photography (e.g. yoga and roofing). Asset-level relevance is a separate mandatory gate.
- Baseline audit against PR #187 exact `9ad8a6d` extracted 12 regular expressions and replicated its single-hit classifier. This is not a full route or visual test.

| Metric                                | Baseline |
| ------------------------------------- | -------- |
| Correct supported classification      | 54/96    |
| Wrong positive classification         | 7        |
| Supported brief incorrectly abstained | 42       |
| Correct unsupported abstention        | 17/24    |
| Overall accuracy                      | 59.2%    |
| Precision among classified briefs     | 88.5%    |
| Correct coverage of supported briefs  | 56.3%    |

Use `fixtures/photo-intent-benchmark.json` for deterministic regression and future comparisons. Keep labels frozen after independent review, avoid tuning solely to this corpus, and hold out additional unseen briefs. Do not treat these figures as customer production accuracy. In the next stage, independently review asset-level subject/specialty/section relevance and actual rendered pages, with zero known false product/premises claims as an activation requirement. Keep flag-off prompt parity exact, no unverified catalog assets, no extra inference call, 4-photo and document budgets unchanged.

Independent recheck by Dot at detector `16c581f`: ordinary businesses 53/72 correct, multilingual 1/24 correct, and unsupported 17/24 correctly abstained. The next iteration must improve multilingual and incidental-mention handling; independent holdout remains separate.

Version 1 is fixed to 72 ordinary business, 24 multilingual and 24 unsupported cases; each of the twelve named industries must have six ordinary and two multilingual cases. The runner validates these invariants before scoring, including group relabeling and cross-industry imbalance negative controls. Labels are unchanged; no holdout has been executed.

## Independent blind holdout — proposed protocol, not executed

Use 96 separately authored, synthetic briefs never used for detector tuning:
four ordinary and two multilingual per each of the twelve industries, plus
24 unsupported or ambiguous businesses. Include specialties, incidental
mentions, competing inspirations and unsupported software/informational
requests. Dot/Muse independently author and adjudicate the labels; the
detector author may not see the briefs or labels until the candidate is frozen.
Normalized exact duplicate/overlapping development briefs are rejected by
the runner; semantic independence still requires the nonauthor review.

A reviewer records the SHA-256 of the separate brief and label files **before
tuning**, keeps their contents private, and later records the exact trusted
standalone detector source and complete catalog-manifest digest. Commit the
lock and candidate identity to the existing PR discussion before revealing
briefs; do not store actual holdout labels in the repo. The two files have
`protocol: "liveward-photo-holdout-v1"`, the same `setId`, and `cases`.
Brief rows contain opaque `id` (h-001 through h-096) and `brief` only; label
rows contain the same ID, `expected` (taxonomy value or null) and `group`
(business, multilingual or unsupported). The lock also contains:

- `protocol` and `setId`;
- `developmentSha256`, the exact frozen development fixture digest;
- `briefsSha256` and `labelsSha256`, from the independent reviewer;
- `detectorSha256` and `catalogSha256`, of the pinned candidate and catalog
  manifest (the manifest must identify its asset/eligibility evidence);
- `detectorMode`, explicitly `legacy` (flag-off) or `expanded` (candidate).
  Missing/unknown modes fail closed; the selected mode is part of the exact
  lock hash and scored report, not a CLI override. The brief/label commitments
  and schema are unchanged.

For a paired test, record two distinct exact locks for the same brief and
label commitments, with exact detector/catalog hashes and the explicit mode
per side before opening the briefs. Mode binding proves which option was
passed, not that arbitrary detector code honors it; independently verify the
pinned detector supports the mode and retains flag-off parity. A legacy
mode supports fewer industries by design; report subgroup denominators and
do not interpret the legacy comparison as a twelve-industry capability.
Commit both prediction digests before opening the sealed labels for scoring.
The programmatic paired scorer requires legacy baseline → expanded candidate
and identical detector and catalog bytes, so only the mode differs. Its
aggregate report includes each side’s mode, lock hash, and prediction hash.
It also includes absolute supported correct and unsupported false-match
counts (with denominators) per side, plus per-industry paired changes for
supported cases. Relative wins and losses alone cannot establish an
absolute ceiling. The tool does not choose thresholds or issue a launch
verdict. Unsupported cases are combined by default. The paired comparison optionally
accepts a private English/other map and its separately committed byte digest;
pass `{ mapBytes, committedMapSha256 }` as `unsupportedLanguages`. The exact
JSON envelope is `{ protocol, setId, cases }` with protocol
`liveward-photo-unsupported-language-v1` and `{ id, language }` rows using
`english` or `other`. The map must cover exactly the unsupported cases in the
same set. Only per-side false-match counts and denominators are returned. Keep map membership private,
freeze its rubric and digest before prediction, and keep independent custody
and both dated prediction commitments before opening labels. This optional
reporting path neither verifies chronology nor authorizes a real benchmark.

Run offline from a trusted local repository:

```sh
node scripts/audit-photo-holdout.mjs predict lock.json briefs.json detector.js catalog-manifest.json > predictions.json
sha256sum predictions.json
```

Record the predictions hash with the nonauthor before opening the labels.
Then verify and score the pair using the aggregate-only entry point; the
optional private locale map and its separately preregistered digest must be
supplied together:

```sh
node scripts/audit-photo-holdout-compare.mjs briefs.json labels.json \
  legacy-lock.json legacy-predictions.json "$LEGACY_COMMITTED_SHA256" \
  expanded-lock.json expanded-predictions.json "$EXPANDED_COMMITTED_SHA256" \
  private-locale-map.json "$MAP_COMMITTED_SHA256"
```

Supply the three independently recorded digests as environment variables.
Omit both final arguments to produce an unsplit aggregate. The approved split
requires both. Only aggregates and provenance hashes reach stdout; validation
errors are generic and write nothing to stdout. A verified locale map adds only its
`unsupportedLanguageMapSha256` digest alongside the language totals; without a map
both fields are omitted. This does not verify custody
or chronology. The legacy single-side command below is only for private
custodian diagnostics; its output includes case-level failures and must not
be published:

```sh
node scripts/audit-photo-holdout.mjs score lock.json briefs.json labels.json predictions.json <committed-predictions-sha256>
```

The tool validates hashes, split, per-industry denominators, IDs and taxonomy;
timestamps and nonauthor custody must be evidenced separately. Run once per
sealed set; a later tuning cycle needs a new unseen set. Publish subgroup and
industry counts including misses, wrong positives and abstentions. Numeric
activation thresholds require product/design agreement before the run.

Separate **asset relevance review**: using independently rendered offline
fixtures from the same pinned resolver and manifest, two nonauthor raters
score each expected hero/product/section slot for subject and specialty fit
(relevant, irrelevant, missing/abstained), provenance/disclosure and whether
the image falsely implies the customer's actual product or premises
(yes/no). Reconcile differences, record denominator per slot and per group,
and record fallback/unsupported outcomes without excluding misses. No known
misleading product/premises claims may remain before recommending activation.
Intent success is not evidence of image fit, rights or production readiness.
No provider calls, image acquisition, real-user data or switch-on is authorized.
