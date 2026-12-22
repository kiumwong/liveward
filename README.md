# Liveward

Bring your vision to life.

Liveward is an early-stage AI-assisted website creation platform. Describe an idea, generate a website, and refine it in a visual workspace.

## Project status

Updated December 22, 2026.

| Version                                                            | Status                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------ |
| [v0.5.8](https://github.com/kiumwong/liveward/releases/tag/v0.5.8) | Latest published GitHub release                        |
| v0.5.9                                                             | In development and release validation; not released    |
| v0.6.0                                                             | Planned customer workspace and publishing improvements |

A GitHub release or source version does not establish which features are enabled in production. Account access, saved websites, generation limits and publishing are subject to release and availability checks.

[Visit Liveward](https://liveward.liveward-studio.workers.dev/) · [Releases](https://github.com/kiumwong/liveward/releases) · [Roadmap](docs/PUBLIC-ROADMAP.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/kiumwong/liveward/issues)

See [release status and version alignment](docs/RELEASE-STATUS.md) for candidate scope and release gates.

## What Liveward is building

- AI-assisted website generation and refinement.
- Website inspiration and design guidance.
- Desktop and mobile preview, editing and photo customization.
- Account-based workspaces and managed publishing as the product evolves.

## Development

Use Node 22.13 or later and install locked dependencies with `npm ci`. Run `npm run check` and `npm run test:browser` before submitting changes. Use `npm run dev` for local development with disposable test configuration. Never use production credentials or customer data in local tests.

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before submitting changes. Public issues are for ordinary bugs and feature suggestions, not sensitive security reports.

All changes require review. A merge to main can trigger a production build; a passing check is not deployment authorization.

## Source availability

This repository is publicly viewable. No open-source license is granted by this README; see any applicable license terms for individual third-party components.
