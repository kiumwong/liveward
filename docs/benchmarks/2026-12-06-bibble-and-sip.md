# Subjective user benchmark — Bibble and Sip

- Recorded: December 6, 2026
- Evaluator: founder (Kiu Ming Wong)
- Status: four founder-reported published outputs; subjective evaluation pending
- Purpose: compare real-world website design and user experience across models using the same brief and available inspiration.

This is a founder-supplied qualitative product benchmark, separate from the [controlled V0.5.1 engineering benchmark](../V0.5.1-benchmark.md). The founder explicitly requested recording this brief and the already-published result links in the repository. No raw generated HTML, screenshots, credentials or controlled-benchmark artifacts are committed. This is not a claim of affiliation with the referenced businesses.

## Test inputs

**Project Name:** Bibble and Sip

**What do you want to create?** (Verbatim founder brief)

> Create a premium Japanese-inspired café and bakery website based in New York City. The store is called Bibble and Sip and this is their website for reference: https://www.bibbleandsip.com/. Use sophisticated editorial typography, warm cream and matcha green colors, generous whitespace, an asymmetric hero, signature pastries, a curated menu, brand story, opening hours and location. Avoid generic AI website templates, excessive gradients and repetitive card layouts. Ensure all images render, navigation works and the website is fully responsive.

**Website Inspiration**

- Primary: [Lady M](https://www.ladym.com/) · Browser layout measured
- Secondary: [Bibble and Sip](https://www.bibbleandsip.com/) · Could not add

Observed Studio error (verbatim):

> Could not add https://www.bibbleandsip.com/: This page is too large for inspiration analysis. Try a smaller page.

Observed Studio guidance (verbatim):

> Use any publicly accessible HTTPS website. Liveward measures an isolated static layout at desktop and mobile sizes when available. JavaScript-only pages, remote media and fonts may have limited results.

Interpretation: Lady M was successfully added as the primary visual inspiration; Bibble and Sip was named in the brief, but its reference analysis failed. Do not credit the outputs with measured Bibble and Sip reference evidence. The precise serving build, per-run evidence passed to the model, model IDs/settings, timestamps, costs, latency and unsuccessful attempts were not supplied.

## Results (with reference)

1. **GLM 4.7 Flash:** [Published result](https://liveward.liveward-studio.workers.dev/s/9b0dde52-624b-4bbb-9a4d-11f3cdd229c6)
2. **Gemma 4 26B:** [Published result](https://liveward.liveward-studio.workers.dev/s/6ffba044-5744-49a3-8468-efa128a74ad4)
3. **Qwen 2.5 Coder:** [Published result](https://liveward.liveward-studio.workers.dev/s/85d56f16-f9b9-4e4c-980d-eb5814040cb5)
4. **GPT OSS 120B:** [Published result](https://liveward.liveward-studio.workers.dev/s/a25eea67-1097-4d57-870c-1db882a551f1)

Links and model labels are founder-reported; Muse independently confirmed all four URLs returned HTTP 200 and plausible café content on December 6 (PR #53 review). Model attribution remains founder-reported; deep visual evaluation is pending. The listed order is not a ranking. No unguided results or ratings were supplied.

## Proposed subjective evaluation rubric

Score each dimension from 1 to 10 (1 = poor or missing; 5 = adequate with obvious deficiencies; 10 = excellent). Record concrete observations; leave untested dimensions pending rather than assigning zero or inventing scores.

- Visual design: premium editorial typography, color harmony, spacing and composition, asymmetric hero, distinctiveness versus generic templates.
- Brand and brief adherence: Japanese-inspired NYC café identity, signature pastries, curated menu, story, hours and location; flag invented business information.
- Reference alignment: Lady M-inspired visual language and hierarchy without copying content or assets; assess Bibble and Sip brand alignment separately from measured reference fidelity.
- Imagery: relevance, realism, quality, consistency and whether images render; flag placeholder/cartoon-like visuals and unverified provenance.
- Functional experience: navigation and links, readable content, mobile responsiveness and absence of horizontal overflow or broken assets.

Suggested review viewports: desktop 1440 × 900 and mobile 390 × 844 CSS pixels. Check the same viewports and interactions for every output. Human aesthetic scoring is subjective; functional observations should be reported separately from taste. A single output per model, known model identities and incomplete reference acquisition limit generalization. This is not a controlled model leaderboard or release gate.

## Founder scorecard

All five dimension scores, overall preference and qualitative notes are pending for each of the four outputs. Preserve the founder's actual judgments when supplied. No winner has been selected.

## Follow-up

- Product/design: independently assess the four existing published outputs against the brief and proposed rubric; reconcile findings with founder feedback.
- Engineering: investigate the reported page-size limit and propose bounded reference-analysis improvements without relaxing security or cost controls. Track alongside the existing reference reliability work.
- Compare findings with the controlled engineering benchmark, but do not combine denominators, substitute these results for controlled runs, or infer model-level reliability from four successful links.
- No new generation, publishing, unpublishing, deployment or spending is authorized by this record.
