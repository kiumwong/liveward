# Free fallback inference providers

Founder decision Dec 8, 2026 (RFC-002 #80). Terms and limits below were read from the providers' public pages on Dec 8, 2026. They change often: re-check them before enabling a provider and at least monthly while enabled.

## Behavior

- Cloudflare Workers AI is the primary provider. The app reserves Cloudflare attempts and neurons first (25 attempts, 10,000 neurons per UTC day).
- A fallback is used only when **all** of these hold (revised for LW90-REVIEW-01):
  - the request asks for the configured default model (`auto`). An explicitly chosen model never moves to another provider;
  - the request carries `allowExternalFallback: true`. Only a UI that names the provider and its data policy may set it. No UI sets it yet, so fallback is unreachable from Studio today;
  - `quotaExhaustion()` reports a **well-formed** Cloudflare ledger that is exhausted for this request. An oversize request, a legacy/malformed ledger or a read failure returns `oversize`/`unknown` and fails closed;
  - the founder activated it: `FALLBACK_PROVIDERS` lists `<provider>@<YYYY-MM-DD>` (activation date on or after the recorded terms check, not in the future) **and** its API key secret is set;
  - `FALLBACK_KILL_SWITCH` is exactly `"off"`. Any other value, or no value, disables every fallback;
  - `FALLBACK_ELIGIBILITY` holds a founder attestation for the provider, read from its console and no older than 7 days. It must show: plan `free`, billing `none`, a dedicated account, no training, no region block, and limits at least as high as the code assumes. Code can't verify an account without a network call, which isn't authorized, so a key, flag or activation date alone never enables a provider (LW90-REVIEW-02);
  - eligibility is checked again at dispatch, after the reservation. If it fails, nothing is sent and the charge stays;
  - its recorded terms check is no older than 90 days (`TERMS_MAX_AGE_DAYS`). After that the provider switches itself off until the terms are rechecked and the code updated.
- One shared atomic ledger per provider in the existing `generation_quota` table (no migration): `!fallback:<p>:requests|tokens:<day>` daily rows plus `!fallback:<p>:rpm|tpm:<minute>` rows. A reservation needs room in the daily budget **and** in the current plus previous minute together, so any rolling 60-second window stays within the provider's aggregate 5 RPM / 30K TPM. A malformed row fails closed. The worst case is reserved before dispatch (UTF-8 input bytes + 1,024 + the full completion cap) and never refunded, so unknown usage is charged at the worst case. Minute rows add at most two rows per reserved request; their cleanup goes with the ledger retention work.
- The provider account must be dedicated to Liveward. Usage from anywhere else is invisible to this ledger.
- A partial ledger pair (requests without tokens or vice versa, for the day or either minute bucket), tokens below requests, or a malformed row fails closed. No missing side is recreated.
- Usage above **this request's reservation** (input bound, completion cap, total) rejects the output, keeps the charge and writes a `!fallback:<p>:hold` row. No further reservation is made until the founder reconciles and clears it. Only `stop` with non-empty content counts as success. `length`/`content_filter` pass through as truncation/refusal, and any other finish reason is `provider_contract`.
- Responses are read with a 1 MiB cap and schema-checked: exactly one choice, string fields, integer usage within the reserved bounds. Only the fields generation reads are passed on. Anything else is `provider_contract`.
- Same prompt, extraction, repair, CSP and validation as Cloudflare output. No automatic retry, on the same or another provider, after dispatch.
- Provider error bodies are never surfaced or logged. Only the status code and a fixed error code are kept. Requests go to a fixed HTTPS endpoint with redirects refused.

## Providers

| Provider                 | Status                             | Free limits (Dec 8)                                                                                                                                                                               | Terms check                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cerebras, `gpt-oss-120b` | **Implemented, off until enabled** | 5 RPM, 30K uncached TPM, 1M tokens/hour and /day, rolling token bucket. The ledger keeps 500K tokens and 60 requests per UTC day, so two adjacent days never exceed one rolling 24-hour allowance | No training on inputs/outputs; commercial "business purpose" use permitted; no EU/UK block (users outside the US are responsible for local law). [Terms](https://www.cerebras.ai/terms-of-service), [limits](https://inference-docs.cerebras.ai/support/rate-limits). The plan is named "Free Trial": confirm in the console that it does not expire |
| Groq                     | Not implemented                    | 30 RPM, 1K RPD, **8K TPM**, 200K TPD (labeled Developer-plan base limits)                                                                                                                         | No training (services agreement §4.2), 30-day abuse logs. One full-document request (≈8K completion + input) cannot fit 8K TPM. Revisit for section-level edits (#69)                                                                                                                                                                                |
| Gemini API free          | **Excluded**                       | Per-project limits only shown in AI Studio                                                                                                                                                        | Free content is used to improve Google products and may be human-reviewed. Paid Services are required for users in the EEA, Switzerland and UK. Under-18 audiences prohibited                                                                                                                                                                        |
| Mistral free             | **Excluded**                       | 1 req/s, 500K TPM, 1B tokens/month                                                                                                                                                                | Free mode may train on inputs/outputs (opt-out available). Free tier is "designed to try and explore"                                                                                                                                                                                                                                                |
| OpenRouter `:free`       | **Excluded**                       | 20 RPM, 50 RPD; failed calls count                                                                                                                                                                | Too small; data handling depends on the routed upstream                                                                                                                                                                                                                                                                                              |

## Enabling Cerebras (founder approval required: new credential)

1. Create one Cerebras Cloud account (no payment method) and one API key.
2. `npx wrangler secret put CEREBRAS_API_KEY`
3. Recheck the terms and limits, update `terms.checked` in `src/providers.mjs`, then add `"FALLBACK_PROVIDERS": "cerebras@<activation date>"` to `vars` in `wrangler.jsonc` and merge with founder release approval.
4. Disable by removing the variable or the secret. No data migration is involved.

## Before customers use it

- A Studio consent control that names the provider and its data policy and sets `allowExternalFallback`, plus provider labels and separate remaining allowances in Studio and `/ops`. Neither is built yet.
- Founder-only synthetic evaluation needs its own approval. No real customer prompts until the privacy notice is accepted.
- The privacy notice (#64) must name each enabled fallback as a processor of prompts and inspiration observations.
- Measure accepted-site quality for fallback output against Cloudflare/Gemma on the same briefs before relying on it, and record actual daily use from `/ops`.
