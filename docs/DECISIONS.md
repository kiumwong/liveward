# Decision register

- D001: Liveward is the provisional brand; no domain purchase yet.
- D002: Cloudflare Workers, D1, Workers AI; free-first; no paid upgrade without explicit approval.
- D003: Plain HTML/CSS/JS pilot rather than React initially. Revisit after validation.
- D004: Founder-only mutations; shared secret is temporary. Runtime secret stays encrypted in Cloudflare.
- D005: GitHub PRs and credential-free CI; production main only; preview builds disabled pending isolated resources.
- D006: Native Workers Static Assets on subsequent Wrangler deployment replaces initial embedded asset upload; validate this migration before enabling continuous deployment.
- D007: Existing D1 schema already applied manually; migration uses CREATE IF NOT EXISTS. Never reset production. Review future migrations separately.
- D008: Reference DNS succeeds only when both the A and the AAAA family complete in the same attempt (Status 0 or 3) and at least one family is NOERROR with public addresses; NOERROR with no records in one family is accepted when the other has public records. A failure, timeout, malformed answer or bad resolver status in either family is incomplete (retry, then 503 `dns_unavailable`); one family NOERROR and the other NXDOMAIN is a conflict (retry, then 503 `dns_unavailable` with kind `dns_mixed_nxdomain`). Any observed unsafe address is terminal `unsafe_dns`. DNS failures are distinguished as transport, bad resolver status or mixed NXDOMAIN, all still reported outwardly as 503 `dns_unavailable`. An unparseable CNAME alias is a retryable DNS failure; only genuinely local/private aliases are `unsafe_dns`.
- D009: HTTP 429 from a reference site is a transient `rate_limited` error (HTTP 429, retry later), separate from the permanent 422 `access_blocked` for 401/403. No automatic retry loop; retry policy is a founder decision. Browser Rendering is a candidate fix for bot-blocked sites, not a guaranteed bypass; it needs a new `browser` binding plus founder approval and billing verification.
- D010: Additive migration 0005 adds analysis stage and DNS failure kind (both allowlisted enums; no host, session or timestamp identifiers) to `reference_metrics`; the Worker writes them only when the columns exist and otherwise falls back to the original columns. Migration 0005 is not applied to production in this change; applying it needs founder approval.
- Open: billing read access, model eligibility/quality, browser acceptance, commercial terms, domain and trademark clearance.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

See [V0.2.1 reliability scope](V0.2.1.md): model-specific prompts and caps, complete HTML extraction, structured failures, per-request usage and elapsed time, real inference acceptance protocol.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

V0.4.1: multi-provider public DNS verification, bounded retry, typed reference errors and optional reference outcome metrics. Founder-only DNS rebinding limitation remains; full browser retrieval and REA integration remain deferred.

V0.4.2: use manual redirects with explicit non-success rejection for fixed resolver and GitHub API calls rather than changing the Worker compatibility date.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.

## Daily cap and free fallback providers (Dec 8, 2026)

See [fallback providers](fallback-providers.md) and RFC-002 (#80). Founder decisions: raise the app-wide daily attempt cap from 10 to 25, keeping the 10,000 reserved-neuron ceiling as the hard $0 bound; keep Cloudflare Workers AI as the primary provider and add one or two free fallback providers only where the free terms allow commercial use, do not train on our data and do not block EU/UK users. One account per provider, no key rotation to stretch limits, identical prompts and quality checks, and measure real usage and quality before adding more. Free tiers are a launch boost, not the business model. Cerebras is the first fallback; Gemini, Mistral and OpenRouter free tiers are excluded, and Groq's free 8K tokens-per-minute limit cannot fit a full-document request.

## Fallback daily total (Dec 9, 2026)

Founder decision: Cloudflare generation stays capped at 25 attempts and 10,000 reserved neurons per UTC day. When an eligible fallback provider is enabled, opted-in fallback attempts may continue up to a shared daily total of 85 (25 Cloudflare plus at most the fallback's 60 requests a day). With every fallback disabled, the cap stays at 25. 85 is a ceiling, not a target. Each fallback attempt reserves its worst-case tokens (prompt plus 8,192 output, about 9,000 or more) against the fallback's own 500,000-token daily budget with no refund, so that budget binds first: at most about 54 fallback attempts, realistically 20 to 40. Attempts are not finished sites. Re-confirmation with this constraint stated is pending with the founder; the dashboard shows Cloudflare usage and fallback attempts above 25 separately and never shows negative headroom.
