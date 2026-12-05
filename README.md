# Liveward

Bring your vision to life.

Founder-only static website creation and publishing pilot.

Current status (2026-12-04): V0.5.0 is live in production. The founder approved the RFC-001 phase order (V0.5.1 → V0.8). The V0.5.1 benchmark is a four-model, eight-attempt screening at $0 within existing free quota (Qwen 2.5 Coder 32B control; Gemma 4 26B, Qwen 3.8 27B, GPT-OSS 120B challengers), authorized by the founder's latest direction ([issue #23, comment 7408231008](https://github.com/kiumwong/liveward/issues/23#issuecomment-7408231008), 2026-12-04: maximum eight screening attempts); protocol #28 merged 2026-12-04. Issue #33 (free model catalog, Gemma 4 intended default) is P0 to ship before the benchmark; no benchmark attempts have run yet. Browser rendering feasibility is research-only under the gated plan in [issue #27](https://github.com/kiumwong/liveward/issues/27) — no activation, no cloud browser execution, no paid changes.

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
