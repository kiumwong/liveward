# Liveward

Bring your vision to life.

Founder-only static website creation and publishing pilot.

## Development

Node 22 recommended. Run `npm test` (no dependencies needed), then `npm install` and `npm run dev` for local Worker development. Never use production secrets in local tests.

## Documentation

- [Product requirements summary](docs/BRD-PRD.md)
- [MVP acceptance](docs/MVP.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Decisions](docs/DECISIONS.md)
- [Deployment runbook](docs/DEPLOYMENT.md)
- [Agent instructions](AGENTS.md)

Production: https://liveward.liveward-studio.workers.dev/ . Source changes go through pull requests. The pilot is not ready for unrestricted customer signup.

## Code quality

Before committing changes, run `npm ci`, `npm run format`, `npm run lint`, and `npm run check`. Use `npm run lint:fix` for supported automatic fixes. See `AGENTS.md` for repository standards.
