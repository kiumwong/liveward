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
- D011: Inspiration analysis handles large Wix-style pages (Bibble & Sip P0 regression, founder direction #58 comment 7463306464). The HTML page fetch cap rises from 512 KiB to 2 MiB (`MAX_PAGE_BYTES`); the analysis window stays at 100,000 characters, so analysis cost does not grow. The snapshot is body-aware (`selectSnapshot`): it prefers a 100,000-char window starting at `<body>` and falls back to the first 100,000 chars when there is no body tag. Stylesheet links are read from the full fetched page (they live in `<head>`, which the body window excludes). Rationale: the founder's benchmark site (bibbleandsip.com) returns `page_too_large` above 512 KiB and its real body starts at char 470,614, so the old first-100k snapshot analyzed only `<head>`/scripts and missed product navigation, hero product, Wix images and the social gallery. The 2 MiB cap is a bounded increase within Worker limits; `page_too_large` still rejects pages above it. This supersedes the V0.3 "fetch max 512 KiB; analyze first 100,000 characters" wording for the fetch cap only; the 100k analysis window is unchanged.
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
