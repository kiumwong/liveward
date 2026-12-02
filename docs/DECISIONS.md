# Decision register

- D001: Liveward is the provisional brand; no domain purchase yet.
- D002: Cloudflare Workers, D1, Workers AI; free-first; no paid upgrade without explicit approval.
- D003: Plain HTML/CSS/JS pilot rather than React initially. Revisit after validation.
- D004: Founder-only mutations; shared secret is temporary. Runtime secret stays encrypted in Cloudflare.
- D005: GitHub PRs and credential-free CI; production main only; preview builds disabled pending isolated resources.
- D006: Native Workers Static Assets on subsequent Wrangler deployment replaces initial embedded asset upload; validate this migration before enabling continuous deployment.
- D007: Existing D1 schema already applied manually; migration uses CREATE IF NOT EXISTS. Never reset production. Review future migrations separately.
- D008: Reference DNS succeeds when either the A or the AAAA family resolves with public addresses; a NOERROR answer in one family is not vetoed by NXDOMAIN or failure in the other. DNS failures are distinguished as transport, bad resolver status or mixed NXDOMAIN, all still reported outwardly as 503 `dns_unavailable`. An unparseable CNAME alias is a retryable DNS failure; only genuinely local/private aliases are `unsafe_dns`.
- D009: HTTP 429 from a reference site is a transient `rate_limited` error (HTTP 429, retry later), separate from the permanent 422 `access_blocked` for 401/403. No automatic retry loop; retry policy is a founder decision. Browser Rendering as the robust fix for bot-blocked sites needs a new `browser` binding plus founder approval and billing verification.
- D010: Additive migration 0005 adds hostname SHA-256, timestamp, session, stage and DNS-kind columns to `reference_metrics`; the Worker writes them only when the columns exist and otherwise falls back to the original columns. Migration 0005 is not applied to production in this change; applying it needs founder approval.
- D011: Browser Rendering replaces only the fetch step for bot-blocked references: the Worker fetch runs first and only a 401/403 (`access_blocked`) or 429 (`rate_limited`) failure reaches the headless browser, which loads the page and returns rendered HTML into the existing projection/measurement pipeline unchanged. Daily budget is 300 browser-seconds (half the 600-second Workers Free allowance of 10 browser-minutes/day); planning estimate 10 s per check, hard cap 15 s per check, so the worst day (30 checks) costs ~300 s and can overshoot by at most 5 s on the final check. Actual seconds of every check are recorded (migration 0006) and the budget is derived from that sum; while 0006 is unapplied the budget check fails closed and no browser fetch runs. No screenshots; no new model input beyond the existing typed observations.
- D012: The full DoH DNS preflight is kept for the Worker-fetch path and skipped for the browser path: the fetch happens inside Cloudflare's isolated browser session, not from the Worker's network, so the classic SSRF targets are not the Worker's network to reach. Lightweight URL validation is kept as defense in depth on both paths — `websiteSource` enforces https plus a public hostname and blocks bare IPs and `.local`/`.internal`/`.localhost`/`.test`/`.invalid`/`.onion`/`.home`/`.lan`/`.arpa`, and the browser path re-validates the final URL after redirects. This is founder-only pilot scope; it must not be opened to customers without isolated egress review.
- D013: Additive migration 0006 adds a `browser_seconds` column to `reference_metrics`. The Worker writes it with a three-tier insert (0005 + browser seconds, then 0005 only, then legacy columns), stepping down only on a missing-column error, so 0005 and 0006 are independently approvable. Migration 0006 is not applied to production in this change; applying it needs founder approval, and until it is applied the browser fallback is inert (budget unknown, fail closed).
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
