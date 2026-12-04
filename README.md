# Liveward

Bring your vision to life.

Founder-only static website creation and publishing pilot.

Current status (2026-12-03): V0.5.0 is live in production. The founder approved the RFC-001 phase order (V0.5.1 → V0.8) and authorized V0.5.1 plus a maximum six-generation pilot at $0 within existing free quota. Browser rendering feasibility is research-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) — no activation, no cloud browser execution, no paid changes.

## Development

Use Node 22 and `npm ci` to install locked dependencies. Run `npm run check` and `npm run test:browser`, then `npm run dev` for local Worker development. Never use production secrets in local tests.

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
- [Agent instructions and multi-agent collaboration](AGENTS.md)
- [Pull request checklist](.github/pull_request_template.md)

Production: https://liveward.liveward-studio.workers.dev/ . ChatGPT, Muse and other contributors use the same branch, review and release policies in `AGENTS.md`. Source changes go through pull requests. The pilot is not ready for unrestricted customer signup.

## Code quality

Before committing changes, run `npm ci`, `npm run format`, `npm run lint`, `npm run check`, and `npm run test:browser`. Use `npm run lint:fix` for supported automatic fixes. See `AGENTS.md` for repository standards.
