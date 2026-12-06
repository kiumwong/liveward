# AI-generated images (issue #43, second slice)

AI-generated photographs for generated sites, for slots no licensed
photograph covers. This is the second slice of #43, after the curated
slice (PR #51, 7 real CC0 photos for dessert-cafe + florist). It does
not replace the curated path: a slot is filled by a licensed photo
first, by an AI-generated image second, by an illustration third, and
is omitted only if none of those applies. An AI image is always
labeled as AI-generated, never presented as a real photograph.

## Provider: Cloudflare Workers AI, existing `AI` binding

**$0 verified** (official Cloudflare Workers AI pricing page,
updated 2026-11-18; founder dashboard evidence 2026-12-05 that the
account is Workers Free, $0):

- Workers AI is included in the Free plan. Free allocation: **10,000
  Neurons per day**, reset at 00:00 UTC, on both Free and Paid plans.
  On Workers Free, calls past the allowance **fail with an error** —
  there is no pay-as-you-go and nothing bills automatically.
- No new credentials, no new account, no new provider, no new
  binding. The image call uses the same `env.AI` binding the text
  models already use.
- The image neuron cost is reserved atomically in the same D1
  `generation_quota` table and the same 10,000/day pool as text
  generation (see `reserveGeneration` in `src/worker.mjs`), so images
  can never push the account over budget. A failed reservation skips
  AI images for that build — it never fails the build.

**Model: `@cf/black-forest-labs/flux-2-klein-4b` at 512x512, 4 steps.**

- Pricing (official pricing page): 5.37 neurons per input 512x512
  tile + 26.05 neurons per output 512x512 tile. A 512x512 image is
  one tile: **~31.42 neurons**. Four images per build worst case is
  ~126 neurons. Ten builds a day with four AI images each is ~1,260
  neurons, on top of ~2,600 worst-case for ten text generations —
  ~3,900 of the 10,000 daily neurons. Comfortable.
- It accepts `width`/`height` (256-1536), so the slice requests
  512x512 — the size that has a realistic chance of fitting the
  160,000-char document cap as a data URI. Steps are fixed at 4
  (klein always uses 4 steps).
- FLUX.2 klein is a Black Forest Labs model; its terms are linked
  from the model page. Generated output is the site's to use.

**Why not FLUX-1-schnell:** it is the cheaper, definitely-supported
model (4.80 neurons/tile + 9.60/step, JSON `{prompt, steps, seed}`,
output `{image}` base64 JPEG), but it **always generates 1024x1024**
and ignores width/height. A 1024x1024 JPEG is ~150-400KB base64,
so it would essentially never fit the 160,000-char document cap and
the preflight would reject it almost every time. Schnell is kept as
a documented fallback if klein proves unavailable, but it is not the
primary because it cannot fit the cap.

**Why not SDXL / Dreamshaper:** `@cf/stabilityai/stable-diffusion-xl-base-1.0`,
`@cf/bytedance/stable-diffusion-xl-lightning` and
`@cf/lykon/dreamshaper-8-lcm` are flagged for deprecation on
2026-11-20; after that date requests fail with HTTP 410. They are
not available (today is 2026-12-06).

**Why not an external provider (Pollinations, Hugging Face, Replicate):**
Pollinations now requires an API key (new credential) with a
one-time allowance (~125 images), not a renewing daily one, and is a
live external fetch (safe-egress concern, issue #62). Hugging Face
needs a token and is rate-limited. Replicate has no free tier.
Workers AI is the only option that is $0-renewing-daily with no new
credential and no external egress.

## The binding constraint: byte size, not cost

Workers AI image models return a base64 image. The Worker has no
image transcoder: Workers Free allows 10ms CPU per request, far below
what a WASM PNG-to-WebP encoder needs, and Cloudflare Images
transformations are a paid product. So the slice **cannot shrink**
a generated image — it can only measure it and embed it if it fits.

That is why the model must be klein at 512px: a 512x512 JPEG is
roughly 40-120KB base64, which fits alongside a 20-40KB document a
meaningful fraction of the time. A 1024px image does not. The
preflight measures the exact bytes, so the code is correct
regardless of the actual size — but the feature only fires when the
image fits, which is why the small model is the primary.

**Unverified before release (live verification required):** a single
real generation must confirm (a) the binding accepts klein-4b with
width/height, (b) the output is a base64 JPEG of a usable size,
(c) it fits the cap on a real build. The code is defensive about all
three (see below), but no release claim is made until a live run
confirms them. No live inference is run in CI or in this slice's
tests; the tests use a mock provider returning a tiny valid JPEG.

## Fallback chain (per slot, in order)

1. **Licensed photo** (`resolveCuratedPhotos`): the slot's industry
   matches and the photo fits. Unchanged from PR #51.
2. **AI-generated image** (`resolveAiImages`, this slice): the slot
   is still unfilled. Prompt from `data-subject` + `alt` + document
   topic. Neuron-reserved, generated, measured, embedded only if the
   exact bytes fit the remaining cap. Labeled `data-ai-image` and in
   the AI footer.
3. **Illustration** (existing `repairDocument` fallback): any slot
   still unfilled becomes an SVG illustration via `artworkFor`.
4. **Omitted:** a slot is removed only if it was already recorded
   unavailable by the curated step (duplicate, subject mismatch, over
   budget) — the same as today. AI never causes an omission by
   itself; an AI failure falls through to illustration, not to
   omission.

A slot is never left as a broken or external image, never filled
with the wrong photo under a false label, and never presented as a
real photograph when it is AI-generated.

## How the prompt is built

From the slot's `data-subject` + `alt` + the document's topic
(first heading / title), composed as a photographic description, e.g.
"Photograph of {subject}, {topic}, professional photography, natural
light, no text, no watermark". Capped at 500 chars, HTML stripped,
truncated on a word boundary. No model call builds the prompt —
pure string composition, deterministic. No `negative_prompt` is sent
(klein/schnell do not document one); "no text, no watermark" is
baked into the positive prompt. A fixed seed is not used (each build
gets a fresh image).

## Cap accounting (preflight, mirrors the curated preflight)

- Budget = 160,000 − current document length − AI-footer reserve −
  1,000 safety chars. The footer reserve is the AI footer for every
  candidate slot (the maximum).
- Cost is exact: the full replacement attribute string length
  (` src="data:image/jpeg;base64,..." width="512" height="512"
data-ai-image="flux-2-klein-4b"`), measured per image, not
  estimated.
- Before generating, a slot is skipped if the remaining budget is
  under 20,000 chars (too small for any useful image) — this avoids
  spending neurons on an image that cannot fit.
- After generating, the exact base64 length is measured. The image
  is embedded only if its cost fits the remaining budget. Otherwise
  it is recorded as unavailable with reason `document size budget`
  and the slot falls through to illustration. The spent neurons are
  not refunded (they are small, ~31/image, and bounded).
- Slots are processed in priority order (hero, then product-1/2/3)
  and embedded while they fit, so the same document always plans
  the same way. At most 4 AI images per build (one per slot).
- The final document is always under the cap (verified by tests;
  the Worker also fails closed on `document_limit`).

## Neuron accounting

- Each image is reserved **atomically, before dispatch**, with the
  same `reserveGeneration(db, day, neurons)` used for text: one
  attempt is not consumed (images do not count as attempts), but the
  neuron amount is reserved in the same 10,000/day pool. The
  reservation is per image (~32 neurons at 512px, 4 steps).
- If the reservation fails (budget exhausted), that slot skips AI
  generation entirely — no image call is made, no neurons are spent,
  and the slot falls through to illustration. The build still
  succeeds.
- Image generations run in parallel (`Promise.allSettled`), so four
  images cost ~2-4s total, not 4x latency. A per-call timeout is
  enforced by the Worker's subrequest limits; a timeout is recorded
  as `generation failed` and the slot falls through.
- Refine re-generates AI images fresh (the Studio strips them to
  slot markers first, see below), so a refine spends image neurons
  again. That is the same as text (a refine spends an attempt) and
  is noted in the Studio activity log.

## Integration points

- `public/ai-images.js` (new): image-model config, prompt builder,
  format sniffing, the async resolver `resolveAiImages`, the refine
  strip `stripAiImages`, the AI footer, and the report shape. Shared
  between Worker and Studio, like `curated-photos.js`. Takes an
  injected image-runner and neuron-reserver so tests use mocks and
  no live inference runs in CI.
- `public/design.js`: `repairDocument` gains `{ deferSlotImages }`.
  When set, the img fallback loop skips `<img data-slot>` tags,
  leaving them unfilled for the AI step. `repairSummary` mentions
  AI images. `DESIGN_BRIEF` gains one sentence: data-slot photos
  "are replaced by real licensed photographs where available, or by
  AI-generated images where no licensed photograph is available,
  clearly labeled as AI-generated".
- `src/generation.mjs`: `generateText` gains an optional 5th
  parameter `options` with `deferSlotImages`. It passes the flag to
  `repairDocument`. It does not call the image model (no DB/AI
  wiring there).
- `src/worker.mjs` (`/api/generate` only): after `generateText`
  returns with deferred slots, run `resolveAiImages` (with
  `env.AI` and a D1 reservation closure), then a final
  `repairDocument` pass (no defer) so the illustration fallback
  fills whatever AI did not. `mergeRepairReports` merges the two
  repair passes' reports (the final pass re-lists already-embedded
  curated photos, so its curated.used count is subtracted once;
  the first pass's curated.unavailable records are restored) and
  adds `report.aiImages`. `/api/publish` is unchanged (no AI images
  on publish — deterministic, no inference).
- `public/app.js`: refine strips AI images too (`stripAiImages`
  alongside `stripCuratedPhotos`) so the refine input stays under
  the 48,000-char cap; the Studio status line shows AI images.
- `public/index.html`: an `aiImagesStatus` element beside
  `curatedStatus`.

## Labeling and honesty

- Every AI-generated `<img>` carries
  `data-ai-image="@cf/black-forest-labs/flux-2-klein-4b"` (full model id)
  and its `alt` is the slot's descriptive alt (never a false product claim).
- A separate footer (`data-liveward-ai-images`) is appended, listing
  the slots and the model: "AI-generated images: hero, product-1
  (generated with @cf/black-forest-labs/flux-2-klein-4b; AI-generated imagery, not
  photographs)." It is stripped and rebuilt by the resolver, so
  re-runs are idempotent.
- The Studio status line and the repair summary name AI images
  separately from licensed photos. The two are never conflated.

## Refine round-trip

`stripAiImages` mirrors `stripCuratedPhotos`: it replaces AI image
data URIs with their slot markers (removing only `src`/`width`/
`height`, keeping `data-slot`, `data-subject`, `alt` and
`data-ai-image`), and strips the AI footer. The Studio calls it on
refine alongside the curated strip. The Worker re-generates AI
images for the slots in the refined document. If the model drops a
marker, that image is lost — the same documented limitation as
curated photos, not a silent substitution. The two strips are
disjoint (curated photos have no `data-ai-image`; AI images' src is
not in the curated data-URI map), so neither strips the other's
images.

## Failure modes (all fail closed)

- Image model unavailable / binding error / timeout → recorded as
  `generation failed`, slot falls through to illustration. The build
  still succeeds.
- Neuron reservation fails → slot skipped, no image call, falls
  through to illustration.
- Image bytes are not a recognized format (not JPEG/PNG magic) →
  recorded as `generation failed`, never embedded.
- Image over budget → recorded as `document size budget`, falls
  through to illustration. (The spent neurons are not refunded.)
- Image model returns an empty/missing image → `generation failed`.
- Already-embedded AI images are recognized (by `data-ai-image` +
  data URI) and kept on re-run; the resolver never re-generates
  them, so generate → publish → preview never spends image neurons
  twice for the same image.

## Files

- `public/ai-images.js` — model config, prompt builder, format
  sniffing, resolver, strip, footer.
- `public/design.js` — `deferSlotImages` option, `repairSummary`
  AI line, `DESIGN_BRIEF` sentence.
- `src/generation.mjs` — `generateText` threads the defer flag.
- `src/worker.mjs` — `/api/generate` wires the AI step;
  `mergeRepairReports` merges the two repair passes.
- `public/app.js`, `public/index.html` — refine strip + status line.
- `docs/ai-generated-images.md` — this file.
- `tests/ai-images.test.mjs` — prompt, format, preflight, failure,
  strip, idempotency, reservation. Mock provider returns a tiny
  valid 1x1 JPEG; no live inference.
- `scripts/browser-quality.mjs` — an AI-image fixture (mock provider,
  tiny JPEG) verifying decode + footer + label in Chromium at
  1440px and 390px.

## Limitations

- Only slots the text model emits (`data-slot` hero/product-1/2/3)
  can get AI images. A site whose model emits no slots gets none.
- At most 4 AI images per build; hero first. A build whose
  document is already near the cap gets no AI images.
- FLUX-2-klein-4b binding support, output format, and actual JPEG
  byte size are **not yet verified live** — a single real generation
  is required before release. If klein is unavailable, AI images
  are skipped (fallback to illustration); the slice does not fall
  back to schnell automatically because schnell's 1024px output
  essentially never fits the cap.
- Refine re-generates AI images fresh (spends image neurons again).
- No live generation has been run to confirm a real build uses AI
  images end to end; the founder's next generation (or a
  founder-approved live check) is the live confirmation.
