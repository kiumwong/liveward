# Liveward

Bring your vision to life.

Founder-only static website creation and publishing pilot.

## Development

Use Node 22.13 or later (`.nvmrc`; enforced via `engines` and `.npmrc`) and `npm ci` to install locked dependencies. Run `npm run check` and `npm run test:browser`, then `npm run dev` for local Worker development. Never use production secrets in local tests.

## Documentation

- [Product requirements summary](docs/BRD-PRD.md)
- [MVP acceptance](docs/MVP.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Decisions](docs/DECISIONS.md)
- [Deployment runbook](docs/DEPLOYMENT.md)
- [Agent instructions and multi-agent collaboration](AGENTS.md)
- [Pull request checklist](.github/pull_request_template.md)

Production: https://liveward.liveward-studio.workers.dev/ . ChatGPT, Muse and other contributors use the same branch, review and release policies in `AGENTS.md`. Source changes go through pull requests. The pilot is not ready for unrestricted customer signup.

## Code quality

Before committing changes, run `npm ci`, `npm run format`, `npm run lint`, `npm run check`, and `npm run test:browser`. Use `npm run lint:fix` for supported automatic fixes. See `AGENTS.md` for repository standards.
