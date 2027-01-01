# Curated photography (issue #43, first slice)

Placeholder subjects can vary. Keep approved Studio image frames and aspect ratios, follow licensing requirements and provide appropriate alternative text. See the [Studio V8 design standard](STUDIO-DESIGN.md).

Real photographs for generated sites, from a small catalog of CC0
photographs bundled locally as optimized WebP data. No network, no
inference, no credentials, no migration. The first slice covers two
industries (dessert/cafe, florist) and four semantic slots (hero +
product-1/2/3).

AI-generated images and user-uploaded images are **not** in this slice.
They follow as separate reviewable slices once safe storage and free
provider quota/rights are verified. Do not claim them released with the
curated slice.

## Photo catalog for every business (Dec 31, 2026)

With `ASSETS_PHOTOS_ENABLED` set to `"true"`, generation uses the 130 Pixabay
photos in `public/photos` (metadata in `public/pixabay-photos.js`) instead of
the bundled set described below.

- The prompt lists the photos by name (`PHOTO_MENU` in `src/generation.mjs`).
  The model writes `<img data-liveward-asset="jars-of-honey" alt="">`.
- `src/curated-preresolve.mjs` embeds that photo, sets the alt text to the
  photo's title and adds the credit. At most four photos per page. A repeat, a
  fifth photo or a failed read is left out. An unknown name takes a photo from
  the same kind of business, or a neutral `general` one.
- Photos and fonts stop at 154,000 characters, so the page can still be edited
  and published under the 160,000 limit.
- Refining sends the photo ids, never the photos. In the Photos panel these
  photos can be removed or replaced with an upload. Swapping one for another
  catalog photo needs a Worker route and isn't available yet; asking for a
  different photo in a refinement works.
- To add photos: look at each one, add it to `scripts/pixabay-picks.json`, then
  run `scripts/add-pixabay-photos.py`. It refuses anything Pixabay doesn't list
  as a photo or marks as AI generated. The title is what the model reads and
  what visitors' screen readers announce, so it must say what the photo shows.

The rest of this page describes the bundled set, used while the switch is off.

## How it works

The generation brief directs the model to emit photographs as
`<img data-slot="hero" data-subject="..." alt="...">` (or
`data-slot="product-1"` etc.) instead of inventing a stock-photo URL.
`repairDocument` (the single choke point for generate, publish and
Studio preview) resolves those slots:

1. The slot's industry is detected from `data-subject` + `alt`, falling
   back to the document text.
2. A deterministic preflight decides which photos fit the 160,000-char
   document cap (see below) and embeds them as
   `data:image/webp;base64,...` with `width`/`height` (no layout shift).
   A model-emitted `src`/`width`/`height`/`srcset` on the slot is removed
   first, so the curated photo is the only source on the tag (a leftover
   `src="https://..."` would otherwise win over the appended data URI).
3. A visible disclosure/credits footer (`data-liveward-credits`) is
   appended, naming every photo used and stating that the licensed
   stock images do not show the business's actual products or
   premises. It carries its own light background and dark text with
   `!important` visibility rules, so a generated page's dark theme or
   footer CSS cannot hide it or make it unreadable. It is replaced,
   not duplicated, on re-runs.
4. A slot whose photo does not fit the budget is **omitted** and recorded
   in the repair report — never silently replaced by an illustration.
   A duplicate slot (the same industry + slot twice) is likewise removed
   and recorded with reason `duplicate slot`. A slot whose declared
   subject names a specific product the photo does not show is likewise
   removed and recorded with reason `subject mismatch` — the resolver
   checks `data-subject` and `alt` **independently** against the photo's
   exact allowlisted subject phrases (in `curated-photos.js`): the full
   phrase must match, not a single word inside a longer claim, so a café
   product-1 labelled "matcha cream puff and cookie" or with
   `data-subject="matcha cream puff"` and `alt="cookie"` never renders
   the cookie photo with that false label, an invented flavor claim such
   as "matcha cake" never renders the cake photo, a non-Latin label
   that cannot be parsed never passes vacuously, and a mixed-script
   claim such as "抹茶 cake" never passes on its Latin fragment — the
   non-Latin words are part of the claim and are not asset-grounded.
   All are omissions, not matches (#43, no false product claims;
   ChatGPT re-reviews PR #51 comments 7474076257 and 7520705973). A
   slot with no declared subject at all matches generically: the
   resolver then uses `Illustrative stock photo: <asset title>` as
   `alt`, and the visible footer carries the same disclosure for every
   curated photo, so no photo is presented as the business's actual
   product or premises. That exact canonical alt is recognized on a later
   resolve only for the same asset, so a generic photo survives the refine
   strip/re-resolve roundtrip; a genuinely changed subject or alt is still
   validated independently. Already-embedded known photos get the same
   slot/subject/alt validation rather than bypassing it. A slot with no matching
   industry is left for the existing illustration fallback, so other
   sites are unchanged.

Explicit illustration mode is preserved: the model can still ask for a
`liveward-asset:*` illustration, and the Studio's "Free original
artwork" dropdown is unchanged. Illustrations are opt-in only, never the
default fallback for a curated slot.

Refining a document that already contains curated photos works: the
Studio strips the photo data URIs back to their slot markers before
sending the refine request (staying under the 48,000-char refinement
input cap), and the Worker re-resolves the slots in the refined
document. The strip removes only the curated `src` and the dimensions
the resolver derived from it; every other attribute (`class`, `id`,
`style`, `loading`, `data-slot`, `data-subject`, `alt`) is preserved,
so the slot re-resolves to the same photo, including a generic match's
canonical illustrative-stock alt. If the model drops a marker,
that photo is lost — a documented limitation, not a silent substitution.

## Catalog (CC0 1.0, all of it)

Every asset is CC0 1.0 with source, creator, license and attribution in
the manifest (`public/curated-photos-data.js`, generated by
`scripts/build-curated-photos.py` from the #43 fixture set). An asset
without a complete provenance record is excluded by the catalog
validator, never used. The originals are not in the repo; the chain is
provenance source URL → re-download → re-run the build script → the
same base64 (PIL WebP encoding is deterministic for the same
input/settings/version).

| Slot                   | Photo                            | Creator         | Source                                                                                    | License                                                       |
| ---------------------- | -------------------------------- | --------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| dessert-cafe hero      | "Croissant Coffee"               | PICSELI         | [StockSnap](https://stocksnap.io/photo/croissant-coffee-QJJJN8RWGX)                       | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| dessert-cafe product-1 | "Homemade cookies"               | freestocks.org  | [Flickr](https://www.flickr.com/photos/135396164@N05/32490802751)                         | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| dessert-cafe product-2 | "cake"                           | anasegota       | [Flickr](https://www.flickr.com/photos/150121377@N03/33934220860)                         | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| dessert-cafe product-3 | "strawberry cupcake"             | ani!            | [Flickr](https://www.flickr.com/photos/53018729@N00/14375924764)                          | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| florist hero           | "Chez Michèle flower shop Vespa" | — (Rawpixel)    | [Rawpixel](https://www.rawpixel.com/image/6113642/photo-image-public-domain-vintage-free) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| florist product-1      | "Rotterdam Shops 14Oct05 - 1"    | roland          | [Flickr](https://www.flickr.com/photos/35034347371@N01/52773891)                          | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| florist product-2      | "Bouquet Flowers"                | Paulina Lohunko | [StockSnap](https://stocksnap.io/photo/bouquet-flowers-I5U0KA81R5)                        | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |

CC0 requires no attribution, but Liveward credits every photo anyway
(the visible footer labels them illustrative stock photos, names the
title, creator or source, and the license, and states that they do not
show the business's actual products or premises).

## Licensing verification (one-time, 2026-12-06)

Per the founder's decision (PR #51 comment 7455742384), each of the 7
bundled photographs was verified **once** against its Openverse API
record — authoritative provider metadata — confirming license `cc0`,
license version `1.0`, creator, foreign landing URL and direct URL all
match the record. CC0 1.0 is a public-domain dedication: commercial
use, modification and redistribution/bundling are permitted without
restriction. No asset needed replacement; all 7 verified. The
verification is recorded per asset in the catalog as `verified` (date)
and `evidenceUrl` (the Openverse record); the catalog validator
requires both, and an asset without them is excluded, never used.

Where the original provider page renders its license, it was also
checked: the Rawpixel page for the florist hero shows "Public Domain"
with a "View CC0 license" link. StockSnap pages render a login form to
a text fetcher (the license is confirmed via the Openverse record;
StockSnap is a CC0-only provider). Flickr direct pages return 403 to a
text fetcher and were not re-fetched — the Openverse record, which
ingests Flickr's own license field, is the evidence for those four.

Evidence URLs (one per asset, also in the catalog record):

| Asset                                                       | Evidence                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| dessert-cafe hero ("Croissant Coffee", PICSELI)             | https://api.openverse.org/v1/images/6e72baa1-752b-4233-b208-bb50f8c55275/ |
| dessert-cafe product-1 ("Homemade cookies", freestocks.org) | https://api.openverse.org/v1/images/e3c2d26d-a96b-43cd-9c5b-d1d93458550b/ |
| dessert-cafe product-2 ("cake", anasegota)                  | https://api.openverse.org/v1/images/bd10e54f-cf59-4fd7-9028-177c4781c3a9/ |
| dessert-cafe product-3 ("strawberry cupcake", ani!)         | https://api.openverse.org/v1/images/8c1afdf3-3763-46bf-8aa5-b699a65951fe/ |
| florist hero ("Chez Michèle flower shop Vespa", Rawpixel)   | https://api.openverse.org/v1/images/b7f5209e-1fee-4ad6-8c51-ea8c5da4f16b/ |
| florist product-1 ("Rotterdam Shops 14Oct05 - 1", roland)   | https://api.openverse.org/v1/images/4be2795f-6061-4208-862c-751f5ef05ed2/ |
| florist product-2 ("Bouquet Flowers", Paulina Lohunko)      | https://api.openverse.org/v1/images/94a46fb0-545a-455e-9311-881a7ad685ad/ |

This is a one-time record per asset, not a live check and not a
per-generation review. Future sourcing uses preapproved
provider-specific rules, machine-readable license metadata where
available, automated eligibility and required attribution, cached
provenance, and automatic fallback to another eligible photo when
unknown or ambiguous; only exceptions and provider onboarding need
human review. A provider allowlist alone is not sufficient — individual
assets can have different rights, and provider terms and asset-level
restrictions still apply. This PR does not build a live provider
integration, and the future automated pipeline is not a release gate
for this slice.

## Byte budget (measured)

Embedding at the Studio's own pipeline settings (1000px / WebP q72)
cannot fit: the dessert hero alone is 78,536 base64 chars (49% of the
cap) and the florist hero is 213,008 chars (more than the whole
document). The slice re-optimizes the derivatives instead: heroes at
800px and 600px, products at 600px, all WebP q60. Measured base64 sizes:

| Asset                         | Variant | Base64 chars |
| ----------------------------- | ------- | ------------ |
| dessert hero                  | 800px   | 38,428       |
| dessert hero                  | 600px   | 23,776       |
| dessert product-1 (cookies)   | 600px   | 27,528       |
| dessert product-2 (cake)      | 600px   | 16,272       |
| dessert product-3 (cupcake)   | 600px   | 11,324       |
| florist hero                  | 800px   | 118,320      |
| florist hero                  | 600px   | 66,608       |
| florist product-1 (Rotterdam) | 600px   | 61,208       |
| florist product-2 (bouquet)   | 600px   | 15,040       |

- **Dessert/cafe, hero + 3 products at the largest variants: 93,644
  chars.** Fits with a 20,000-char document (113,644 total) and even a
  60,000-char document (153,644 total). All four photos are always
  embedded at their largest variant.
- **Florist, all three at the largest variants: 194,637 chars — does
  not fit.** At hero-600 the three total 142,856 chars: fits with a
  10,000-char document (152,925 total) but not a 20,000-char one
  (162,925 — over by 2,925). With a 20,000-char document the preflight
  embeds hero-800 + bouquet (133,360 chars) and omits Rotterdam; with a
  40,000-char document it embeds hero-600 + bouquet.

The whole bundled catalog is 378,504 base64 chars (~379 KB). Current
Worker source is ~89 KB, so the total is ~468 KB — under the 1 MiB
Cloudflare Workers free compressed-script limit.

## Preflight rules (deterministic, exact)

`resolveCuratedPhotos` in `public/curated-photos.js` enforces, before
any embed:

- **Budget** = 160,000 − current document length − credits-footer
  reserve (the footer for _every_ candidate asset, the maximum) −
  1,000 safety chars.
- **Cost** is exact: the full replacement attribute string length
  (` src="data:image/webp;base64,…" width="…" height="…"`), measured
  per variant, not estimated.
- **Enumeration:** every combination (each slot takes one variant or is
  omitted) is evaluated; the winner is the one that fills the most
  slots, then spends the most bytes (largest variants), with a fixed
  tie-break — so the same document always plans the same way.
- **Omission is honest:** a slot that does not fit is removed and
  recorded as `unavailable` with reason `document size budget`; a
  duplicate slot is removed and recorded with reason `duplicate slot`;
  a slot whose declared subject names a specific product the photo does
  not show is removed and recorded with reason `subject mismatch`.
  All three appear in the repair report, in `repairSummary` (with the
  reason) and in the Studio's curated status line (with the reason).
  None is ever replaced by an illustration.
- **Idempotency:** re-running repair on a repaired document replaces the
  footer and validates already-embedded slots, so generate → publish →
  preview never grows the document.
- **Final size guard:** every resolver return path, including
  already-embedded-photo early returns that rebuild existing credits, is
  checked against the 160,000-char cap. The guard downgrades an embedded
  variant first, then omits curated photos and rebuilds the footer for
  what remains; arbitrary non-photo content is not truncated, and the
  Worker length guards fail closed if that alone exceeds the cap.
- **Fail closed:** a corrupted or oversized variant is never chosen; an
  asset without provenance is excluded from the catalog; a fully
  invalid catalog makes the resolver a no-op (the rest of the product
  keeps working).

The data-only CSP is unchanged (`img-src data:` only) and the 160k cap
is not raised. Preview, publish and export all carry the same embedded
image and the same attribution (export downloads the repaired HTML
string verbatim).

## Files

- `public/curated-photos-data.js` — generated catalog (data only; do
  not hand-edit; re-run `scripts/build-curated-photos.py`).
- `public/curated-photos.js` — catalog validation, industry detection,
  preflight, resolver, credits footer, refine strip.
- `public/design.js` — `artworkFor` dessert vocabulary (dessert words
  no longer fall through to abstract), the `data-slot` direction in
  `DESIGN_BRIEF`, the resolver step in `repairDocument`.
- `public/app.js` — refine strips curated photos to slot markers; the
  curated status line in `render()`.
- `public/index.html` — the `curatedStatus` element.
- `scripts/build-curated-photos.py` — builds the data module from the
  #43 fixture set.
- `tests/curated-photos.test.mjs` — provenance, preflight, resolver,
  CSP, strip, export parity, idempotency.
- `scripts/browser-quality.mjs` — also renders a curated dessert and a
  curated florist document at 1440px and 390px in real Chromium
  (photos decode as embedded WebP, credits footer present, no layout
  shift, no network).

## Limitations

- Two industries only (dessert/cafe, florist). A site outside them gets
  the existing illustration fallback — no photo, no placeholder.
- The florist hero at 800px only fits when the document is small; the
  preflight drops the lowest-priority product first, then falls back to
  the 600px hero. Which photos fit depends on the document size; see
  the budget table above.
- The generation brief changed (~230 extra chars, the `data-slot`
  direction). If the V0.5.1 harness (#34) freeze was already computed
  against the old prompt, re-run it — the change is within the +1,024
  allowance and the benchmark config/attempts are unchanged.
- Refine: if the model drops a `data-slot` marker, that photo is lost
  from the refined document. The Studio warns about it in the activity
  log when photos are set aside.
- No live generation has been run to confirm a real build uses the
  curated photos end to end; the founder's next generation is the live
  confirmation.

## Pixabay set as static files (#165, inert)

`public/photos/` holds a second, separate photo set: 30 Pixabay
photographs, a hero and two products for each of 10 industries (events,
hotel, real estate, fitness, beauty and wellness, home services,
education, professional, retail and creative studio). Each id was checked
against the Pixabay API on 2026-12-14 as type `photo` with no "ai
generated" tag. The founder accepted the Pixabay Content License next to
CC0 1.0 on 2026-12-14.

- Files: `public/photos/<industry>/<slot>-<pixabayId>-<sha8>-<width>.webp`,
  content-addressed (a replaced photo gets a new name) and deployed with
  the Worker's existing `ASSETS` binding (founder storage decision,
  2026-12-15). Hero: 800 (when it fits) and 600. Product: 600, or 480
  when the photo is too detailed to fit 600.
- Catalog: `public/pixabay-photos.js` is a metadata-only module with the
  full provenance, `displayTitle`, and each variant's size, sha256 and
  catalog-relative path (`photos/...`). It never carries a provider
  download URL. `licenseVersion` is omitted (the Pixabay license has no
  version); `subjectKeywords` and industry detection are slice-2 work.
- Caps, as base64 characters: hero 800 ≤ 45,000, every other variant
  ≤ 28,000. `scripts/build-pixabay-photos.py` steps WebP quality from 60
  down to 35 until a variant fits, and fails rather than ship one over
  its cap. Variants at q35–q40 need founder visual acceptance at switch
  time. `tests/pixabay-photos.test.mjs` checks file/catalog parity,
  hashes, real WebP dimensions, caps, provenance and license.
- **Never served standalone.** The Worker answers 404 for `/photos` and
  everything under it (any case or encoding), so the files are only
  reachable through `env.ASSETS` inside the Worker, to be embedded inline
  with credits. The Pixabay Content License bars standalone
  redistribution. Panel thumbnails that want direct `/photos/...` URLs
  would need this rule revisited with Dot.
- **Inert:** no Worker or Studio code reads these files yet. The ASSETS
  switch (#165 slice 2) wires them into the resolver. Until then
  generated sites are unchanged.
