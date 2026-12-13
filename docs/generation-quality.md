# Generation quality: structured brief, embedded heading fonts, photo hints

> **Author:** Claude (Claude Code), requested by the founder to improve generated site quality while keeping the freeform pipeline and the 12 starters.

## What changed

- **Brief (`public/design.js` `DESIGN_BRIEF`).** The single paragraph of adjectives is now seven numbered blocks with concrete specifications: page structure, a design system (CSS variables, container width, section padding, a type scale with exact `clamp()` values, accent use), layout patterns, copy rules, images and technical rules. Small models follow explicit numbers far better than adjectives. The token target for reasoning models moves from 2,500–4,000 to 3,000–4,500 tokens of HTML.
- **Embedded heading fonts (`src/fonts/`).** The brief offers a menu of 12 OFL display fonts. When the generated CSS names one in `font-family`, generation embeds it as a WOFF2 `data:` URI in a `<style data-liveward-fonts>` block, after repair and only if the document stays under 160,000 characters. At most two families are embedded. `CONTENT_CSP` already allows `font-src data:`, and repair now keeps `data:font/woff2` URLs (other data URLs are still stripped). Refinement strips the block on the server before the 48,000-character check, so the model never sees font data. Generation then re-injects it.
- **Photo hints.** When the prompt names an industry that has curated photos (cafés and bakeries, florists), the brief lists the exact `data-slot` and `data-subject` pairs that will resolve. That way the photos actually appear instead of failing the strict subject match.
- **Starter prompts (`public/app.js`).** Each of the 12 starters now names a palette, a heading font from the menu, the hero and its button, and the sections, in a consistent shape. The inquiry forms they used to ask for are gone, because forms are stripped.

## Cost

Input grows by about 2.3k tokens per generation (the brief and font menu), which adds about 30 neurons to the worst-case bound for Gemma. Output caps are unchanged.

## Not yet verified

There has been no live Gemma run with the new brief. That needs a Workers AI token in the development environment, or a founder test in Studio after review. Photos for the other ten starter industries are blocked on the Openverse daily rate limit and will follow in a separate change.

## Rollback

Revert this PR. There is no data, schema, binding or migration change.
