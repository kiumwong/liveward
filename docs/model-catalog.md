# Narrow Gemma release (issue #33)

For verified production state and links, see [Current production](CURRENT-PRODUCTION.md).
The four-model slice is live; the wider catalog remains deferred.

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
The limits are 25 attempts (raised from ten on Dec 8, 2026) and 10,000 reserved
neurons per UTC day. The neuron ceiling is the hard bound.

The app ledger does not verify account-wide usage or plan. Provider free-plan
enforcement must be independently established before production deployment.
No live inference was run for this patch.

## Reasoning and output caps (2026-12-05 GLM failure, revised 2026-12-06)

On 2026-12-04 and 2026-12-05, GLM 4.7 Flash failed twice in production
(D1 `operation_metrics` ids 40 and 45): status 502 after 96,577 ms and
90,608 ms, input 1,258 and 1,289 tokens, output exactly 8,192 tokens both
times, one inspiration reference each. The Studio reported "The model
reached its output token limit" — the `truncated` error thrown on
finish_reason `length`. The prompt was not too long: the 8,192-token output
cap covers both the model's reasoning and the final HTML, and nothing bound
the reasoning spend, so reasoning consumed the cap before the document was
complete. The draft was preserved in both cases. The error also surfaced
misleadingly: the Studio showed "Checking generated HTML and preparing
embedded artwork" just before the error, although no complete HTML existed
to check — the stage was announced as soon as the provider call returned,
before the finish reason was examined.

Verified live 2026-12-06 from the account's Workers AI model schema
(`GET /accounts/{id}/ai/models/schema?model=@cf/zai-org/glm-4.7-flash`):

- `max_completion_tokens` is the documented control for the completion
  budget ("An upper bound for the number of tokens that can be generated
  for a completion"), present in both the Prompt and Messages input
  variants. It carries **no maximum and no default** in the live schema.
  `max_tokens` is explicitly "Deprecated in favor of
  max_completion_tokens."
- The public model docs page
  (https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/) lists
  the 131,072-token context window and reasoning support but shows no
  completion-cap parameter — 131k context does not imply output capacity,
  and it was not treated as doing so.
- GLM exposes `chat_template_kwargs.enable_thinking` (boolean, default
  true, "Whether to enable reasoning for this model") and `clear_thinking`
  (boolean, default false). There is **no reasoning-effort or
  reasoning-token control** in the live schema, so there is no separate
  enforceable control to evaluate: reasoning stays fully enabled (the
  schema default).
- The output schema defines `completion_tokens_details.reasoning_tokens`,
  so the reasoning/output split may be observable in the response usage —
  but the Worker does not read that field and it has not been verified
  live, so no fix depends on it.
- GPT-OSS 120B reasoning is **mandatory** — its schema says "Reasoning
  cannot be disabled" — and exposes a documented `reasoning.effort`
  (low/medium/high, default medium). It is unchanged: it succeeded 2/2 in
  the same window and its effort lever is a quality trade, not a fix.

Revision (this change, GLM-only, reasoning preserved): the first draft of
this fix (head fd323b12) disabled reasoning for GLM and Gemma via
`chat_template_kwargs: { enable_thinking: false }`. The founder reversed
that approach (PR #44 comments 7448729487, 7448795324): do not disable
reasoning, preserve the Gemma default and existing reasoning behavior. The
toggle is removed entirely. Instead, GLM's completion budget is raised to
16,384 tokens, sent as the documented `max_completion_tokens`, with
reasoning enabled. Gemma, GPT-OSS and Qwen are unchanged (max_tokens at
their caps, no new fields). The neuron bound is registry-derived: GLM 652
neurons per attempt at 10,000 input tokens (10,000 × 5,500 + 16,384 ×
36,400, rounded up). Cap arithmetic at the current limits (25 attempts and
10,000 reserved neurons per UTC day, #89): 25 maximum-size GLM attempts
would reserve 25 × 652 = 16,300 neurons, above the ceiling, so the neuron
ceiling — not the attempt count — is the hard bound for GLM. At 652 neurons
per maximum-size attempt, 15 attempts reserve 15 × 652 = 9,780 neurons
(within the ceiling) and a 16th would reserve 16 × 652 = 10,432, above
10,000, so at most 15 maximum-size GLM attempts fit in a UTC day before
competing account usage; smaller inputs reserve less and can fit more
attempts, up to the 25-attempt cap. This is an app-side bound, not a
billing guarantee or a measurement of remaining account quota — $0, no
budget change, and the reservation is made before dispatch as before.
GPT-OSS is not raised: at 16,384 its worst-case bound would be 1,436
neurons per attempt, so 7 maximum-size attempts would reserve
7 × 1,436 = 10,052 neurons, above the 10,000 ceiling (6 attempts reserve
8,616); the ceiling would bind well before the 25-attempt cap. The "Keep reasoning brief" prompt line is left in place (it
still applies to GPT-OSS) and was not relied on as the fix: it was already
present when GLM failed. The V0.5.1 harness calls the production
`generateText`, so benchmark attempts inherit the new GLM dispatch; GLM is
not a benchmark model, so the frozen eight-attempt configuration is
unchanged.

Stage correction: `generateText` now announces the "checking generated
HTML" stage only after the provider output has passed the finish/contract
checks — immediately before the repair step. A truncated run no longer
claims to be checking HTML it never produced; the error surfaces directly
after the "Generating website" stage.

Remaining validation gaps (not proven by this change): whether the provider
honors 16,384 as the effective completion cap — the schema states no
maximum, but only a live generation proves the provider generates that far,
and no live generation was run. The founder's next GLM generation is the
live confirmation. If 16,384 proves insufficient or is not honored, the
fallback is a bounded structured plan + component generation with
validation/assembly and resumable checkpoints as a separate design review
(issue #45), not a larger cap. A newer GLM 5.3 exists in the catalog but
requires Workers Paid and is not usable under the $0 constraint.

Rollback: this revision changes only the GLM dispatch and the stage
timing. To roll back, restore `src/generation.mjs` from main (bf9ea358) —
GLM returns to max_tokens 8192 with reasoning enabled — and the stage
announcement returns to firing on provider return. Head fd323b12 is
superseded and must not merge.

## Adapter

Gemma uses the published chat-completions response shape, with stop, length,
content_filter, refusal and usage checks. Existing models retain their
previous response adapters and explicit aliases. Gemma is eligible for
Workers Free according to the provider's July 28, 2026 changelog, but this
does not confirm the current account plan.

## Model release matrix

| Alias   | Disposition                                                     |
| ------- | --------------------------------------------------------------- |
| gemma   | Enabled; Gemma verified as the effective default (see snapshot) |
| qwen    | Existing supported model                                        |
| glm     | Existing supported model                                        |
| gpt     | Existing supported model                                        |
| qwen38  | Deferred pending model-specific release validation              |
| gpt20   | Deferred pending model-specific release validation              |
| llama33 | Deferred pending model-specific release validation              |
| llama32 | Deferred pending model-specific release validation              |
| llama4  | Deferred pending model-specific release validation              |
| mistral | Deferred pending model-specific release validation              |
| granite | Deferred pending model-specific release validation              |
| sealion | Deferred pending model-specific release validation              |

## Deployment checks

Founder supplied dashboard evidence on December 5, 2026: Workers Free ($0)
is the current plan. This is manual evidence, not API billing access or a
measurement of remaining account-wide neurons. Do not upgrade the account.

Check the UTC quota before a model release. After qualified review and the
existing main-triggered deployment, verify that the served model default
matches the intended configuration. Do not change a dashboard override or
roll back without applicable authorization. Health and model-default checks
do not require live inference. A live GLM run has still not verified that
the provider honors the raised 16,384 completion cap (#44 merged); keep
that caveat until a live generation proves it.
