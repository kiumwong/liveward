# Decision register

**December 28, 2026.** Kiu approved V8 as the standing Studio baseline. Typography, sizes, formatting and layout are fixed. Placeholder image subjects are flexible within approved frames. Record future design changes separately. See the [Studio V8 design standard](STUDIO-DESIGN.md).

December 23, 2026 release decision checkpoint: [V0.5.9](V0.5.9.md) is inactive. Exact integrated identity, independent acceptance, CI, production authority and separately approved activation remain mandatory. Historical decisions below retain their original scope; this checkpoint grants no approval.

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

## Fallback order and Gemini (Dec 10, 2026)

Founder decisions (Dave, project thread, 11:23 to 11:38 UTC; tracked in #112, implemented in #115). These update the Dec 8 entry above:

- **Gemini (free Google AI Studio tier, `gemini-3.5-flash-lite`) is the first fallback, in V0.6.** Google has routed `gemini-2.5-flash`, the model first discussed, to 3.5 Flash-Lite since Dec 1, 2026, so the code names that model directly (LW115-REVIEW-01). Reasoning can't be turned off on Gemini 3, so its thinking tokens count against the fallback budget. The fallback is prompt-only: it is never used to refine an existing site, so a customer's existing HTML never goes to the free tier.
  - The founder accepts that the free tier lets Google use prompts to improve its products and lets people at Google read them. This reverses the Dec 8 exclusion for Gemini only, on three conditions:
    - the per-request consent box and the privacy policy must disclose this;
    - the code allows training only for that provider, as an explicit founder exception. `eligibility()` keeps rejecting training providers by default;
    - Google's terms require Paid Services for users in the EEA, Switzerland and the UK, so those requests, and requests of unknown origin, never use the free tier.
  - **Default-off.** The founder adds the `GEMINI_API_KEY` secret, and switch-on needs separate founder approval, distinct from merging the implementation (#115) or this entry. No billing is enabled on the Google account. Before switch-on, the privacy policy (not yet on main) must be published with the same disclosure.
  - **Consent means:**
    - before anything is sent, an unticked per-request box names Gemini;
    - it discloses that Google may use what is sent (the description and inspiration notes of a new generation; refinement never uses Gemini) to train and improve its AI models, and that people at Google may read it;
    - it asks users not to include personal or confidential information.
    - Leaving the box unticked means nothing is sent to Gemini, the draft is preserved, and there's no silent rerouting.
    - Guests get the identical box, and declining never forces sign-up or discards the draft.
  - The training exception waives nothing else. The commercial-use terms, the prohibition on under-18 audiences and the 90-day terms recheck still apply. The model (`gemini-3.5-flash-lite`) and its rate limits are checked and dated in #115. The founder re-attests them from AI Studio for that exact model ID, and the attestation names the model, so a model change needs a new one.
  - It launches inside the existing cap of 25 a day. After about a week of measured real usage, Claude will propose a higher cap for the founder's approval.
- **Cerebras is skipped for now.** Its account now requires a payment card, and the founder declined to add one. The code stays in place, off.
- **Order after that (ordering intent only): Groq, OpenRouter free models, then paid providers.** Each of them needs its own eligibility and terms check, a consent and privacy update, and a founder switch-on. Mistral stays excluded.
  - Groq's free tokens-per-minute limit, as checked Dec 8 in `docs/fallback-providers.md`, can't fit a full-document request, so it needs a smaller request shape first.
  - OpenRouter free models are a last resort; the Dec 8 check found them too small.
  - Paid providers come in only once subscriptions bring in revenue, and each one is a separate founder decision.
- **Unchanged:** every fallback counts inside the shared daily caps (25 total a day app-wide, 5 per signed-in person, and a guest pool of 5 a day at 1 per guest, inside the same 25; guest pool recorded in #58) and adds no extra capacity or second budget. The cap stays 25 until the founder approves a raise. It's one account per provider with no key rotation, the prompts and quality checks are identical, and the policy is $0 with no billing on free accounts.

## Inspiration in signed-in Create (Dec 27, 2026)

Implementation of the #229 engineering decision; see [scope and limits](reference-system-roadmap.md). Off by default behind `WORKSPACE_INSPIRATION`. Links are checked before generation consent and reused unchanged by Create. The browser-rendering fallback is not offered to accounts. Dot's review recommended leaving links unavailable because the server cannot pin a connection to the address it checked. The founder accepted that remaining risk as very low (Dec 27, 2026 ET). It holds only while the Worker has no private-network binding. Release and switch-on still need founder approval.

## Photos and AI-generated images (Dec 12, 2026)

Founder decisions (Dave, project thread, Dec 12, 2026):

- **Swap UI now, grow the catalog next.** Studio lets a customer swap, remove or upload a photo in a generated site (#121). The curated catalog grows after that (#43).
- **Customers can upload their own photos.** An upload is compressed in the browser and embedded in the page, like curated photos. Nothing new is stored server-side.
- **AI-generated images are for Creator and Pro plans only.** They sit behind the same paywall as AI section refinement, and are built only after plans and entitlements exist. Free and guest users get curated photos and their own uploads. Image generation needs its own cost check before switch-on (Workers AI FLUX.2 klein is about 80 neurons per 1024x768 image, inside the shared 10,000-neuron daily budget) and a founder switch-on.

## Real photos on every generated site (Dec 31, 2026)

Founder request (Dave, project thread, Dec 30, 2026 ET): generated sites use real photos that fit the business instead of artwork.

- **The model picks from a reviewed catalog.** The prompt lists every photo in `public/photos` by name and the model chooses. No keyword list decides, so it works for any kind of business and any language. There is still no live photo search during generation.
- **Artwork only on request.** The default illustration instructions are gone. A photo that can't be shown is left out, not replaced with a drawing.
- **Labels describe the photo.** Alt text is always the photo's own title, and the credits line stays.
- **Switch:** `ASSETS_PHOTOS_ENABLED` in `wrangler.jsonc`, now `"true"` for the pilot and signed-in Create. `"false"` returns to café and florist photos only.
- **Cost:** no new service. The photo list makes each request's reserved allowance a little larger, so slightly fewer sites fit in the free daily allowance.

## Studio V8 Inspiration · #176 candidate

Use the existing account-bound website checker. Keep the set of URLs whose evidence is retained separate from the URL being analyzed. Only Create requests a check of the whole brief. Keep open notes and previews connected to their original selections through asynchronous results. Leaving Inspiration keeps staged choices there without adding them to the brief. Use inspiration applies them all and is the only way to add them. There is no separate Add to brief for one link (founder feedback, December 29, 2026). Discard staged choices when the account changes or another tab clears or replaces the brief. The first account answer is about the same visitor and keeps them. Staged choices and website evidence stay in memory, so a reload clears them. This change does not set a production flag, but `WORKSPACE_INSPIRATION` is already on in production, so merging releases it.

## Editor navigation · #281 follow-up

Founder preference (December 31, 2026): place the existing Design, Sections, Refine and Photos navigation in a separate full-width surface beneath the private-saving hint and above both the editor controls and the preview. Keep all four in one row at ordinary desktop and mobile widths; use two rows at 360 CSS pixels or below. Preserve the tab actions, labels and touch target size in both Studio modes. This is an interim layout correction, not a second implementation of the V8 inspector (#295).

## Founder personal allowance (#76, December 31, 2026)

The optional private Worker secret `FOUNDER_ALLOWANCE_ACCOUNT_ID` identifies exactly one already-verified immutable account UUID. Missing, malformed or nonmatching configuration retains the existing personal limits. Only the actor-fenced canonical reservation and quota projection may exempt this account from the personal 2 Generate/3 Refine caps. The shared 25 attempts and 10,000 reserved neurons per UTC day, one-active-operation, provider restrictions, session/ownership fences, replay accounting and ordinary customer limits remain unchanged. The founder UI describes one shared pool, not unlimited provider usage. This is not an admin role or paid entitlement. No new schema or resources; configuration and rollback (remove the private binding, restore normal personal limits) require founder-approved release coordination. Never publish the binding value, email, account identifier or subject.

## Forms and plans (#62, December 31, 2026)

**Proposed, not final.** Dave suggested in the project thread that working forms belong in paid plans, with one form for everyone for now. The founder hasn't approved plan eligibility, limits or prices for forms. `src/plan-capabilities.mjs` holds the placeholder: one form per website for every account. Nothing is sold and forms stay off. See [V0.6-forms.md](V0.6-forms.md#plans).

## Opening forms (#62, December 31, 2026)

Founder decision (Dave, decision card in the project thread): open working forms to every account, for free, without waiting for an attorney's check of the privacy wording. Forms keep the contact address already on Liveward's website. This covers the replies database, the change to the websites database, the spam check, the forms service and switching forms on. It doesn't cover email, paid services or which plans include forms.

## Photo or screenshot as inspiration (#176, January 1, 2027)

Founder decision (Dave, decision card in the project thread): build "borrow the look", switched off. Workers AI reads one image and returns only colors, mood words and Feature Library layouts from fixed lists. A live model test, the privacy wording, release and switch-on each still need the founder's approval. See [scope and limits](reference-system-roadmap.md#photo-or-screenshot-as-inspiration-176-2027-01-01).

## Choosing the AI model in Create (January 1, 2027)

Founder request (Dave, project thread): a list of AI models in Create, with Gemma as the default, Gemini 3.6 Flash marked recommended, and every free AI Studio model listed, for the founder's own testing.

- Everyone can choose among the four Workers AI models already allowed by the server. A choice applies to that one creation; refinement keeps the default. In the worst case one page reserves about 350 to 390 neurons with Gemma, 670 to 690 with GLM, 1,000 to 1,120 with GPT-OSS and 1,380 to 1,620 with Qwen, out of 10,000 shared a day, so other choices use up the shared day sooner.
- Google AI Studio's free models (`src/gemini-testing.mjs`) are behind `GEMINI_IN_CREATE`: `"everyone"` offers them to any signed-in account, `"founder"` only to `FOUNDER_ALLOWANCE_ACCOUNT_ID`, and anything else to nobody. They also need `GEMINI_API_KEY`. The founder (Dave, decision card, January 1, 2027) confirmed that the Google project behind it has billing off, so Google refuses calls beyond the free limits instead of charging. The code cannot check this. Set the switch to `"off"` before billing is ever added to that project.
- Kiu (#338, January 1, 2027, late evening): every supported model for every signed-in account, with Gemma still the default, normal personal limits and no increase to the shared limits. Dave asked for the same, and for the better models first. Conditions, in both modes:
  - Every request needs an unticked box that names the model, Google's data use and the 18+ rule. Saying no uses Liveward's usual model instead. Google gets the new idea and its notes, never an existing page.
  - Requests from the EEA, Switzerland, the UK, countries outside Google's available regions and unknown countries are refused, using the country Cloudflare reports. Those people are not shown the models. The server checks consent and country before reserving anything.
  - "Best available from Google" is a choice, not the default. It is the first model in `BEST_FIRST` with free requests left, first come, first served, named before the person agrees. It never changes model after sending. The order is a starting guess until the models are compared on Liveward sites. Making it the default would need Kiu's approval.
  - A customer's Google attempt is an ordinary one: it counts toward their 2 generations a day and the shared 25 attempts, and records 1 of the shared 10,000 units. Only the founder account has the separate testing cap below.
  - Antigravity stays founder-only until a run that outlives its stop can be found and ended (#352).
- `GEMINI_ADDED_MODELS` names the newer models that are switched on: Gemma 4 31B, Gemma 4 26B and the Antigravity agent. Gemma is called with `generateContent` and thinking off. The Antigravity agent can't run without tools, so it gets only code execution, in a sandbox with `network: "disabled"`: it has no search or web-address tool and can't send the idea anywhere else. It runs in the background, with a 90,000-token cap, so that it can be cancelled after five minutes. Google must store a background run, so Liveward asks Google to delete the run and its sandbox once Google confirms it ended. If a stop is never confirmed, or the Worker ends first, the run is left to its token cap and its output is never read; the attempt still counts as failed, so the founder is not locked out of Create. `gemini-2.5-flash-lite` stays out, because Google refuses it to new keys.
- AI Studio testing has its own cap of 200 attempts a day (`DAILY_TESTING_LIMIT`) and no longer uses the 25 shared attempts, so testing can't use up the customers' attempts and they can't stop testing. The shared 10,000-unit ceiling still holds for both, and each testing attempt records 1 unit of it. Those attempts are the founder account's operations of exactly 1 unit; no Cloudflare model can reserve so little.
- The founder's list shows today's requests for every model, counted from all Liveward accounts just before each request is sent (`src/model-usage.mjs`). AI Studio models show requests used out of the free daily limit on the founder's AI Studio page that day; Cloudflare models have no request limit, so they show requests used. AI Studio counts restart at midnight Pacific, Cloudflare counts at midnight UTC. They are Liveward's record, not Google's: they start the day they ship, can miss one if a write fails, and can't see requests made outside Liveward. A count that can't be read shows as unavailable. Customers see no counts, and are not offered a model that is used up by this record; the founder can still pick any. An unreadable count hides nothing, because Google enforces the real limit.
- This is not the automatic fallback decided on December 10, 2026. That stays off.
- Each request calls Google once, with no retry and no switch to another model. The 1 unit it records is the ledger's minimum, not Cloudflare usage. A failed call is settled as `failed_counted` and counts toward the daily generations, as a counted failure does for the other models today. Issue #326 would make failures free for every model.

## Colours on section-based sites (#68, January 1, 2027)

Design decision (ChatGPT, #68): edit colours natively in the structured revision, not by converting the site to HTML. The [theme contract](V0.6-section-contract.md#theme-colours-of-a-structured-site-68) stores the seven V8 colours as an optional part of the revision. Sites without one are unchanged, and no migration is needed. A Worker from before this change cannot open a draft that has a theme, so once anyone has applied colours, roll back the editor but keep the contract.
