# Narrow Gemma release (issue #33)

The API and Studio allow only Gemma 4 26B, Qwen 2.5 Coder 32B, GLM 4.7 Flash,
and GPT-OSS 120B. Eight other candidates from #35 are deferred. The configured
Worker AI_MODEL selects the default; an unknown configured ID fails closed.
The Studio reads the effective default from the Worker. The checked-in
configuration requests Gemma, but keep_vars preserves dashboard overrides.

## Dispatch protection

A conservative byte-based estimate of the complete serialized messages plus
1,024 bytes of template allowance is checked against the model context window
and published input/output rates. Provider-specific tokenization, hidden
reasoning accounting, and the template allowance require independent review.
The app atomically reserves one attempt and the estimated upper neuron charge
in the existing generation_quota table before dispatch. No migration is
required. The companion key starts with !neurons: and sorts before calendar
dates, so existing date-range metrics exclude it. Existing days with attempts
but no neuron reservation history fail closed until the next UTC day.
Reservations are never refunded, including on failed or unmetered calls.
The limits are ten attempts and 10,000 reserved neurons per UTC day.

The app ledger does not verify account-wide usage or plan. Provider free-plan
enforcement must be independently established before production deployment.
No live inference was run for this patch.

## Reasoning and output caps (2026-12-05 GLM failure)

On 2026-12-04 and 2026-12-05, GLM 4.7 Flash failed twice in production
(D1 `operation_metrics` ids 40 and 45): status 502 after 96,577 ms and
90,608 ms, input 1,258 and 1,289 tokens, output exactly 8,192 tokens both
times, one inspiration reference each. The Studio reported "The model
reached its output token limit" — the `truncated` error thrown on
finish_reason `length`. The prompt was not too long: the 8,192-token output
cap covers both the model's reasoning and the final HTML, and nothing bound
the reasoning spend, so reasoning consumed the cap before the document was
complete. The draft was preserved in both cases.

Verified live 2026-12-05 from the account's Workers AI catalog and model
schemas (`GET /accounts/{id}/ai/models/search`,
`GET /accounts/{id}/ai/models/schema?model=...`):

- `max_tokens` / `max_completion_tokens` carry **no maximum** in the
  provider schema for GLM or Gemma — the schema does not forbid a cap above
  8,192, but whether the provider honors one was not proven (no live
  generation was run). Secondary catalogs list max output as shared with
  context (131,072 for GLM), which is not provider verification.
- GLM and Gemma expose the documented `chat_template_kwargs.enable_thinking`
  field (boolean, default true, "Whether to enable reasoning for this
  model"). The catalog records reasoning as default-on but **not mandatory**
  for both (`reasoning_effort: { mandatory: false, default_enabled: true }`).
- GPT-OSS 120B reasoning is **mandatory** — its schema says "Reasoning
  cannot be disabled" — and exposes a documented `reasoning.effort`
  (low/medium/high, default medium). It is unchanged: it succeeded 2/2 in
  the same window and its effort lever is a quality trade, not a fix.
- The reasoning/output split is **not observable**: provider usage reports
  no reasoning-token breakdown, and `operation_metrics` stores totals only.
  No fix may depend on measuring the split.

Fix (this change): GLM and Gemma dispatch
`chat_template_kwargs: { enable_thinking: false }` via `inferenceOptions()`,
so the 8,192-token cap is spent on the document. Caps, `maxReasoningTokens`
(worst case, still 8192) and neuron bounds are unchanged: GLM 354 and Gemma
315 neurons per attempt at 10,000 input tokens, so 10 attempts cost at most
3,540 / 3,150 of the 10,000/day free allowance — $0, no budget change. The
"Keep reasoning brief" prompt line is left in place (it still applies to
GPT-OSS) and was not relied on as the fix: it was already present when GLM
failed. The V0.5.1 harness calls the production `generateText`, so benchmark
attempts inherit the toggle (it measures the production path); the manifest
bounds are unchanged and stay conservative.

Named alternative, not taken: raise the cap to 16,384 for GLM and Gemma.
It fits the budget (GLM 652, Gemma 538 per attempt at 10,000 input tokens)
and the schema allows it, but live behavior above 8,192 is unproven and it
leaves reasoning unbounded — the same failure could recur at the higher cap.
It is also not available for GPT-OSS: at 16,384 its worst-case bound would
be 1,436 neurons per attempt, 14,360 for 10 attempts, above the daily
allowance. A newer GLM 5.3 exists in the catalog but requires Workers Paid
and is not usable under the $0 constraint.

## Adapter

Gemma uses the published chat-completions response shape, with stop, length,
content_filter, refusal and usage checks. Existing models retain their
previous response adapters and explicit aliases. Gemma is eligible for
Workers Free according to the provider's July 28, 2026 changelog, but this
does not confirm the current account plan.

## Model release matrix

| Alias   | Disposition                                                          |
| ------- | -------------------------------------------------------------------- |
| gemma   | Release candidate; requires deployment and live default verification |
| qwen    | Existing supported model                                             |
| glm     | Existing supported model                                             |
| gpt     | Existing supported model                                             |
| qwen38  | Deferred pending model-specific release validation                   |
| gpt20   | Deferred pending model-specific release validation                   |
| llama33 | Deferred pending model-specific release validation                   |
| llama32 | Deferred pending model-specific release validation                   |
| llama4  | Deferred pending model-specific release validation                   |
| mistral | Deferred pending model-specific release validation                   |
| granite | Deferred pending model-specific release validation                   |
| sealion | Deferred pending model-specific release validation                   |

## Deployment checks

Founder supplied dashboard evidence on December 5, 2026: Workers Free ($0)
is the current plan. This is manual evidence, not API billing access or a
measurement of remaining account-wide neurons. Do not upgrade the account.

Check today's UTC quota for a legacy-day blackout before release. After
qualified review and the existing main-triggered deployment, update the
dashboard AI_MODEL override to the Gemma ID or remove the stale Qwen override.
Verify health and the effective model-default endpoint. Restore Qwen and the
previous deployment if needed. No live inference is required for these checks.
