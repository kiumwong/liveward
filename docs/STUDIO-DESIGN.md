# Liveward Studio design standard

Kiu approved Studio V8 on December 28, 2026. Use it for every new customer-facing feature, revision, bug fix and review, including work already underway. [Approval record](https://github.com/kiumwong/liveward/issues/69#issuecomment-8163609686) · [Download the approved prototype](design/studio-v8.zip)

Download the ZIP, extract `Liveward-Studio-Approved-v8.html` and open it locally. Keep this snapshot unchanged. For visual decisions V8 supersedes older prototypes, screenshots and issue instructions. Retain functional requirements for states V8 does not illustrate. Reuse the closest V8 pattern and document any new pattern or proposed deviation for Kiu’s approval.

## Fixed design decisions

- Match the exact font stack, type scale, weight, line height, letter spacing, capitalization, alignment, wrapping rules and content hierarchy. Preserve all approved product copy, including the homepage wording below.
- Preserve the Liveward mark and wordmark, colors, widths, gutters, spacing, borders, radii, button dimensions, icon placement and image frame geometry. Use the same header, navigation and footer on every Studio route.
- Preserve responsive behavior, interaction order, labels, focus and feedback. Compare like states at the same viewport width. Respect user zoom, keyboard navigation, readable contrast and accessible names.
- Use the actual V8 CSS and computed styles for each component. These reference values are in CSS pixels. Responsive values change with viewport width.

### Reference measurements

- Base text uses `-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif` at 15px with 1.5 line height. The application uses ink `#1c352c`, green `#194f40` and paper `#f6f8f5`.
- The shared content rail has a maximum width of 1216px. Gutters use `clamp(16px, 4vw, 48px)`. At 760px and below use 16px gutters. The standard section gap changes from 24px to 18px and card radius from 16px to 13px.
- Ordinary page headings use weight 650, `clamp(28px, 3vw, 36px)`, line height 1.15 and tracking −1.3px. They use 28px on mobile. Preserve component-specific exceptions.
- The Create eyebrow reads **FROM IDEA TO LIVE** in system-ui, 700, 12px, 1.4 line height and 0.16em tracking. The centered heading reads **What do you want to bring to life?** at `clamp(32px, 4.3vw, 56px)`, line height 1.1 and tracking −0.045em. Its supporting copy reads **Describe your idea. We will help you turn it into an application.** at `clamp(16px, 1.5vw, 18px)`.

## Creative freedom

Choose the subject, scene, composition and mood of placeholder images. A bakery mockup can show a café counter or fresh bread. Preserve the image slot, aspect ratio, fit, focal behavior, responsive crop and text legibility. Use owned or appropriately licensed assets and meaningful alt text, or empty alt text for decorative imagery. Never substitute brand assets, real customer content or approved UI copy. A different image within these constraints needs no design exception.

These rules govern Studio, including the editor controls. Users can style their own websites. The sample café’s type and imagery do not constrain generated sites.

## Review the journey

1. Check Create, Inspiration, Editor and Publish under one header. Verify the account menu, return after sign-in, My websites, usage display and footer. Keep prototype controls out of customer screens.
2. Check template choices, website analysis and clickable feature library previews. Preserve selections when returning to the brief.
3. Select a section, heading, button or photo. Compare desktop inspector and mobile sheet, preview the scoped change, then exercise Apply, Cancel and Undo. Check photo framing separately for both layouts.
4. Verify the publish confirmation, actual domain, Open site, Copy link, update and unpublish states when supported. Keep the prior published version available until a successful update.
5. Link the relevant screen and desktop/mobile comparisons in the PR. Include widths and changed states, and check long text and alternate imagery. Record any mismatch and its resolution. Use synthetic data only.

The prototype illustrates intended interactions. Simulated AI, sign-in, analysis, persistence and publishing do not establish production capability. Keep existing feature flags, eligibility, data protection, independent review, CI and release approvals in force.

Approved HTML SHA-256 is `448406a8bfb5f1ff708375c4fbcb7d87177bf8ab8fa27d2cd3ab1bb8f0ef159b`.
