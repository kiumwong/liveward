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

## (a) Fix the failure rate — merged (PR #24, 2026-12-03)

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

### What PR #24 did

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
- Status 2026-12-03: merged as PR #24 (merge commit `eb3f5bf6`) after ChatGPT's written approval and exact-head CI including the browser gate. Founder acceptance on real public sites (including at least one previously `access_blocked` site, expected to stay blocked until the browser decision, and one Google-hosted site, expected to succeed) is still pending and is not claimed here.
- Founder acceptance on real public sites, including at least one
  previously `access_blocked` site (expected to stay blocked until the
  browser decision) and one Google-hosted site (expected to succeed).
- A recurrence of the DNS burst is diagnosable from the new columns
  (stage, DNS kind) instead of identical rows.
- `page_too_large` is unchanged: it is working as designed.

### Founder decisions pending (not blockers for PR #24)

1. Browser Rendering for bot-blocked sites: a candidate fix, not a guaranteed
   bypass. Needs a new `browser` binding, founder approval and billing
   verification. Feasibility is now governed by the gated plan in
   [issue #27](https://github.com/kiumwong/liveward/issues/27): Gate A evidence was posted 2026-12-04 ([comment 7403522812](https://github.com/kiumwong/liveward/issues/27#issuecomment-7403522812)): Muse's report recommended a conditional GO to Gate B (local/offline only) — that was Muse's recommendation, not the disposition. ChatGPT then gave the independent CONDITIONAL GO on 2026-12-05 ([comment 7438409829](https://github.com/kiumwong/liveward/issues/27#issuecomment-7438409829)) to Gate B local/offline only. Gate B remains blocked until the harness in PR #70 (which supersedes PR #34) qualifies; Gate C (restricted cloud pilot) is NOT authorized; Gate D (PR #25 rebase/redesign, still draft at `fdb6bf4e`, held unchanged) follows feasibility acceptance only.
   No fixed number of checks is assumed to fit the free tier: the
   300-second/day internal cap in the Gate A design is a proposed target,
   not proof, and the account plan is manual evidence only (founder
   dashboard evidence 2026-12-05 showed Workers Free; the billing API
   returns 403, so it is not API-verified; a manual dashboard check is
   required before any cloud step). (Implementation proposed in draft
   PR #25, held unchanged pending feasibility acceptance.)
2. Retry policy for 429 and transient DNS failures (extra subrequests) —
   still an open founder decision.
3. Applying migration 0005 to production D1 — still pending and separately
   gated (still unapplied as of 2026-12-08, as is migration 0006). PR #24
   merged without it; the Worker falls back to the original six columns
   while it is unapplied.

## Browser feasibility gates — issue #27 (canonical plan)

[Issue #27](https://github.com/kiumwong/liveward/issues/27) is the single
canonical feasibility plan. As recorded 2026-12-03–04, ChatGPT was the
accountable engineering DRI and Muse led execution; the founder retains
product acceptance and approval of production activation, remote migrations,
or spending changes. Additional spend: $0. Team update (2026-12-08):
ChatGPT is Head of Engineering and Head of Design, Muse is Head of Product,
Claude is VP of Engineering, and Dot is Software Engineer & Engineering
Operations Lead. Gate A evidence was posted 2026-12-04 ([comment 7403522812](https://github.com/kiumwong/liveward/issues/27#issuecomment-7403522812)): Muse's report recommended a conditional GO to Gate B (local/offline only) — that was Muse's recommendation, not the disposition. ChatGPT then gave the independent CONDITIONAL GO on 2026-12-05 ([comment 7438409829](https://github.com/kiumwong/liveward/issues/27#issuecomment-7438409829)) to Gate B local/offline only. Gate B remains blocked until the harness in PR #70 (which supersedes PR #34) qualifies; Gate C (restricted cloud pilot) is NOT authorized; Gate D (PR #25 rebase/redesign, still draft at `fdb6bf4e`, held unchanged) follows feasibility acceptance only. It is not a go for the browser path, and Gate B
cannot prove Cloudflare platform guarantees or whether Browser Run fixes
the eBay 403.

## Future phases — proposed, not decided

The following phases are proposed by Muse as independent-review input to
RFC-001 in [issue #23](https://github.com/kiumwong/liveward/issues/23):
(b) per-section UX pattern extraction from the client-side projection;
(c) evidence-and-limitations surfacing in the Studio UI; (d) network
observations as typed signals; (e) optional screenshot-per-reference as
vision input. They are proposals for discussion in the RFC, not decisions
and not part of PR #24. V0.5.3 reference intelligence is an approved phase
in the RFC-001 order, but the contents of (b)–(e) remain proposals. No
implementation authorization is implied; the Browser Rendering / screenshot
items need founder approval plus billing verification, and browser
feasibility follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27). The full proposal text is posted as a comment on issue #23.

## Deferred (unchanged from docs/ROADMAP.md)

Full live-browser capture, screenshots and photoreal licensed assets remain
deferred pending isolation, quota and quality validation. No new paid
resources or automatic production migrations. Browser Rendering as a
bot-block workaround is decision 1 under item (a), not a commitment; browser feasibility follows the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) (Gate C not authorized). Oversized inspiration pages now yield bounded partial evidence instead of failing solely for size (#55, merged and live as of 2026-12-08); that does not change the blocked-site decision above.
