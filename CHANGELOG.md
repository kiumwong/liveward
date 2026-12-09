# Liveward changelog

This records product changes. The [deployment ledger](docs/releases/README.md) records which build served traffic, including rebuilds that did not change the product.

## Unreleased

Development work is tracked in [the roadmap](https://github.com/kiumwong/liveward/issues/84). A draft PR or passing CI does not make a feature live.

## 0.5.1 — documentation and version update (December 8, 2026)

[#96](https://github.com/kiumwong/liveward/pull/96) updated the README and core documentation and changed the version reported by the service to 0.5.1. The [deployment ledger](docs/releases/README.md#verified-serving-snapshot) records the serving build and health checks. This is not a published GitHub Release or evidence of new pilot capabilities.

## 0.5.0 — founder pilot baseline (observed December 8, 2026)

This is a backfilled baseline for the version reported by the service, not its original launch date or a published GitHub Release. See the [capability inventory](docs/CAPABILITIES.md) for limits and verification status.

- **Generation:** Create static HTML from a brief, refine a full document, and preview desktop and mobile layouts. The observed default was Gemma 4 26B. Other available models are documented separately; this check did not run inference.
- **Inspiration:** Use bounded public HTTPS references for partial design evidence. Oversized supported pages can contribute bounded signals rather than failing solely for size ([#55](https://github.com/kiumwong/liveward/pull/55)); no guarantee of visual fidelity.
- **Publishing:** The founder pilot can publish and unpublish static snapshots. Publish creates a new URL; stable customer project URLs and customer account support are not live.
- **Quota:** The 0.5.0 build included the increase from 10 to 25 app-wide generation attempts per UTC day ([#89](https://github.com/kiumwong/liveward/pull/89)). The separate 10,000 reserved-neuron ceiling stays in place. This is neither a guarantee of 25 generations nor a statement of the provider’s remaining balance.
