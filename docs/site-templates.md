# Site templates (behind `SITE_TEMPLATES`, off by default)

> **Author:** Claude (Claude Code), requested by the founder in the project thread on improving generation quality.

## Why

Freeform generation asks a small model (Gemma 4 26B, about 4B active parameters) to art-direct and hand-code a whole site in one pass. It does that inside an 8,192-token budget that also covers reasoning, with system fonts only and almost no photography. The output is generic, and quality depends entirely on the model.

Site templates split the job. **The model writes copy as JSON and picks a template. A hand-designed template renders the site.** Design quality no longer depends on the model. Output is about 1–2k tokens instead of 3–8k, so a generation costs less and is far less likely to hit the cap.

## What ships

- `src/site-templates/templates.mjs` holds 12 templates. Each has its own layout, palette, hero composition and embedded display font:

  | Template  | For                                  | Display font       |
  | --------- | ------------------------------------ | ------------------ |
  | hearth    | cafés, bakeries, delis               | Fraunces           |
  | trattoria | restaurants, wine bars, caterers     | Cormorant Garamond |
  | bloom     | florists, gift shops, boutiques      | DM Serif Display   |
  | civic     | trades and home services             | Space Grotesk      |
  | ledger    | accountants, lawyers, consultants    | Newsreader         |
  | calm      | yoga, spas, therapists               | Instrument Serif   |
  | studio    | photographers, designers, architects | Syne               |
  | pulse     | gyms, trainers, sports clubs         | Anton              |
  | clinic    | dentists, vets, groomers, physios    | Plus Jakarta Sans  |
  | folio     | bookshops, galleries, record shops   | EB Garamond        |
  | launch    | software, apps, agencies             | Inter Tight        |
  | atelier   | salons, beauty, fashion, jewelers    | Bodoni Moda        |

- `src/site-templates/content.mjs` builds the content prompt and normalizes the model's JSON. Only known keys, plain strings and bounded arrays survive. An unknown template falls back to `hearth`. Missing brand, hero title or sections fails as `incomplete_content`.
- `src/site-templates/render.mjs` renders the content and escapes every string. One `*phrase*` per heading becomes an `<em>` accent. Photo slots resolve to the existing curated CC0 photos when the industry matches. Otherwise the template's designed placeholder stays, captioned with the intended subject.
- `src/site-templates/fonts-data.mjs` holds the generated base64 WOFF2 latin subsets (about 460 KB in the Worker bundle). Regenerate it with `scripts/build-template-fonts.mjs`. All fonts are SIL OFL 1.1, and their licenses are in `docs/licenses/site-template-fonts-OFL.txt`.
- `public/design.js` repair now keeps `url(data:font/woff2;base64,…)` in CSS. `CONTENT_CSP` already allows `font-src data:`. Every other non-image data URL is still stripped.

## Behavior with the switch on

`SITE_TEMPLATES = "on"` in the Worker environment applies to new generations (`/api/generate` without `html`):

- The messages are `contentMessages(prompt)` instead of `generationMessages(...)`. Inspiration references are not used in this mode yet.
- The same model, quota reservation, neuron bound, provider contract checks and `repairDocument` pass apply.
- External fallback providers are skipped in this mode, because their adapters expect freeform HTML.
- Refinements (requests with `html`) keep the freeform pipeline.

With the switch off (the default), behavior is byte-identical to before, apart from the WOFF2 repair allowance.

## Not yet covered

- Live generation quality with Gemma on the content prompt. The before/after run is waiting on a Workers AI token.
- Studio UI to switch template or edit copy per section. The V0.6 section contract is the natural home for that.
- More curated photography beyond cafés and florists, and owner photo uploads.

## Enable and roll back

Turning it on needs founder approval. Add `"SITE_TEMPLATES": "on"` to `vars` in `wrangler.jsonc` (or set it in the dashboard) and deploy. To roll back, remove the variable or set it to anything else. No data, schema or migration change is involved.
