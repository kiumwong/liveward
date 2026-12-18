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
