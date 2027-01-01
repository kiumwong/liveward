# Roadmap

All planned Studio features and improvements inherit V8, including features without a dedicated mockup. Reuse the nearest approved pattern. See the [Studio V8 design standard](STUDIO-DESIGN.md).

December 23, 2026 update: V0.5.8 public Google sign-in is reported live; V0.5.9 private Workspace is the next inactive candidate. Guest generation, public hosting/publishing, section editing, billing and self-service deletion remain outside this release. See [current scope and gates](V0.5.9.md). The dated entries below preserve earlier roadmap history.

1. Foundation: reviewed source, deterministic validation, documented deployment and secret handling.
2. Founder acceptance: verify live health, desktop/mobile preview, one generation, publish/read/unpublish and error handling.
3. Persistent projects, revision history, approval and rollback.
4. Separate public origin, tenant auth, quotas and abuse controls, monitoring and recovery.
5. Design partner validation and external AI integration.
6. Commercial readiness: provider terms, pricing validation, privacy, payments and security review.
7. Full-stack and mobile expansion only after evidence of demand.

## Status (Dec 8, 2026)

Released to production: V0.2 through V0.5 (see GitHub Releases). Merged to `main` since V0.5.0: Gemma 4 default with a narrowed four-model allowlist and neuron-reserving dispatch quota (#35, #37), read-only release smoke checks for model and version (#39), GLM completion cap fix (#44), bounded partial evidence for oversized inspiration pages (#55), Node 22.13+ toolchain (#81), main-branch safeguards (#93) and the daily attempt cap raised from 10 to 25 (#89).

## V0.6 customer pilot (in progress)

Not released. Open pull requests under review: guest generation and signup-at-publish architecture ([#74](https://github.com/kiumwong/liveward/pull/74)), isolated public hosting design ([#88](https://github.com/kiumwong/liveward/pull/88)), free fallback provider after the Cloudflare daily ceiling ([#90](https://github.com/kiumwong/liveward/pull/90)) and offline publication core with projection fixtures ([#91](https://github.com/kiumwong/liveward/pull/91)). Related V0.6 proposals remain open separately (#66, #75, #77, #78, #79). Customer onboarding still requires the separate public origin, tenant isolation and security/legal review above.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

See [V0.2.1 reliability scope](V0.2.1.md): model-specific prompts and caps, complete HTML extraction, structured failures, per-request usage and elapsed time, real inference acceptance protocol.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

V0.4.1: multi-provider public DNS verification, bounded retry, typed reference errors and optional reference outcome metrics. Founder-only DNS rebinding limitation remains; full browser retrieval and REA integration remain deferred.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.

## Reference system roadmap

See [reference system roadmap](reference-system-roadmap.md): failure-rate fixes (IPv6, fail-closed both-family DNS, distinct DNS kinds, 429 split, failure visibility, additive telemetry). Future phases (per-section UX pattern extraction, evidence-and-limitations surfacing, typed network signals, optional screenshots) are proposed by Muse as independent-review input to RFC-001 in [issue #23](https://github.com/kiumwong/liveward/issues/23), not decided and not part of this PR.

## Photos: owner choice (proposed, Dec 14)

Founder direction (Dec 14): first drafts keep using the reviewed, embedded curated photo library, extended to every starter industry. Not decided or scheduled; each item needs its own approval:

- **Replace photo in Studio.** An owner searches a free licensed library (Pixabay) through a Worker proxy, picks a photo, and it is embedded as a `data:` image, so `CONTENT_CSP` is unchanged. Needs a production Worker secret for the library key (founder approval), per-user rate limiting, license and credit recording, and the 160k document budget.
- **Upload your own photos.** Owner photos of the actual business, resized and embedded the same way. It removes the stock-photo-as-product risk. Needs size limits, content checks and storage decisions.
- **Out of scope:** no live photo search by the model during generation (latency, unreviewed content, a shared rate limit and a production secret on every request).

## Studio V8 Inspiration · #176

The Create and Inspiration changes are under review. Run the browser suite at 390 and 1440 pixels, including delayed results, feature previews, footer taps, account changes and recovery. Verify compatibility with the editor and account changes before release. Independent acceptance and founder release approval are pending.
