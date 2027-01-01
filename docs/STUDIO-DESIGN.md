# Liveward Studio design standard

**Current approved reference — December 31, 2026.** Kiu approved the updated interactive Studio V8 workflow and instructed every owner to start using the latest prototype. [Approval and owner matrix](https://github.com/kiumwong/liveward/issues/58#issuecomment-8272373949) · [Founder kickoff instruction](https://github.com/kiumwong/liveward/issues/58#issuecomment-8273270064) · [Download the current Direct prototype ZIP](design/studio-v8-direct-approved.zip).

Extract `Liveward-V8-Editor-Direct.html` and open locally in Chrome or Safari. The file opens Editor directly for inspection; Create is the approved application home and logo destination. My Websites and avatar are global; Inspiration, Editor and Publish are contextual, not permanent navigation. Match the actual approved HTML, computed styles and interaction states in desktop and mobile browser views. Sample data, balances, AI, authentication, persistence and publishing in the prototype are simulations, not implemented production features.

**Historical only — DO NOT IMPLEMENT FROM THIS:** the [December 28 prototype ZIP](design/studio-v8.zip), containing `Liveward-Studio-Approved-v8.html`, has been superseded for visual and interaction decisions. Preserve it unchanged for provenance. Earlier screenshots and textual measurements are historical wherever they conflict with the current Direct file. Retain non-conflicting functional, accessibility and release requirements; proposed deviations require Kiu’s approval.

## Fixed design decisions

- Match the exact font stack, type scale, weight, line height, letter spacing, capitalization, alignment, wrapping rules and content hierarchy. Preserve approved product copy in the current Direct reference.
- Preserve the Liveward mark and wordmark, colors, widths, gutters, spacing, borders, radii, button dimensions, icon placement and image frame geometry. Use the same header, navigation and footer on every Studio route.
- Preserve responsive behavior, interaction order, labels, focus and feedback. Compare like states at the same viewport width. Respect user zoom, keyboard navigation, readable contrast and accessible names.
- Use the actual V8 CSS and computed styles for each component. These reference values are in CSS pixels. Responsive values change with viewport width.

### Reference measurements

Use the actual current Direct prototype for typography, spacing, color, layout, component geometry and responsive breakpoints. Compare matching states at 1440px and 390px; check intermediate widths, long content, keyboard access and visible controls. Do not use old reference measurements as an override.

## Creative freedom

Choose the subject, scene, composition and mood of placeholder images. A bakery mockup can show a café counter or fresh bread. Preserve the image slot, aspect ratio, fit, focal behavior, responsive crop and text legibility. Use owned or appropriately licensed assets and meaningful alt text, or empty alt text for decorative imagery. Never substitute brand assets, real customer content or approved UI copy. A different image within these constraints needs no design exception.

These rules govern Studio, including the editor controls. Users can style their own websites. The sample café’s type and imagery do not constrain generated sites.

## Review the journey

1. Check Create, contextual Inspiration, selected-website Editor and Review & publish using the simplified approved navigation. Verify the account menu, return after sign-in, My websites, usage display and footer. Keep prototype controls out of customer screens.
2. Check template choices, website analysis and clickable feature library previews. Preserve selections when returning to the brief.
3. Select a section, heading, button or photo. Compare desktop inspector and mobile sheet, preview the scoped change, then exercise Apply, Cancel and Undo. Check photo framing separately for both layouts.
4. Verify the publish confirmation, actual domain, Open site, Copy link, update and unpublish states when supported. Keep the prior published version available until a successful update.
5. Link the relevant screen and desktop/mobile comparisons in the PR. Include widths and changed states, and check long text and alternate imagery. Record any mismatch and its resolution. Use synthetic data only.

The prototype illustrates intended interactions. Simulated AI, sign-in, analysis, persistence and publishing do not establish production capability. Keep existing feature flags, eligibility, data protection, independent review, CI and release approvals in force.

Current approved Direct HTML SHA-256 is `93a1536225c37a18eeea00546280cab2de66ac9d1c0c54ad1fd1ed8333997c80` (773,304 bytes). Current downloadable ZIP SHA-256 is `564d3f5a88e0d6e8c8cc5f572b3f7872ea34f71a2fbf9a05a22395c62f7b1926`. Historical December 28 HTML SHA-256 is `448406a8bfb5f1ff708375c4fbcb7d87177bf8ab8fa27d2cd3ab1bb8f0ef159b`.
