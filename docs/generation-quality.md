# Generation quality: structured brief, embedded heading fonts, photo hints

> **Release alignment (December 22, 2026):** This records an earlier generation-quality change set; current quality claims require candidate-specific evaluation. See [release status](RELEASE-STATUS.md).

> **Author:** Claude (Claude Code), requested by the founder to improve generated site quality while keeping the freeform pipeline and the 12 starters.

## What changed

- **Brief (`public/design.js` `DESIGN_BRIEF`).** The single paragraph of adjectives is now seven numbered blocks with concrete specifications: page structure, a design system (CSS variables, container width, section padding, a type scale with exact `clamp()` values, accent use), layout patterns, copy rules, images and technical rules. Small models follow explicit numbers far better than adjectives. The token target for reasoning models moves from 2,500–4,000 to 3,000–4,500 tokens of HTML.
- **No invented business facts.** The copy rules forbid inventing prices, rates, fees, opening hours, addresses or service areas: the model uses only what the user gave, or a clearly marked placeholder such as "Price on request" or "Add your opening hours". Missing contact details are written as "Phone: add yours" or "Email: add yours", never a realistic-looking number. Every starter repeats the placeholder rule.
- **Invented-detail safety net.** The 4-attempt check on `2a218e8` still found one invented postcode address and one invented order cut-off time, and footers carried stale copyright years. `src/facts.mjs` runs on model output in `generateText` only, never on a page the user edited and publishes. It reads visible text only, so tags, attributes, styles, scripts and comments are untouched. It keeps anything that also appears in the user's own messages, and it makes these replacements:
- **Placeholder rules, per entry (Dec 15 review).** The safety net checks each schedule entry (a day and time pair, a range, or a claim such as "open seven days") against the user's own text, matching day and time as pairs ("Monday 9am; Tuesday 5pm" does not allow "Monday 5pm"), never pairing across sentences, and never letting a closed day become an opening. Supported entries are kept; unsupported ones become "Hours: add yours", and adjacent ones collapse into one. A delivery sentence is kept only if the user offered delivery ("no delivery" and "pickup only" count as not offered) and every speed or term in it (same-day, next-day, shipping, free, express) was also given. Otherwise it becomes "Delivery: add your details". A phone number or email the user never gave becomes "Phone: add yours" or "Email: add yours", and a `tel:` or `mailto:` link to it is neutralised. Day words in ordinary copy ("Sunday brunch") and prose such as "We bake daily" are left alone.
  - A text run with a postcode, ZIP code, numbered street address or suite number the user never gave becomes "Address: add yours".
  - A run with two or more invented times (opening hours) becomes "Hours: add yours".
  - A single invented time becomes "(add time)".
  - A copyright year older than the current year is updated.
  - The generation report counts each kind (`quality.facts`).
  - The brief also forbids invented cut-off times, suite numbers and ZIP codes, and asks for a copyright line without a year.
  - On the 23 saved benchmark pages it replaced 29 invented addresses, invented hours on 14 pages and 19 stale years, with no changes to ordinary copy.
  - Limitation: it is pattern-based. An invented address with no number, postcode or suite (for example "Floral District") is not caught.
- **Embedded heading fonts (`src/fonts/`).** The brief offers a menu of 12 OFL display fonts. When the generated CSS names one (in `font-family`, the `font` shorthand or a custom property such as `--heading`), generation embeds it as a WOFF2 `data:` URI in a `<style data-liveward-fonts>` block, after repair and only if the document stays under 160,000 characters. At most two families are embedded, in the order they first appear. Each embedded family carries a CSS comment with its copyright notice and the SIL OFL 1.1 URL, as the license asks. Repair keeps a `data:font/woff2` URL only up to 64,000 characters (our largest font is about 36,000), so a model cannot smuggle a large payload through it. `CONTENT_CSP` already allows `font-src data:`, and repair now keeps `data:font/woff2` URLs (other data URLs are still stripped). Refinement strips the block on the server before the 48,000-character check, so the model never sees font data. Generation then re-injects it.
- **Photo hints.** When the prompt names an industry that has curated photos (cafés and bakeries, florists), the brief lists the exact `data-slot` and `data-subject` pairs that will resolve. That way the photos actually appear instead of failing the strict subject match. It also gives the words for a descriptive alt: the matcher ignores word order and connector words, so "Croissant and coffee on a wooden counter" passes and stays accessible.
- **Starter prompts (`public/app.js`).** Each of the 12 starters now names a palette, a heading font from the menu, the hero and its button, and the sections, in a consistent shape. The inquiry forms they used to ask for are gone, because forms are stripped.

## Cost

Input grows by about 2.3k tokens per generation (the brief and font menu), which adds about 30 neurons to the worst-case bound for Gemma. Output caps are unchanged.

## Limitations

- The embedded fonts are the Latin subsets. Headings in other scripts, or with Latin Extended letters, fall back per character to the named fallback font (Georgia or the system sans-serif). That is readable but can mix two typefaces in one heading.
- Font stripping applies to refinement input on `/api/generate`, the only route that sends existing HTML to a model. `/api/publish` repairs the document and keeps the fonts, which is intended.
- The invented-detail net covers visible text only and is deterministic. It does not catch an invented price ("Sourdough $9.99") or an invented area name without a number or postcode ("the Floral District"); those rely on the brief's copy rule. It also leaves attributes and meta tags (such as a meta description) alone. A named follow-up is needed if meta copy or prices matter for launch.

## Not yet verified

Quality with Gemma is measured with the benchmark runner (`docs/benchmark-runner.md`); results are reported on the PR, not here. Photos for the other ten starter industries are blocked on the Openverse daily rate limit and will follow in a separate change.

## Rollback

Revert this PR. There is no data, schema, binding or migration change.
