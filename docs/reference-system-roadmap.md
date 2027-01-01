# Reference system roadmap

Use V8 for Inspiration, analysis results, feature previews, selection and return to Create. Retain the acquisition constraints below. See the [Studio V8 design standard](STUDIO-DESIGN.md).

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

## Inspire feature borrowing — Phase 0 (founder-chosen direction, 2026-12-15)

The Studio's per-reference "What do you want to borrow?" note was collected
but dropped by `validateEvidence`, so it never reached the model. It now
passes through as `userWantsToBorrow` in the generation context: the user's
own words (like the project description, never reference text), one plain
line of at most 200 characters with control characters and angle brackets
replaced. No new fetch, binding or model call; cost stays $0. Later phases
(per-section feature picker on top of section editing, new section kinds,
a Feature Library fallback, and optional Browser Rendering) are in the
Inspire rework proposal and need section editing's apply path first.

## Inspire feature borrowing — Phase 1a: feature detection (2026-12-16)

`src/feature-detect.mjs` splits the bounded HTML snapshot into top-level
sections and classifies each into a fixed catalog (hero, menu, services,
gallery, reviews, FAQ, booking, hours/map, contact form, newsletter) with
a variant and small counts. Booking is recognised by the host of an iframe, script or link against a provider allowlist; the provider and URL are used only inside detection and are never stored or sent to the model. Feature ids derive from the catalog entry (for example `menu-list`). Features are stored on the client-held
evidence (`observations.features`, revalidated by `safeFeatures`); the
Studio lists them as "Features to borrow" checkboxes, and only ticked
features (`borrow` ids) reach the model, as `borrowFeatures` catalog
values (pattern and variant only; the booking provider stays in detection).
Ticked features are design requests, not a guarantee: no rendered-output
check confirms each was built yet. Detection is rule-based: no new fetch, binding or model call, $0.
Restyling a single existing section waits on section editing's apply path;
until then ticked features shape whole-site generation. Designs for the
full picker are tracked in issue #176.

## Inspire feature borrowing — Phase 2a: Feature Library and too-close guard (2026-12-16)

These two Phase 2 pieces don't depend on section editing.

- **Feature Library.** The Studio's Inspiration panel lists every catalog
  feature (`LIBRARY_FEATURES` in `public/feature-labels.js`) as checkboxes,
  so a user can pick features with no reference site. This covers sites
  that block the fetch and users who have no site in mind. A user can pick
  up to 6. The request sends `libraryFeatures` (catalog ids).
  `validateLibraryFeatures` accepts only catalog ids and returns
  `{kind, pattern, variant}` enums, which reach the model as
  `libraryFeatures`. Booking is offered only as a book-now button
  (`booking-link`); the library never offers a provider embed. Picks are
  saved with the project and cleared by "Clear inspiration".
- **Too-close guard.** `tooClose(borrowed, detected)` applies when a user
  ticks at least 5 features from one site, or at least 3 that make up at
  least three-quarters of what was detected there. When it applies:
  - the Studio shows a note under that site's features;
  - the server adds `closeness: "high"` to that reference;
  - the system prompt tells the model to choose a distinct palette and
    font pairing, and its own section order and composition.

  This adjusts the design automatically and also tells the user; it never
  blocks a pick.

Neither piece adds a fetch, a binding, storage or a model call, so cost
stays at $0. New section kinds (reviews, FAQ, booking) and per-section
restyle still wait for section editing's apply path.

## Inspire Phase 3: browser fallback for blocked and script-only sites (2026-12-17)

Founder chose this direction on 2026-12-17. The code is in place but the
fallback is **off** (`BROWSER_REFERENCES: "off"` in `wrangler.jsonc`);
switching it on is a separate founder step.

- **When it runs:** only after the normal bounded fetch, in two cases:
  - the site returns 401/403 after its host passed the public DNS check;
  - the served HTML is a script-only shell (`needsBrowser`: scripts present,
    under 200 characters of text, fewer than 4 structural blocks).

  404, 429, redirects, private addresses and every other failure behave
  exactly as before.

- **How:** `env.BROWSER.quickAction("content")` (Cloudflare Browser Run
  Quick Actions through the Workers binding; no API token). Images, media
  and fonts are skipped, with a 15 s page-load timeout.
- **Respectful by design:**
  - Browser Run identifies itself as a bot, so sites that block bots still
    block it.
  - The fallback checks the site's `robots.txt` first (`robotsAllows`).
  - A challenge or block page, or a still-empty render, is discarded and
    the original error is shown.
- **Known limits:**
  - The `robots.txt` check fails open when the file is missing or unreachable.
  - The challenge filter can also discard a real page that mentions "captcha".
  - The 30-a-day cap is shared by everyone, and a render that fails still
    uses a slot.
- **Switch-on:** change `BROWSER_REFERENCES` to `"on"` in `wrangler.jsonc`
  through a PR. A dashboard-only change is overwritten by the next deploy,
  because the var lives in the file. Before switching on:
  - confirm the account is on Workers Free;
  - check the real `quickAction("content")` result shape on the first
    renders;
  - watch Compute → Browser Run.
- **Untrusted output:** the rendered HTML goes through `inspectSnapshot`
  exactly like fetched HTML, so only enums and counts reach the model. No
  layout projection is built from it.
- **Cost:** Workers Free includes 10 browser-minutes a day and hard-stops
  after that, with no billing. On top of that, `reserveBrowserRender`
  allows at most 30 renders per UTC day, keyed `!browser:<day>` in the
  existing `generation_quota` table. No migration is needed. At up to 15 s
  each, 30 renders is at most 7.5 minutes a day, which stays inside the
  free allowance. On Workers Paid, the included 10 hours a month would
  also cover this cap.
- **Studio:** an entry read this way says "Read with Cloudflare's browser".
- **Runtime:** `quickAction()` needs compatibility date 2026-03-24 or later.
  The Worker moves from 2025-05-05 to 2026-03-24, and the workerd test
  harnesses moved with it. The flags that turn on in that range are listed
  in the PR; none of them changes an API this Worker relies on.

**Switch-on (2026-12-17):** the founder confirmed the account is on Workers
Free and that inspiration and generation work on the new runtime, so
this PR sets `BROWSER_REFERENCES` to `"on"`. It takes effect when the founder
merges it. Set it back to `"off"` in `wrangler.jsonc` to disable it.

## Large pages: compact before the size check (2026-12-18)

Founder report: large homepages such as shopify.com showed "Partial source evidence only — page exceeded the analysis limit", which means structure tags only (no colors, fonts or features). Most of such a page is inline JSON and app scripts, inline SVG icons and base64 data URIs, none of which carry design evidence.

- HTML is now read up to 2 MB (was 512 KB), then `compactHtml` (`src/html-compact.mjs`) drops comments, inline script bodies (the empty `<script src>` tag stays for widget detection), inline SVG drawings and data URIs over 200 characters. Styles and visible markup are kept.
- `<style>` contents are moved out of the markup and sampled on their own budget (131,072 characters: the first three quarters from the start, the rest from the end), so a large inline stylesheet neither forces the partial path nor pushes nav, main and sections out of the 100,000-character snapshot window. Dot replayed the real shopify.com homepage (694,217 bytes, one ~286k-character inline style, nav near 305k, main near 365k); `tests/html-compact.test.mjs` has a fixture of that shape.
- Only a page whose markup is still over 524,288 characters after compaction takes the partial path. The rendered-browser result is compacted the same way before its 100,000-character snapshot.
- Tag ends are found with a quote-aware scan, so a `>` or `<script>` inside an attribute value is not mistaken for markup. Raw-text elements (`style`, `textarea`, `title`, `xmp`, `noembed`, `noframes`, `iframe`, `noscript`) are left unchanged. Close tags need an exact name boundary (`</scripture>` does not close a script), and nested SVG is counted.
- The compactor is a single forward pass, so hostile input stays linear; an unclosed comment, script or SVG leaves the rest of the page untouched so the partial parser still treats it as raw text.
- Known limit: analysis still sees the first 100,000 characters of the compacted page (unchanged from before), and that truncation is not reported as partial coverage, so a page with very long markup before its main content can lose later sections. Worst-case local CPU on hostile 2 MB pages of nothing but tags was 20 to 40 ms; such a page can only fail its own request. CPU on a 2 MB page was 3 to 10 ms locally; production CPU on real large pages is not yet measured.

## Browser fallback: say whether the browser was tried (2026-12-18)

Founder report: adding ebay.com showed "This website restricts automated access" with no way to tell whether Cloudflare's browser had been tried. When a site refuses the plain read and the browser fallback is switched on, the error now names what happened (same `access_blocked` code and 422 status, so metrics are unchanged):

- The browser returned strong challenge evidence (a challenge or denial title, or a challenge script on a page with almost no content): "This website blocks automated readers, including Cloudflare's browser."
- Any other unsuccessful render (provider or quota error, failed or unexpected response, a script-only shell, blank or unusable HTML, or an ambiguous challenge match such as "captcha" in ordinary page text): "Cloudflare's browser couldn't read the page either." This does not claim the site blocked the browser.
- robots.txt disallows the page, so the browser was not used: the message says so.
- The browser was not used because today's limit was reached or the counter was unavailable: "Cloudflare's browser is not available right now (it may have reached today's limit)."

With the fallback switched off, the original message is unchanged. Large retail sites (eBay, Amazon, Walmart) run strong bot defenses and are expected to block the browser too, because it always identifies itself as a bot.

## Disclose sampled inspiration evidence (#54, #205, 2026-12-26)

Founder reassigned #54 implementation to Claude (Dave, 2026-12-26 ET); Dot reviews. Evidence now says which analysis inputs were sampled, separately from the raw-byte `coverage: "partial"` result:

- `pageSampled`: the compacted markup was longer than the 100,000-character snapshot (plain and rendered paths).
- `stylesSampled`: inline styles over the 131,072-character sample (kept from both ends), an external sheet cut at its 65,536-character window, or a sheet dropped for exceeding the 128 KiB read cap. A missing or timed-out sheet is unavailable, not sampled. Oversized-sheet behavior is unchanged (still dropped, now flagged).
- `sourceSampled`: either of the above (sent to the model).
- `layoutSampled`: the browser projection ran with fewer styles than the page has (inline styles over its 50,000-character cut, its 100,000-character CSS cut, or any sampled styles). Kept only with a measured layout.

Studio copy: "Some source details were sampled — only the first part of the page was analyzed", "… — styles only", and "Browser layout measured on sampled styles". A styles-only sample never claims the page was cut. Fetch, browser, retry and size limits are unchanged.

## Long pages: keep the top and bottom, not only the first part (2026-12-26)

Founder priority (Dave, 2026-12-26): improve what the analysis sees on long pages. A compacted page over the 100,000-character snapshot used to keep only its first 100,000 characters, so lower sections and the footer were never analyzed. `pageWindow` (`src/html-compact.mjs`) now keeps about the first 70% of the budget (header, hero, first sections) and fills the rest from the end of the page (last sections and footer), cutting at block-element starts and never inside a tag. Part of the middle is dropped. The same window feeds the plain path, the rendered browser path, stylesheet discovery and the projection.

`pageSampled` still marks a windowed page, and new evidence also carries `pageWindow: "top-bottom"`. Evidence saved before this change (prefix-only, no marker) keeps the #205 wording when a project is reopened. With the marker, the Studio copy says "long page, part of the middle was skipped" instead of "only the first part of the page was analyzed". Fetch, browser, retry and size limits are unchanged. Generation-quality effect is not yet benchmarked.

## Inspiration in signed-in Create (#229, 2026-12-27)

The signed-in composer can use one to three inspiration links. **Off by default:** it needs `WORKSPACE_INSPIRATION=on` (exact value) on top of `WORKSPACE_MOUNT_ENABLED=true`, and that variable is set nowhere. While off, `POST /api/references` returns 404 `disabled` for accounts and the composer keeps "Inspiration isn't available yet".

- **Route.** `POST /api/references` (`src/account-reference-http.mjs`) takes exactly `{"url", "authorized": true}` from a same-origin request with a current session, one link per request, and calls the existing `inspectInspirationLink` unchanged. The session is checked before anything is fetched and again before evidence is returned. Success is `{"status":"resolved","evidence":{…}}`; a failure is `{"status":"reference_failed","code":"access_blocked"}` with a known code. It charges no generation and stores or logs neither link nor evidence; only the counters below are kept.
- **Browser fallback is not used here.** It spends a shared daily allowance, so a site that blocks the plain read is reported as blocked. Adding it is a separate decision.
- **Permission** belongs to the link it was ticked for and is sent with it. After a reload a link is pending again; evidence is never stored in the browser.
- **Before consent**, every link must be ready or removed. Each link shows its own reason when it fails, and says when a page or its styles were read only in part. Retry reads only the failed links.
- **Create** reuses exactly what was checked, so no website is read again after consent, and sends one generation. A link whose address or notes changed since its check, or that was removed and added again during it, goes back to the composer instead. Only evidence the page resolved for the same account is accepted; the server validates it again. With no links the request is unchanged.
- **Daily limits (UTC):** 20 link checks per account and 200 across all accounts, reserved together before anything is fetched. At the limit the route returns 429 `reference_limit`; an unreadable counter returns 503. The counters use the existing `generation_quota` table (no migration) and are separate from the generation allowance. The account row is a per-day digest and is deleted by the first check on a later day.
- **Public-only fetching:** DNS checks are not IP pinning (see DECISIONS, V0.3). On 2026-12-27 (ET) the founder accepted that remaining risk for this feature as very low, after Dot's review had recommended leaving it unavailable. What limits it: the DNS check on every hostname and redirect, Cloudflare's documented block on private and internal addresses for a deployed Worker's global `fetch()` (not tested by us; its list omits some ranges our check refuses, such as `100.64.0.0/10`), and no private-network binding on this Worker. A test fails if a VPC binding is added to `wrangler.jsonc`; adding one reopens this decision.
- **Before switch-on:** agreed daily limits, hosted checks, independent review and the founder's release approval.

## Photo or screenshot as inspiration (#176, 2027-01-01)

**Off by default.** It needs `WORKSPACE_PHOTO_INSPIRATION=on` (exact value) on top of the two Inspiration switches, and that variable is set nowhere. While off, the page shows nothing about photos, `POST /api/references/photo` returns 404 `disabled`, and Create refuses photo records.

- **In the browser.** Signed-in people only. `downscaleUpload` (`public/lw-photo-upload.mjs`) re-encodes the image to at most 1,600 pixels and 120,000 characters, which drops location and camera details. The image stays in this page's memory: it is never in the saved idea, and a reload or a change of account removes it.
- **Route.** `createAccountPhotoHttp` takes exactly `{"image", "authorized": true}` under the same request, session and recheck rules as links. Only JPEG, PNG and WebP data up to 1,600 pixels a side and 120,000 characters is accepted. The server checks the format and size; removing metadata is done by the browser, not checked again here. The image goes once to `@cf/google/gemma-4-26b-a4b-it`, with no retry, and is not stored, logged or returned.
- **What comes back.** Up to 6 hex colors, up to 4 words from `PHOTO_MOODS` and up to 6 Feature Library layouts. Anything else the model writes is dropped, so text inside an image cannot reach the page or Create. The model is told not to identify or describe people.
- **Create** receives those fields, the layouts the person picked and their own note. It never receives the image.
- **Daily limits (UTC).** 5 checks per account and 30 across all accounts. Each check reserves 35 Neurons (a worst-case bound: every prompt byte as a token, the 1,120-token largest image budget, 400 output tokens), so at most 1,050 of the 10,000 shared Neurons. `!photo:<day>` in `generation_quota` holds them, no migration. Every generation reservation adds that row to its own total, so the two together cannot pass 10,000. It is not a generation attempt, counts as the free `reference.analyze` action (#326) and does not use anyone's website creations.
- **Not verified yet.** No live model call has been made: answer quality, the real Neuron cost (the 1,120-token image maximum is the model's published limit, not measured on Workers AI), and that the model accepts `chat_template_kwargs.enable_thinking=false` need the founder-approved test with about 10 images.
