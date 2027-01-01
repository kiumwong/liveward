# Liveward — combined BRD/PRD implementation summary

Use V8 for the visual and interaction requirements of all customer-facing features, including work already in progress. See the [Studio V8 design standard](STUDIO-DESIGN.md).

Release scope update (December 23, 2026): the founding blueprint below is historical, not a promise of currently live functionality. See [V0.5.9](V0.5.9.md) for the inactive private Workspace candidate, exclusions and operational prerequisites.

Based on the founding product blueprint v0.1 (November 29, 2026); this is an engineering summary, not a verbatim copy of the 16-page original.

## Business

Vision: turn imagination into functioning, maintainable digital products. Target: nontechnical founders and creators who struggle to move AI prototypes into production. Differentiation hypothesis: interoperability, ownership/export, safe releases and managed operation rather than just code generation. Subscription economics and willingness to pay remain unvalidated. No paid infrastructure without founder approval. Interview 15–20 prospects and recruit 10 design partners after safety gates. Benchmark time to live, cost, export, recovery and retained use against alternatives. North Star: monthly active published projects; proposed pilot targets: first publish >=60%, median time <=10 minutes, publishing success >=95%, 30-day retention >=40%, willingness to pay >=30%. Targets are hypotheses.

## Product

Founder pilot: describe/import standalone HTML, edit and preview it, generate/refine with an eligible AI model, publish to HTTPS and unpublish. Maintain previous draft on generation failure. Explicitly warn before public publishing. Export source. Reject unsupported full-stack capabilities. Current release has no persistent draft projects or rollback UI. See MVP.md for acceptance criteria.

## Future customer requirements

Authenticated accounts and tenant-scoped projects, immutable revisions, validation, release approval, rollback, export/deletion, audit trail, quotas, clear errors, abuse review, separate public content origin, custom domains, provider-neutral AI adapter, managed dynamic backends, external assistant integrations and subscriptions. Full-stack/mobile are deferred. No arbitrary code execution in current pilot. No public signup before security review, isolation, terms, privacy and takedown process.

## Release gates

Review source; run automated tests; validate cloud bindings and secret presence without reading values; verify HTTPS, generation, preview, publish, read and unpublish. No claims of success based only on deployment API response. Protect production data, maintain zero incremental spend, record actual limitations and decisions.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then highly recommended optional website inspiration (up to three links). Internal GitHub and REA analysis stay behind the scenes. Broad public HTTPS site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires a project summary; inspiration is optional and strongly recommended. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.

Broad public HTTPS reference support uses public DNS preflight, revalidated redirects and bounded same-origin stylesheet analysis. DNS preflight is not IP pinning; this remains a founder-only pilot and must not be opened to customers without isolated egress review. Full browser rendering remains future work.

## V0.4 founder operations

See [dashboard scope and metric definitions](V0.4-operations.md). Private D1-backed metrics with delivery snapshot and optional additive telemetry; complete DORA, billing and customer analytics need further data sources. No new paid services or automatic remote migration.

## V0.4.3 / V0.5.0 visual quality

See [rendering reliability and visual reference acceptance](V0.5-quality.md). Prioritize renderability, typed browser-measured reference guidance, original assets, local Workerd/Chromium integration gate and transparent quality metrics. Full live-browser capture, screenshots and photoreal licensed assets remain deferred pending isolation, quota and quality validation. No new paid resources or automatic production migrations.

## Studio V8 Inspiration · #176 candidate

The Create card offers Add inspiration and a separate Browse Feature Library link. Inspiration has website and library tabs, a summary and Use inspiration. People can preview layouts, choose up to six library features, combine these with features found on up to three approved websites and add feature notes. Inspiration has one website action. Analyze website stages the link and checks it. When signed out, or while another check runs, the action says Add website and stages the link without reading it. Only Use inspiration adds staged choices to the brief. Before generation, Create checks all outstanding links and asks for confirmation. An individual retry must preserve other choices and notes.

A signed-in person can also add a photo or screenshot as one of the three sources. Liveward borrows its colors, mood and layouts; the image is not saved or placed on the website. This is built and switched off.
