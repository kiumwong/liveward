# Narrow Gemma release (issue #33)

The API and Studio allow only Gemma 4 26B, Qwen 2.5 Coder 32B, GLM 4.7 Flash,
and GPT-OSS 120B. Eight other candidates from #35 are deferred. The configured
Worker AI_MODEL selects the default; an unknown configured ID fails closed.
The Studio reads the effective default from the Worker. The checked-in
configuration requests Gemma, but keep_vars preserves dashboard overrides.

## Dispatch protection

A conservative byte-based estimate of the complete serialized messages plus
1,024 tokens of template allowance is checked against the model context window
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

## Adapter

Gemma uses the published chat-completions response shape, with stop, length,
content_filter, refusal and usage checks. Existing models retain their
previous response adapters and explicit aliases. Gemma is eligible for
Workers Free according to the provider's July 28, 2026 changelog, but this
does not confirm the current account plan.
