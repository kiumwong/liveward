# Liveward brand identity — founder approved December 6, 2026

The founder selected **Option B, the geometric brand mark**, as the final Liveward identity. This supersedes the previous LW monogram, boxed LW letters and standalone legacy wordmark as the default branding for new Liveward product surfaces. The decision is authoritative for the design system, not authorization to deploy runtime changes.

## Canonical assets

- [Primary mark](liveward-icon.svg): 36 × 36 viewBox, rounded square radius 10, forest green #214D41, white geometric path, stroke width 2.4 with rounded ends and joins.
- [Horizontal lockup](liveward-lockup.svg): primary mark with lowercase `liveward.` wordmark in forest green, system-ui sans-serif, weight 750. Typography reproduces the selected comparison as closely as system fonts allow; no external font dependency.
- [Inverted mark](liveward-icon-inverted.svg): warm neutral #F5F6F2 tile with forest-green geometry; use on dark/green application surfaces.

The selected path is `M10 9v17h17M17 9v10h10M24 9h3v3`. Do not redraw, distort, rotate or substitute the earlier LW mark. Keep the period in the visual wordmark; use Liveward in prose and accessible names. Do not use these marks as generated customer-website logos.

## Design system usage

Primary brand: #214D41. Light canvas: #F5F6F2. White geometry: #FFFFFF. On dark surfaces use the inverted icon and a light wordmark. Keep clear space around the mark of at least one quarter of its width (proposed implementation rule); use the full lockup in regular headers and account/access screens, mark-only for favicon, compact navigation and app icon. Supply meaningful accessible names for standalone logos; mark decorative SVG as hidden when adjacent wordmark provides the name. Never rely on logo alone for navigation.

The offline prototypes embed the exact canonical mark and data-URI favicon to remain self-contained. The application's brand colors remain independent of the customer's selected website theme. Production implementation must reuse canonical assets, avoid remote image/font requests, verify desktop/mobile headers, favicon, dark/light contrast and accessible names, and pass independent review and CI. Current production is unchanged by this documentation PR.

## Scope and traceability

Founder selection resolves the logo decision in the V0.6 PRD. Apply to #58 design system, #59 onboarding/workspace and #65 release acceptance. Existing V0.5 quality and V0.6 customer-safety gates remain unchanged. No infrastructure, inference, migration or paid resource changes.
