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
  sites fail with a typed error instead of being worked around.
- DNS preflight is not IP pinning; Worker fetch resolves independently. The
  system must not be opened to customers without isolated egress review.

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
   failures were fast (9–200 ms): the pattern is consistent with bot
   mitigation, not timeouts — but HTTP 401/403/429 distinguish outcomes,
   they do not prove bot mitigation. Not fixable by server-fetch tweaks
   alone; a candidate fix is browser-based fetching (Cloudflare Browser
   Rendering), not a guaranteed bypass, which needs a founder decision
   (see below).
2. `dns_unavailable` burst (10/24): 10 byte-identical rows, `duration_ms=0`
   exactly, 3 DNS attempts each, all from one session that later got a 200.
   A real 6-query DoH sequence cannot complete in under 0.5 ms, so these
   threw before or without normal network I/O. The burst was linked to the
   unsupported `redirect:error` mode under the May 2025 compatibility date
   and addressed by V0.4.2 (PR #19), with founder confirmation — it is not
   an active recurrence or an unresolved mechanism. DNS succeeded 14/14
   after the burst. Not an ongoing 53% DNS failure rate. The new telemetry
   (stage and DNS kind) exists to diagnose any recurrence, not to prove
   the cause.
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
   `dns_unavailable` code with no logging — so a recurrence would still be
   hard to diagnose from the old telemetry.

### What this PR does

- IPv6: precise special-range blocklist (documentation `2001:db8::/32` and
  `3fff::/20`, Teredo `2001::/32`, benchmarking `2001:2::/48`, ORCHID
  `2001:10::/28`, 6to4 `2002::/16`), classified against the live IANA IPv6
  Special-Purpose Address Registry (accessed 2026-12-03, registry updated
  2025-10-09); real provider space such as `2001:4860::/32` (Google) now
  resolves. ORCHIDv2 `2001:20::/28`, AMT, AS112 and Drone DETs pass per the
  registry's Global=True; the unallocated remainder of `2001::/23` is
  rejected (Globally Reachable=False unless a more-specific allocation
  allows it).
- DNS: succeed only when both families complete in the same attempt and at
  least one resolves with public addresses; a failure or NXDOMAIN in the
  other family is incomplete/conflicting, never a pass; distinct failure
  kinds (`dns_transport`, `dns_bad_status`, `dns_mixed_nxdomain`) recorded
  in telemetry and on the thrown error, all still reported as 503
  `dns_unavailable`; unparseable CNAME aliases are retryable DNS failures,
  while genuinely local/private aliases stay `unsafe_dns`; the
  never-incrementing attempt counter is fixed.
- 429 split from 401/403: new `rate_limited` code (HTTP 429) telling the
  user to retry later; 401/403 stay `access_blocked`. No retry loop added.
- Failure visibility: failed adds stay on the reference entry until dismissed
  or added successfully, keyed by normalized identity (origin + pathname, no
  query or fragment, trailing slash folded); a successful retry clears the
  failure whether it matches the submitted URL or the final evidence source,
  including on the duplicate-success path; a repeat failure updates the
  stored reason to the latest one; at most 3 failed entries are kept
  (oldest dropped) and the generation shortfall lists at most 3 failures,
  capped in length. Projection: the API reports `projectionStatus`
  "available" (a projection was constructed) or "unavailable"; the Studio
  measures an available projection client-side and labels the reference
  "Browser layout measured" only when measurement returns visuals,
  otherwise "Source signals only — browser layout not measured";
  "unavailable" (or no projection) is always signals-only, never measured.
  Only attempts that produce a repair report leave a quality row;
  validation, quota and generation failures leave no row, and attempts are
  counted from operation_metrics instead.
- Telemetry: additive migration `0005_reference_telemetry.sql` (analysis
  stage and DNS failure kind only — no host, session or timestamp
  identifiers). Written conditionally — the Worker falls back to the
  original six columns when 0005 is unapplied. **Not applied to production;
  founder approval required.**

### Cost

$0. No new bindings, resources, model calls or retries.

### Acceptance criteria

- Mocked regression tests cover the IPv6 ranges, fail-closed both-family DNS, the
  three DNS kinds, the CNAME cases, the 429 split and the telemetry
  fallback; `npm run check` passes.
- Founder acceptance on real public sites, including at least one
  previously `access_blocked` site (expected to stay blocked until the
  browser decision) and one Google-hosted site (expected to succeed).
- A recurrence of the DNS burst is diagnosable from the new columns
  (stage, DNS kind) instead of identical rows.
- `page_too_large` is unchanged: it is working as designed.

### Founder decisions pending (not blockers for this PR)

1. Browser Rendering for bot-blocked sites: a candidate fix, not a guaranteed
   bypass. Needs a new `browser` binding. Fits the free tier
   (10 browser-minutes/day, roughly 60–120 checks) only if audits stay short
   and run on publish/add, not per revision. Needs founder approval plus
   billing verification. (Implementation proposed in stacked PR #25.)
2. Retry policy for 429 and transient DNS failures (extra subrequests).
3. Applying migration 0005 to production D1.

## Reference Match Check — palette verification

Measured 2026-12-06 (report: `~/workspace/liveward/reference-incorporation-measurement.md`):
of three reference-guided generations on the production default (Gemma 4 26B),
one used the reference palette fully (Sweetgreen, all 8 hexes), one partially
(Kinfolk, 0 of 8 exact hexes — the model built its own muted palette in the
same family), and one not at all (Glossier — vivid blue `#0600ff` and pale pink
`#fbd1da` entirely absent). The failure mode is substitution/rounding, not
ignoring the reference or falling back to the default sample. The prompt
already says "adopt … palette" and the model ignored it in 2 of 3 cases, so
this is a compliance failure, not a missing instruction — prompt tightening
alone will not fix it.

### What the check does

After a generation succeeds and the HTML validates, the worker runs a
deterministic check (`src/reference-match.mjs`) — no model call, no
generation cost:

- **Distinctive colors** of the primary reference only (index 0; supporting
  references are complementary and their colors may legitimately be absent).
  Distinctive = RGB chroma (max channel − min channel) ≥ 12. Black, white,
  grey and near-neutral tints are excluded — they appear in almost any
  palette and requiring them proves nothing. Validated on the measurement:
  Sweetgreen 8 → 5, Kinfolk 8 → 4, Glossier 5 → 2.
- **Output palette** is extracted from color-bearing CSS declarations in
  every `<style>` block plus every inline `style="…"` attribute, 3-digit
  hexes expanded, upper case lowercased, deduplicated. Comments, selectors,
  at-rule preludes, strings, `url(...)` values, body copy and unused
  custom-property definitions do not count. A custom property counts only
  when a color-bearing declaration references it, transitively; a `var()`
  fallback counts only when the named property is undefined. This is
  syntactic evidence only: selector matching, specificity, media
  applicability, cascade and computed/rendered styles are not evaluated, so
  a pass does not prove the color is visibly rendered.
- **Threshold: ALL distinctive colors must appear (100%).** The measured
  failure mode is wholesale substitution (0/4, 0/2), not a near miss, so a
  strict bar separates the cases cleanly. No near-match tolerance in v1:
  when the model complied it used exact hexes; when it did not it was far
  away. Per-color present/absent is reported, so a failure names exactly
  what is missing.
- **Report** in the `/api/generate` success JSON as `referenceMatch`:
  `{kind: "palette", evidence: "syntactic-css-only", checked, passed,
distinctive, present, missing, reason}`. A checked miss also carries
  `repairSkipped: "disabled"`. No references → `checked: false, reason:
"no-references"`; references with no distinctive colors → `checked: false,
reason: "no-distinctive-colors"`; both are vacuous passes. The Studio does
  not display this field yet — that is a follow-up.

### Report-only boundary (automatic repair disabled)

When the check fails, the worker returns the successful first result with
the report and `repairSkipped: "disabled"`. It makes no second quota
reservation and no second model dispatch. The first result, its metrics
(including unknown usage) and its attempt count are preserved exactly, so
a quota-database failure cannot discard a successful generation and no
unaccounted second-attempt spend can occur.

Automatic repair remains disabled unless the founder explicitly authorizes
it. A future repair proposal needs fresh review and must, at minimum: catch
second-reservation failure without dispatching; return the original with a
typed skipped status; retain the original when the second output is invalid
or not improved; track per-attempt metrics and unknown usage and aggregate
them without misrepresenting either attempt's spend; and recheck the UTC
day at the second reservation. A deterministic CSS patch was also rejected
for v1: mapping reference colors onto the model's variable roles is
guesswork and would silently rewrite design decisions.

### Prompt companion (cheap, not the fix)

`generationMessages` appends "Use these exact reference colors as your CSS
variables: <hexes>. Do not substitute your own palette for these colors."
after the observations, only when references carry distinctive colors.
Messages without references are byte-identical to before.

### Cost

$0 incremental spend. The check costs no generation and, while repair is
disabled, a failed check spends no extra attempt. No new bindings,
resources or migrations.

### What is NOT covered

Type and layout are not checked (palette is the measurable axis); image
slots follow the #43 design (the check's `kind` field is the plug-in point
for an `image` kind later). Deterministic palette enforcement (worker
injects the reference palette as the required `:root` block) is a possible
second step if report-only misses persist in practice — not built here. The
benchmark harness freeze must be re-run against the new prompt if it was
already computed against the old one: the companion adds ~100 chars, well
within the +1,024 template allowance, and the freeze computes its bound
from the actual assembled messages, so no harness code change is needed.

### Acceptance criteria

- Mocked fixtures reproduce the measured verdicts when the distinctive
  colors are used by color-bearing declarations (Sweetgreen 5/5 pass,
  Kinfolk 0/4 fail, Glossier 0/2 fail).
- Mocked tests cover the pass, partial and miss cases; comments, selectors,
  strings and unused variables as false positives; used custom properties;
  the no-reference no-op; report-only preservation of the first result,
  metrics and attempt count; no second quota reservation; and the prompt
  companion. `npm run check` passes on Node 22 and Node 24.
- Live confirmation is still owed: no live generation was run to confirm
  the check catches a real miss end to end — the founder's next
  reference-guided generation is the live confirmation.

## Future phases — proposed, not decided

The following phases are proposed by Muse as independent-review input to
RFC-001 in [issue #23](https://github.com/kiumwong/liveward/issues/23):
(b) per-section UX pattern extraction from the client-side projection;
(c) evidence-and-limitations surfacing in the Studio UI; (d) network
observations as typed signals; (e) optional screenshot-per-reference as
vision input. They are proposals for discussion in the RFC, not decisions
and not part of this PR. No implementation authorization is implied; the
Browser Rendering / screenshot items need founder approval plus billing
verification. The full proposal text is posted as a comment on issue #23.

## Deferred (unchanged from docs/ROADMAP.md)

Full live-browser capture, screenshots and photoreal licensed assets remain
deferred pending isolation, quota and quality validation. No new paid
resources or automatic production migrations. Browser Rendering as a
bot-block workaround is decision 1 under item (a), not a commitment.
