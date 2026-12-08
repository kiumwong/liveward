# Free fallback inference providers

Founder decision Dec 8, 2026 (RFC-002 #80). Terms and limits below were read from the providers' public pages on Dec 8, 2026. They change often: re-check them before enabling a provider and at least monthly while enabled.

## Behavior

- Cloudflare Workers AI is the primary provider. The app reserves Cloudflare attempts and neurons first (25 attempts, 10,000 neurons per UTC day).
- A fallback is used only when the request asks for the configured default model (`auto`) **and** the Cloudflare daily ceiling is already reached. An explicitly chosen model never moves to another provider.
- A fallback must be listed in the `FALLBACK_PROVIDERS` variable (comma-separated) **and** have its API key secret set. With neither, behavior is identical to before.
- Each fallback has its own atomic daily ledger in the existing `generation_quota` table (`!fallback:<provider>:requests|tokens:<day>` rows; no migration). It reserves the worst case before dispatch: UTF-8 input bytes + 1,024 + the full completion cap. Reservations are never refunded.
- A request that cannot fit the provider's per-minute token limit is skipped, not sent.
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
3. Add `"FALLBACK_PROVIDERS": "cerebras"` to `vars` in `wrangler.jsonc` and merge with founder release approval.
4. Disable by removing the variable or the secret. No data migration is involved.

## Before customers use it

- The privacy notice (#64) must name each enabled fallback as a processor of prompts and inspiration observations.
- Measure accepted-site quality for fallback output against Cloudflare/Gemma on the same briefs before relying on it, and record actual daily use from `/ops`.
