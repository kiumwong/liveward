# Reference system roadmap

How Liveward turns public websites into design inspiration, in priority order.
The reference system is founder-only pilot scope: bounded, read-only analysis of
public HTTPS sites, with typed observations — never prose, code, URLs, brands
or assets — entering the model. The user's project description stays primary
over inspiration, and everything here must stay $0 at MVP scale unless a cost
is stated explicitly and approved by the founder.

## Philosophy: informed by REA, not running REA

This roadmap is informed by the REA ("Reverse Engineer Anything",
`morluto/rea`) philosophy: feature-level investigation of a working product
with evidence and stated limitations — say what was observed, how it was
observed, and what could not be observed, rather than asserting a complete or
exact reproduction.

REA itself is NOT embedded in Liveward. REA is a local MCP server / CLI that
needs a real browser and sometimes paid tools; nothing in it runs in a
Cloudflare Worker, and no part of it is installed, bundled or called here.
The reference system re-implements the small, Worker-compatible subset it
needs (bounded fetch, DNS preflight, static signals, inert projection) and
keeps the rest deferred.

## Guardrails ("inspired by, not copied from")

- Only bounded typed observations enter generation: counts, colors, design
  signals, measured layout values, section names. No source text, markup,
  URLs, hostnames, brands, logos or assets.
- The user description is primary; references guide visual language only.
  The model must create original layouts and copy, never reproduce
  proprietary code, brands or assets.
- Reference records are client-held and are not authenticated attestations.
- No bypass: blocked, login-only, non-HTML, oversized or JavaScript-dependent
  sites fail with a typed error instead of being worked around — except for
  the one sanctioned fallback: a 401/403/429 from the Worker fetch may be
  retried once in a headless browser (D011), still failing with the original
  typed error when the browser also fails or the daily budget is gone.
- DNS preflight is not IP pinning; Worker fetch resolves independently. The
  browser path skips the DoH preflight (D012) because its fetch runs inside
  Cloudflare's isolated browser session, not from the Worker's network; URL
  validation still applies on both paths. The system must not be opened to
  customers without isolated egress review.

## (a) Fix the failure rate — in progress (this PR)

### Diagnosis (production D1 `liveward`, 2026-12-02 only, founder pilot)

24 reference operations: 5 success (200), 8 `access_blocked` (422),
1 `page_too_large` (422), 10 `dns_unavailable` (503). 19 of 24 failed (79%);
excluding the opening burst, steady-state 9 of 14 failed (64%), driven by
`access_blocked`. `reference_metrics` stored no URL, host, session, status
or stage, so which URLs failed is unknowable from telemetry.

Root causes, ordered:

1. `access_blocked` (8/24): target sites return 401/403/429 to the Worker
   fetch, which sends only `Accept` plus a `Liveward-Inspiration-Pilot`
   user agent from Cloudflare datacenter egress. DNS resolved first-try and
   failures were fast (9–200 ms): bot mitigation, not timeouts. Not fixable
   by server-fetch tweaks alone; the robust fix is browser-based fetching
   (Cloudflare Browser Rendering), which needs a founder decision (see below).
2. `dns_unavailable` burst (10/24): 10 byte-identical rows, `duration_ms=0`
   exactly, 3 DNS attempts each, all from one session that later got a 200.
   A real 6-query DoH sequence cannot complete in under 0.5 ms, so these
   threw before or without normal network I/O. Mechanism unresolved; DNS
   succeeded 14/14 after the burst. Not an ongoing 53% DNS failure rate.
3. IPv6 bug: `publicAddress()` rejected all of `2001::/16`, so any
   Google-hosted reference URL failed with 422. Explains 0 of the 19
   observed failures (zero `unsafe_dns` rows) but is a real false positive.
4. DNS over-strictness: verification required both families to agree, so A
   NOERROR + AAAA NXDOMAIN (a common single-stack misconfiguration) failed
   all providers; an unparseable CNAME alias was reported as `unsafe_dns`.
5. Silent degradation: a failed add showed once in the Studio status line
   and generation then proceeded with fewer references and no indication;
   projection failure was fully silent (no telemetry, label flip only).
6. `queryDns` collapsed at least six distinct DoH failure causes into one
   `dns_unavailable` code with no logging — why the burst is undiagnosable.

### What this PR does

- IPv6: precise special-range blocklist (documentation `2001:db8::/32` and
  `3fff::/20`, Teredo `2001::/32`, benchmarking `2001:2::/48`, ORCHID
  `2001:10::/28`, 6to4 `2002::/16`); real provider space such as
  `2001:4860::/32` (Google) now resolves.
- DNS: succeed when either family resolves with public addresses; distinct
  failure kinds (`dns_transport`, `dns_bad_status`, `dns_mixed_nxdomain`)
  recorded in telemetry and on the thrown error, all still reported as 503
  `dns_unavailable`; unparseable CNAME aliases are retryable DNS failures,
  while genuinely local/private aliases stay `unsafe_dns`; the
  never-incrementing attempt counter is fixed.
- 429 split from 401/403: new `rate_limited` code (HTTP 429) telling the
  user to retry later; 401/403 stay `access_blocked`. No retry loop added.
- Failure visibility: failed adds stay on the reference entry until dismissed
  or added successfully; generation states "Generated with N of M inspiration
  websites — [site] could not be analyzed: [reason]"; a reference whose
  projection was unavailable is labelled "Source signals only — browser
  layout not measured"; the API reports `projectionStatus`; failed
  generate/refine attempts now leave a (zeroed) quality row so missing rows
  are distinguishable from missing telemetry.
- Telemetry: additive migration `0005_reference_telemetry.sql` (hostname
  SHA-256, full timestamp, session id, stage, DNS failure kind). Written
  conditionally — the Worker falls back to the original six columns when
  0005 is unapplied. **Not applied to production; founder approval required.**

### Cost

$0. No new bindings, resources, model calls or retries.

### Acceptance criteria

- Mocked regression tests cover the IPv6 ranges, either-family DNS, the
  three DNS kinds, the CNAME cases, the 429 split and the telemetry
  fallback; `npm run check` passes.
- Founder acceptance on real public sites, including at least one
  previously `access_blocked` site (expected to stay blocked until the
  browser decision) and one Google-hosted site (expected to succeed).
- A recurrence of the DNS burst is diagnosable from the new columns
  (timestamp, session, stage, DNS kind) instead of identical rows.
- `page_too_large` is unchanged: it is working as designed.

### Follow-up: browser fetch for bot-blocked sites (separate draft PR)

The `access_blocked` bucket this PR does not fix is addressed by a
stacked follow-up draft PR (branch `agent/muse/browser-reference-fetch`):
a `browser` binding plus `@cloudflare/puppeteer`, used fallback-only —
Worker fetch first, browser only on 401/403/429 — replacing only the fetch
step, with the rendered HTML feeding the same projection/measurement
pipeline. Daily cap 300 browser-seconds (half the 10-minute free tier),
planning estimate 10 s per check, hard cap 15 s per check; actual seconds
are recorded per check (additive migration 0006, not applied) and the
budget fails closed while 0006 is unapplied. The DoH preflight is skipped
for the browser path only (D012); URL validation still applies. No
screenshots, no REA adapter, no component recognition — those belong to
the wider V0.5.2 scope in RFC #23, which this PR does not implement.

### Founder decisions pending (not blockers for this PR)

1. Browser Rendering for bot-blocked sites: implemented as a fallback-only
   fetch replacement in a follow-up draft PR (stacked on this one): Worker
   fetch first, browser only on 401/403/429, 300 browser-seconds/day cap
   (half the free tier), DNS preflight skipped for the browser path only
   (D011–D013). Still needs founder approval plus billing verification
   (Dashboard → Account → Plan: confirm Workers Free, no payment method on
   file) and applying migration 0006 before the fallback can run.
2. Retry policy for 429 and transient DNS failures (extra subrequests).
3. Applying migration 0005 to production D1.

## (b) Per-section UX pattern extraction from the client-side projection

### What

Extend the projection measurement (V0.5.0 already captures the section
sequence) to classify each section and record typed per-section patterns:
nav (link count bucket, sticky or not), hero (heading size/weight, CTA
presence, media coverage), pricing (tier count), CTA (button prominence and
placement), form (field count bucket), footer, testimonial and gallery.
Each pattern is a bounded enum or number, validated the way `safeVisual`
validates measurements today.

### Why

The model currently gets a flat section list plus aggregate measurements.
Per-section patterns let it adopt the reference's composition — for example
"pricing with three tiers, CTA above the fold" — without copying text,
layout or assets, which is the REA-style evidence this system is built on.

### Cost

$0. Measurement runs in the browser against the existing inert projection;
no new inference, bindings, requests or storage.

### Acceptance criteria

- New observations are typed (enums/numbers only) and pass the existing
  allowlist validation; no section text, labels or URLs enter the model.
- Generation uses per-section patterns as descriptive guidance only; the
  user description still wins on conflict.
- Unit tests cover the new measurements with mocked projections; the
  browser integration gate covers desktop and mobile widths.

## (c) Evidence-and-limitations surfacing in the Studio UI

### What

Complete item (D) from the failure-rate work: a per-reference evidence panel
showing what was actually measured versus what fell back (DNS kind,
rate-limited, projection unavailable) and what generation used (N of M,
visual vs signals-only per reference); an ops-dashboard breakdown of
reference outcomes by DNS kind once migration 0005 is applied.

### Why

A founder deciding whether to trust a generation needs to see which
inspiration actually contributed and which silently dropped out. Silent
degradation was one of the diagnosed failure modes; surfacing is the fix,
and it is what makes the REA "stated limitations" philosophy visible to the
user instead of only in code.

### Cost

$0. Reads the D1 tables that already exist (plus 0005 after approval);
the dashboard is static and makes no new inference calls.

### Acceptance criteria

- Every failed add shows its reason persistently until dismissed or fixed.
- Every generation states N of M and names the sites that could not be
  analyzed, with reasons.
- The ops dashboard distinguishes DNS failure kinds and projection
  present/absent per generate once 0005 is applied.
- No URLs, hostnames or raw error internals are shown beyond the typed
  reason the user already sees.

## (d) Network observations as typed signals

### What

Record bounded network facts from the existing server fetch as typed
signals on the reference record: redirect hop count (0–3), HTML size
bucket, number of same-origin stylesheets fetched (0–2), and whether the
page was reached directly or via redirect. No new requests are made to
collect them.

### Why

A redirect-heavy or stylesheet-heavy reference behaves differently from a
direct single-file page; the model can weigh static signals accordingly,
and the founder can see which references were "thin" (few signals) versus
rich. This is the same evidence-with-limitations idea applied to the fetch
itself.

### Cost

$0. Derived from the fetch the Worker already performs; no new inference,
bindings or storage beyond a few integer fields.

### Acceptance criteria

- Signals are typed enums/numbers only, allowlisted before entering the
  model; no URLs, hostnames or headers are recorded or sent.
- Generation prompt text documents the signals as descriptive only.
- Tests verify no provenance leaks into the model context.

## (e) Optional screenshot-per-reference as vision input

### What

Capture a screenshot of each reference (via Browser Rendering or a
screenshot service) and pass it to the model as vision input, in addition
to — not instead of — the typed observations.

### Why

A screenshot carries layout, hierarchy and polish that typed measurements
approximate. It is the closest step to what REA does with a real browser,
and the most likely to improve visual fidelity for references whose
structure is hard to describe in numbers.

### Cost

NOT $0 by default, and not to be assumed free. Browser Rendering's free
tier is 10 browser-minutes/day; screenshot capture plus vision input also
consumes Workers AI neurons (10,000 free neurons/day at $0.011 per 1,000
thereafter, before any account-wide allowance). Viable at MVP scale only if
strictly budgeted — for example one screenshot per added reference, never
per revision — and only with founder approval and billing verification.
Otherwise this item stays deferred.

### Acceptance criteria

- Founder-approved budget with a per-day cap, isolation review and quality
  validation: vision input must measurably improve output over typed
  signals alone on a small reference benchmark.
- Screenshots are not stored beyond the request; no screenshot bytes enter
  D1 or telemetry.
- If the budget is exceeded, the system degrades to typed signals only and
  says so in the Studio, per item (c).

## Deferred (unchanged from docs/ROADMAP.md)

Full live-browser capture, screenshots and photoreal licensed assets remain
deferred pending isolation, quota and quality validation. No new paid
resources or automatic production migrations. Browser Rendering as a
bot-block workaround is decision 1 under item (a), not a commitment.
