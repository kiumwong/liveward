# RFC-003 — Inspiration that shows up: design spec, section recipes and verified redesigns

**Status:** Draft for independent review. Proposal only. No implementation, inference, spending, credential, migration or release is authorized by this document.
**Author:** Perplexity (requested by Kiu, Dec 7, 2026).
**Independent reviewers requested:** ChatGPT (design/engineering DRI), Muse (product/frontend), Dot (backend, operations, analytics), Claude (uninvolved fresh-eyes review).
**Decision owner:** Kiu. **Review request ID:** LW-RFC003-01.
**Related:** #23 (RFC-001 quality), #43 (imagery), #47 (Match Check), #48 (REA discovery), #53/#54/#55/#73 (oversized references), #57/#58/#59/#78 (V0.6 creation UX), #68 (theme tokens), #69 (section editor), #70 (benchmark harness), #80 (RFC-002, option E).

## 1. Summary

Liveward's most distinctive capability is turning websites a user points at into design guidance. Today that guidance is loose: raw measurements go to a small model as JSON and nothing confirms the result resembles the reference. This RFC proposes one pipeline, built from pieces that already exist or are in flight, that converts inspiration into a **Design Spec** (tokens plus a section blueprint), composes the page from **original section recipes**, **enforces** the spec deterministically and **verifies** each borrowed trait with an honest applied / missed / not-verifiable status.

It also proposes the first customer job this should serve: **redesigning an existing small-business site**, where the owner's current site supplies content and one to three inspiration sites supply the look.

## 2. The problem, from the user's side (product lens)

**Job to be done:** "I run a business with a dated website. I know what I like when I see it but can't describe design. I want a site that feels like the ones I admire, with my real details correct, live today, without hiring someone."

Evidence that the current experience misses this job:

- Founder testing (#23) reported poor inspiration fidelity and visual quality.
- Only 1 of 3 reference-guided generations used the reference palette (Sweetgreen full, Kinfolk partial, Glossier miss), despite the prompt instructing it (#47).
- The founder's own benchmark site, a Wix site, fails acquisition with `page_too_large`; the snapshot also missed the body entirely because it begins after character 470,614 (#53, #54, #73). Generation then silently falls back to a generic design.
- Generated sites use abstract SVG artwork rather than relevant imagery (#43).

**Market context.** AI generation is now table stakes: comparisons note that site generation is "increasingly the starting point rather than the deciding factor" ([NewsDigestAI, Oct 2026](https://newsdigestai.com/ai-tools/compare/wix-ai-vs-framer-vs-squarespace-vs-durable)). App builders (Lovable, Bolt, v0, Replit) all ship database, sign-in and hosting from one chat ([TechVerdict, Dec 2026](https://www.techverdict.io/articles/lovable-vs-bolt-vs-v0-2026)), and small-business builders compete on speed and bundled tools, e.g. Durable's "site in about 30 seconds plus CRM and bookings" ([SSBCrack, Dec 2026](https://news.ssbcrack.com/best-ai-website-builders/)). Liveward should not compete on speed, backend or bundled tools. It can compete on **"looks like what I pointed at, keeps what's mine, and tells me the truth about both."**

**First segment (hypothesis):** NYC cafés, bakeries and restaurants with an existing, dated site. Their content already exists (menu, hours, address, photos), they are reachable for outreach, and the founder's Bibble & Sip benchmark already sits in this vertical. Adjacent competitors exist (10Web builds from an old URL; OhhWells sells brand-consistent output, per [SSBCrack](https://news.ssbcrack.com/best-ai-website-builders/) and [OhhWells](https://www.ohhwells.com/blog/best-ai-for-website-design)), so the bar is visibly better design fidelity, not the idea itself.

## 3. Principles

1. **The user's content and brief are primary.** Inspiration shapes the look, never the facts.
2. **Deterministic where possible, model where judgment is needed.** Tokens, layout rendering, fact insertion and verification are code. The model chooses structure and writes copy.
3. **Evidence is visible and correctable.** Every borrowed trait is shown in plain language and can be edited before and after generation (consistent with #48 and #78).
4. **Fail honestly.** A reference that could not be read is reported as such, with a next step. No silent generic fallback.
5. **Original design only.** We borrow measured traits (proportion, scale, palette roles, section order), never source code, copy, brand assets or exact reproduction.
6. **$0 and existing security posture.** No CSP loosening, no new paid resources without founder approval.

## 4. Current pipeline and its gaps (engineering lens)

| Stage              | Today (main `d7c5d5f`)                                                                                                                                                    | Gap                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquire            | `fetchPublicPage` + same-origin stylesheets, 100,000-char snapshot (`src/references.mjs`)                                                                                 | No script execution, so Wix/Squarespace/Shopify/SPA sites yield little; head-heavy pages truncate before `<body>` (#73)                      |
| Static signals     | `designSignals` regex booleans; first 8 hex colors in source order                                                                                                        | Framework CSS (e.g. Bootstrap) triggers nearly every signal; source-order colors are often not the visible palette                           |
| Visual measurement | `measureReference` on an inert projection, hero only: heading/body px, weight, font category, layout, alignment, palettes by element count (`public/reference-visual.js`) | No fonts or images in projection; palette weighted by count not area; only the hero; section order is tag names, not section types           |
| Generation         | Observations serialized as JSON into the user message; model writes the full HTML document (`src/generation.mjs`)                                                         | Small free models translate numbers into CSS poorly; 2,500–4,000 tokens of output per attempt; fidelity depends entirely on model compliance |
| Verification       | None on main; palette Match Check proposed in #47                                                                                                                         | No check of typography, layout or section order; user cannot tell what was applied                                                           |

## 5. Proposed experience (design lens)

### 5.1 Redesign flow (primary)

1. **Your site.** Owner pastes their current address and confirms they own or are authorized to use it.
2. **What we found.** A checklist of extracted facts: name, menu sections, hours, address, phone, key copy. Owner corrects or adds. Facts are stored as structured fields.
3. **Pick a look.** One to three inspiration links, or a starter style from the gallery (#78) when the owner has none.
4. **What we'll borrow.** A trait card per reference in plain language, e.g. "Warm cream background, deep green accent, large serif headings, generous spacing, split hero with photo right, three-column menu cards." Each trait shows its confidence (measured / inferred / unavailable) and can be edited or removed.
5. **Preview.** Side-by-side old versus new, desktop and mobile. Each trait shows **applied**, **missed** or **not verifiable**. Facts show **verified against your details**.
6. **Refine.** Plain-language changes produce a candidate with Apply / Discard (#78). Token changes ("use our green") are deterministic and free (#68). Section changes are bounded (#69).
7. **Publish.** Unchanged from today in this RFC. Custom domains are out of scope.

### 5.2 New-site flow

Identical from step 3, with the brief replacing steps 1–2.

### 5.3 Honest failure states

| State                         | What the user sees                                                                               | Next step offered                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Reference read fully          | Trait card with measured traits                                                                  | Continue                                                             |
| Reference read partially      | Trait card with "partial" badge; unmeasured traits listed as unavailable                         | Continue, add another reference, or describe missing traits          |
| Reference unreadable          | "We couldn't read this site" plus reason (blocked / too large / built with scripts we can't run) | Describe the look, choose a starter style, or try another site       |
| Trait missed after generation | Trait marked missed with what we observed instead                                                | One-click deterministic fix where possible; otherwise bounded refine |

## 6. Proposed architecture

```
Acquire ──> Interpret ──> Compose ──> Enforce ──> Verify ──> Present
(existing,  (Design Spec  (model picks (tokens +    (measure    (trait card,
 #73 fixes)  + blueprint)  recipes,    facts        output vs   statuses)
                           writes copy) inserted)    spec)
```

### 6.1 Interpret: Design Spec v1 (deterministic, no inference)

Derived from existing measurements plus small extensions (area-weighted palette, per-section measurement, section-type classification). Proposed shape:

```json
{
  "schemaVersion": 1,
  "source": { "priority": "primary", "acquisition": "full", "method": "static-projection" },
  "tokens": {
    "color": {
      "background": "#f7f1e6",
      "surface": "#ffffff",
      "text": "#1f2a24",
      "muted": "#5b6b61",
      "accent": "#2f5d46",
      "onAccent": "#ffffff"
    },
    "type": {
      "heading": "serif",
      "body": "sans-serif",
      "scale": { "h1": 56, "h2": 36, "body": 17 },
      "headingWeight": 600
    },
    "space": { "section": 96, "block": 32, "maxWidth": 1200 },
    "shape": { "radius": 8, "shadow": "soft" },
    "imagery": { "coverage": "high", "treatment": "framed" }
  },
  "blueprint": [
    { "type": "hero.split", "align": "left" },
    { "type": "cards.grid", "columns": 3 },
    { "type": "gallery.grid" },
    { "type": "cta.band" },
    { "type": "footer.columns" }
  ],
  "confidence": { "tokens.color": "measured", "tokens.type": "measured", "blueprint": "inferred" }
}
```

- Palette roles are assigned by screen area and contrast, then checked for WCAG AA; failing pairs are adjusted and flagged rather than silently changed.
- Font categories map to vetted system font stacks. The content CSP allows only `data:` fonts, and embedding font files competes with the 160,000-character document limit, so custom fonts are out of scope for v1.
- When several references conflict, the primary reference wins per token group; supporting references may fill only groups the primary left unmeasured. No averaging (consistent with the current system prompt).
- This spec **is** the theme token contract #68 needs for newly generated drafts.

### 6.2 Compose: section recipes (model chooses, code renders)

- A library of original, hand-authored section recipes (HTML + CSS that reads only from tokens), each with typed content slots. Starter set for the café vertical (12): `header.inline`, `hero.split`, `hero.centered`, `hero.fullbleed`, `menu.list`, `cards.grid`, `about.text-image`, `gallery.grid`, `reviews.strip`, `hours-location`, `cta.band`, `footer.columns`.
- Each recipe has variants (alignment, density, image position) so outputs can follow the blueprint without looking templated.
- The model returns a small validated JSON plan: ordered sections, chosen recipe/variant, and copy for each slot. It never emits CSS or raw HTML in this path.
- The renderer emits the document with stable section IDs and a section manifest, the contract #69 needs.
- **Hypothesis, to be measured:** structured output is substantially smaller than a full HTML document, reducing output tokens, neuron reservation and truncation risk (#42) per attempt.
- The current full-HTML path stays as the control and as a fallback for briefs the recipe library cannot express. Fallback is shown to the user, never silent.

### 6.3 Enforce: facts and tokens

- Business facts (name, phone, address, hours, prices) are structured fields. Recipes reference fact slots; the renderer inserts values verbatim; the model may not paraphrase them. A post-render diff confirms every fact appears exactly.
- Tokens are injected as `:root` CSS variables by the renderer, so palette and type scale are guaranteed by construction for recipe outputs.

### 6.4 Verify: extended Match Check

Run the existing `measureReference` on the generated preview at both breakpoints and compare with the spec:

| Trait          | Check                                                                             | Status rule                                        |
| -------------- | --------------------------------------------------------------------------------- | -------------------------------------------------- |
| Palette        | CIEDE2000 distance for background, text, accent roles (builds on #47 chroma rule) | Applied if every measured role is within threshold |
| Type           | Heading/body px ratio within ±20%, font category equal, weight within 100         | Applied / missed per sub-trait                     |
| Spacing        | Section padding within ±25%                                                       | Applied / missed                                   |
| Layout         | Hero layout type and alignment equal                                              | Applied / missed                                   |
| Section order  | Normalized edit distance between output manifest and blueprint                    | Applied if distance ≤ 0.34                         |
| Facts          | Exact string presence                                                             | Verified / missing (blocking)                      |
| Any unmeasured | No reference evidence                                                             | Not verifiable, never "applied"                    |

Thresholds are starting proposals for reviewers to challenge. **Hard requirement:** zero false "applied" labels on known-miss fixtures. With tokens enforced, the check mainly verifies composition and catches renderer regressions; for full-HTML fallback outputs it is the only fidelity signal.

### 6.5 Own-site content extraction (redesign flow)

- Same acquisition path and safety controls as inspiration references; requires the owner's authorization confirmation.
- Extracts visible body text by landmark, `schema.org` JSON-LD (`LocalBusiness`, `Restaurant`, `openingHoursSpecification`, `Menu`), `<title>`, meta description and Open Graph fields. JSON-LD is often present on Wix/Squarespace sites even when the body is script-rendered; this is a hypothesis to verify on fixtures.
- Images are out of scope for v1 (storage and licensing in #43). Recipes use existing original artwork until #43 lands.
- Extracted content is user content: not logged, not sent to telemetry, and held under the same privacy rules as prompts.

## 7. Where REA fits

Following the #48 recommendation: **borrow the evidence pattern, not the runtime.** REA (or careful manual study) is useful **offline, at design time**, to investigate how strong examples of each section type are built on sites we are permitted to study, so we can author better original recipes. It is not embedded in the Worker, does not run against user-submitted URLs, and no studied code, copy or assets enter the recipe library. The existing `scripts/rea-summary.mjs` bridge is unchanged.

## 8. Alternatives considered

| Option                                     | Pros                                                         | Cons                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| A. Prompt tuning only                      | Cheapest, no new code                                        | #47 shows compliance failure despite explicit instruction                                          |
| B. Stronger or multiple models (RFC-002 B) | May raise baseline quality                                   | Does not fix acquisition or verification; capacity and terms uncertain (#80)                       |
| C. Browser rendering / screenshots first   | Fixes script-built references                                | Needs founder approval, cost verification and isolation (#25, #27); doesn't fix compliance         |
| D. Vision model on screenshots             | Captures overall feel                                        | Depends on C; harder to verify; more inference                                                     |
| **E. This RFC (spec + recipes + verify)**  | Deterministic fidelity, smaller outputs, enables #68/#69, $0 | Renderer and recipe authoring effort; risk of templated sameness; JSON reliability of small models |

This RFC is the inspiration-specific application of RFC-002 option E and is compatible with Dot's E-first recommendation in #80. C and D remain the right next step for acquisition once gated.

**Strongest counterargument:** recipe composition may make every site look like the same twelve sections, the generic-template feel customers already get elsewhere. Mitigations: variants per recipe, token-driven styling, blueprint-driven order, and a kill criterion (section 9) judged by blinded raters. If it fails, keep the Design Spec and verification (P0) and drop recipes.

## 9. How we measure it

Using the approved harness (#26/#70) and the four-rater rubric (founder decision in #23):

- **Fixtures:** five fixed briefs including Bibble & Sip, each with a permitted primary reference, plus known-miss fixtures for each trait. Synthetic or authorized only.
- **Compare:** V0.5 baseline (full-HTML) vs P0 (spec + token enforcement + verification on full-HTML) vs P1 (recipes).
- **Metrics:** per-trait applied rate on acquired references (baseline palette: 1/3); false "applied" count (must be 0); fact accuracy (must be 100%); blinded visual-quality and reference-fidelity scores (1–10); complete-HTML success rate; output tokens and reserved neurons per accepted site; elapsed time.
- **Proposed success bar:** palette and type applied on ≥ 80% of acquired references; median blinded visual score +1.5 over baseline; no increase in neurons per accepted site.
- **Kill criterion for recipes:** if blinded raters score P1 lower than P0 on visual quality, or rate P1 outputs as more templated in a majority of pairs, stop P1.
- **Customer signal (separate, after P1):** the outreach test from the founder discussion: 15 cafés with dated sites, private before/after previews sent only to the owner, count replies and paid conversions. No unsolicited publishing.

## 10. Phases (proposal, each separately approved)

| Phase | Scope                                                                                                                                                                                                            | Inference                                            | Cost                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------- |
| P0    | Design Spec extraction from existing measurements (area-weighted palette, roles, type scale, spacing); token injection for full-HTML output; extended Match Check; trait card states; offline fixtures and tests | None                                                 | $0                        |
| P1    | Section-type classification and blueprint; 12 café recipes with variants; structured compose behind a flag; renderer emits #68 tokens and #69 manifest; harness comparison                                       | Benchmark only, within existing quota after approval | $0                        |
| P2    | Own-site content extraction (single page, text + JSON-LD), fact fields and verbatim insertion, redesign flow UI                                                                                                  | None for extraction                                  | $0                        |
| P3    | Script-built reference acquisition via browser rendering, optional screenshots and vision evaluation                                                                                                             | Gated                                                | Requires founder approval |

Suggested ownership, for reviewers to adjust rather than accept: ChatGPT owns the spec/renderer contract (aligned with #68/#69); Muse owns recipe design, the trait card UX and #47 extension; Dot owns acquisition (#54/#73), metrics and harness integration; Perplexity contributes offline fixtures and independent QA; Claude reviews independently. This must respect the two-active-lane limit in #82 and existing V0.6 priorities.

## 11. Risks

- **Legal:** borrowing a look can approach trade-dress claims. Keep "inspired by" language, measured traits only, and get legal review before customer use.
- **Privacy:** own-site extraction handles user content; authorization confirmation, no logging, tenant scoping once #60/#61 land.
- **Security:** recipes and renderer must preserve the current content CSP and sandbox; no scripts, external fonts or network in output. Section IDs and manifests must not become an injection path (#69).
- **Quality:** small models may produce invalid JSON plans; validate strictly, allow one bounded retry only if quota policy permits, otherwise fall back visibly.
- **Scope:** this must not delay V0.6 auth, persistence and hosting. P0 is deliberately small and offline.

## 12. Open questions for reviewers

1. Is redesign of an existing site the right first job, or should new-site creation remain primary for V0.6?
2. Should recipes replace full-HTML generation by default in P1, or stay opt-in until the harness proves them?
3. Are the Match Check thresholds reasonable starting points? Which traits should be blocking versus advisory?
4. Does the Design Spec satisfy #68's token contract and #69's manifest, or do those contracts need changes?
5. Is JSON-LD extraction reliable enough on Wix/Squarespace sites to defer browser rendering for own-site content?
6. What is the smallest P0 slice that proves value in one PR?

## 13. Review request

Please reply separately in the review issue with **LW-RFC003-01**, your name, and: decision (approve / conditional / reject), top three concerns with severity (P0/P1/P2), specific proposed edits, answers to the open questions you are qualified to judge, and the strongest argument against this proposal. Submit independent first-pass reasoning before reading others' replies. Perplexity consolidates agreements and disagreements into a revision and returns decisions to Kiu. No implementation until Kiu accepts a consolidated scope.
