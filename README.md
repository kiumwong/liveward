# Liveward

Bring your vision to life.

Founder-only static website creation and publishing pilot. The pilot is not ready for unrestricted customer signup.

## Current status

Production: https://liveward.liveward-studio.workers.dev/ (Studio), [`/ops.html`](https://liveward.liveward-studio.workers.dev/ops.html) (founder dashboard), [`/api/health`](https://liveward.liveward-studio.workers.dev/api/health).

The current version is 0.5.1, reported by `/api/health` (exact build identity is tracked in [#40](https://github.com/kiumwong/liveward/issues/40)). What is on `main` today:

- Describe or import standalone HTML, edit and preview it, generate or refine it with Workers AI, then publish to an HTTPS URL and unpublish. A failed generation keeps the existing draft.
- Website inspiration: a required project summary plus up to three optional public HTTPS inspiration links, analyzed with bounded, read-only fetches and browser-measured layout signals. Oversized inspiration pages yield bounded partial evidence ([oversized-reference](docs/oversized-reference.md)).
- Models: Gemma 4 26B (configured default), Qwen 2.5 Coder 32B, GLM 4.7 Flash and GPT-OSS 120B ([model catalog](docs/model-catalog.md)).
- Limits: 25 generation attempts and 10,000 reserved neurons per UTC day (the neuron ceiling is the hard bound).
- Founder operations dashboard with D1-backed product and reference metrics ([V0.4 operations](docs/V0.4-operations.md)).

V0.6 (customer pilot: guest generation and signup at publish, isolated public hosting, publication core, fallback provider) is **in progress and not released**. See [Roadmap](docs/ROADMAP.md#v06-customer-pilot-in-progress) for the open pull requests.

Current status (2026-12-04): V0.5.0 is live in production. The founder approved the RFC-001 phase order (V0.5.1 → V0.8). The V0.5.1 benchmark is a four-model, eight-attempt screening at $0 within existing free quota (Qwen 2.5 Coder 32B control; Gemma 4 26B, Qwen 3.8 27B, GPT-OSS 120B challengers), authorized by the founder's latest direction ([issue #23, comment 7408231008](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408231008), 2026-12-04: maximum eight screening attempts); protocol #28 merged 2026-12-04. Issue #33 (free model catalog, Gemma 4 intended default) is P0 to ship before the benchmark; no benchmark attempts have run yet. Browser rendering feasibility is research-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) — no activation, no cloud browser execution, no paid changes.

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
- [Reference system roadmap](docs/reference-system-roadmap.md)
- [V0.5 rendering reliability and visual reference acceptance](docs/V0.5-quality.md)
- [Browser rendering feasibility plan (issue #27)](https://github.com/kiumwong/liveward/issues/27)
- [Decisions](docs/DECISIONS.md)
- [Deployment runbook](docs/DEPLOYMENT.md)
- [Model catalog and quota](docs/model-catalog.md)
- [Reference system roadmap](docs/reference-system-roadmap.md)
- Release scopes: [V0.2](docs/V0.2.md), [V0.2.1](docs/V0.2.1.md), [V0.3](docs/V0.3.md), [V0.4 operations](docs/V0.4-operations.md), [V0.4.3 / V0.5.0 quality](docs/V0.5-quality.md), [V0.5.1 benchmark](docs/V0.5.1-benchmark.md)
- [Agent instructions and multi-agent collaboration](AGENTS.md)
- [Pull request checklist](.github/pull_request_template.md)

## Code quality

Before committing changes, run `npm ci`, `npm run format`, `npm run lint`, `npm run check`, and `npm run test:browser`. Use `npm run lint:fix` for supported automatic fixes. See `AGENTS.md` for repository standards.
