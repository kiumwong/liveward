# Liveward

**Building a customer-facing feature?** Start with the [Studio V8 design standard](docs/STUDIO-DESIGN.md) and its downloadable prototype. Typography, sizing, formatting, layout and interactions are fixed. Sample photography can vary within the approved frames.

**Release status (December 23, 2026):** V0.5.8 is the reported live release, including public Google sign-in. V0.5.9 private Workspace is an inactive candidate. See the [V0.5.9 scope and launch gates](docs/V0.5.9.md) for exact evidence, owners, exclusions and remaining approvals. Nothing here authorizes production changes.

Bring your vision to life.

Founder-only static website creation and publishing pilot. The pilot is not ready for unrestricted customer signup.

## Current status

Production: https://liveward.liveward-studio.workers.dev/ (Studio), [`/ops.html`](https://liveward.liveward-studio.workers.dev/ops.html) (founder dashboard), [`/api/health`](https://liveward.liveward-studio.workers.dev/api/health).

Production remains on v0.5.8; this source version is 0.5.9, an inactive review candidate, not a deployed release. The live version is reported by `/api/health` (exact build identity is tracked in [#40](https://github.com/kiumwong/liveward/issues/40)). A source version is not evidence of deployment. Earlier pilot scopes include:

- Describe or import standalone HTML, edit and preview it, and generate or refine it with Workers AI. A failed generation keeps the existing draft.
- Publishing and unpublishing are temporarily unavailable in the V0.5.2 Studio, including for the founder. The publish server routes and every site already published are unchanged; the new publish flow returns in V0.6 (#78, #59).
- Website inspiration: a required project summary plus up to three optional public HTTPS inspiration links, analyzed with bounded, read-only fetches and browser-measured layout signals. Oversized inspiration pages yield bounded partial evidence ([oversized-reference](docs/oversized-reference.md)).
- Photos: swap a curated photo, remove one, or upload your own (with alt text and a rights confirmation). Uploaded photos stay in the browser and are held back from AI refinement, then restored.
- Generation quality: a structured design brief, 12 embedded OFL heading fonts, exact curated photo slots for cafés and florists, sharper starter prompts, and placeholders instead of invented prices, hours or addresses, with a safety net that replaces invented addresses, postcodes and times in model output ([generation quality](docs/generation-quality.md)). An operator-only benchmark runner with a persistent attempt ledger measures changes ([benchmark runner](docs/benchmark-runner.md)).
- Models: Gemma 4 26B (configured default), Qwen 2.5 Coder 32B, GLM 4.7 Flash and GPT-OSS 120B ([model catalog](docs/model-catalog.md)).
- Limits: 25 generation attempts and 10,000 reserved neurons per UTC day (the neuron ceiling is the hard bound).
- Founder operations dashboard with D1-backed product and reference metrics ([V0.4 operations](docs/V0.4-operations.md)).
- V0.5.8 targets public Google sign-in, persistent sessions, profile and logout, with manual privacy requests and bot protection. Production activation requires verified configuration, migration, privacy and hosted acceptance evidence; source version alone does not prove availability. Self-service account closure, automated erasure and the separate deletion ledger were deferred in that release. See [launch preflight](docs/google-auth-launch-preflight.md). Marketing, account saving, public generation and publishing were outside that V0.5.8 scope.

The V0.5.9 candidate proposes private website saving, reopening the exact saved revision, viewing revision history and signed-in generation or whole-site AI refinement. These features are inactive pending independent acceptance, hosted schema and independent receipt readiness, and explicit activation approval. Independent receipts are an operational prerequisite, not a self-service deletion feature. Guest generation, public publishing and hosting, section-specific AI editing, billing, self-service account deletion, AI-generated photos and restoring or deleting historical revisions are not included in this candidate.

V0.6 (customer pilot: guest generation and signup at publish, isolated public hosting, publication core, fallback provider) is **in progress and not released**. See [Roadmap](docs/ROADMAP.md#v06-customer-pilot-in-progress) for the open pull requests.

## Development

Use Node 22.13 or later (`.nvmrc`; enforced via `engines` and `.npmrc`) and `npm ci` to install locked dependencies. `npm ci` also installs a pre-push hook that refuses pushes to `main`. Run `npm run check` and `npm run test:browser`, then `npm run dev` for local Worker development. Never use production secrets in local tests.

## Contributing and releases

All contributors (human and AI agents) follow the branch, review and release policies in [`AGENTS.md`](AGENTS.md). Source changes go through pull requests. Any merge to `main`, including documentation-only changes, triggers a Cloudflare production build, so merges need the founder's explicit approval. `main` is guarded by the pre-push hook and the `Main guard` workflow, and changes only through merged pull requests with a green `validate` check.

Released versions are listed under [GitHub Releases](https://github.com/kiumwong/liveward/releases).

## Documentation

- [Product requirements summary](docs/BRD-PRD.md)
- [MVP acceptance](docs/MVP.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Decisions](docs/DECISIONS.md)
- [Deployment runbook](docs/DEPLOYMENT.md)
- [Model catalog and quota](docs/model-catalog.md)
- [Reference system roadmap](docs/reference-system-roadmap.md)
- Release scopes: [V0.2](docs/V0.2.md), [V0.2.1](docs/V0.2.1.md), [V0.3](docs/V0.3.md), [V0.4 operations](docs/V0.4-operations.md), [V0.4.3 / V0.5.0 quality](docs/V0.5-quality.md), [V0.5.1 benchmark](docs/V0.5.1-benchmark.md)
- [Agent instructions and multi-agent collaboration](AGENTS.md)
- [Pull request checklist](.github/pull_request_template.md)

## Code quality

Before committing changes, run `npm ci`, `npm run format`, `npm run lint`, `npm run check`, and `npm run test:browser`. Use `npm run lint:fix` for supported automatic fixes. See `AGENTS.md` for repository standards.
