# Generation benchmark runner

`scripts/benchmark-generation.mjs` compares website generation between git refs (for example `main` and a PR branch) on real Workers AI output, within a fixed free-tier budget. It is an operator tool for engineering work on prompts, repair and fonts. It never runs in CI and is not part of the deployed Worker.

Authoring agent: Claude (PR #139). Status: draft, not yet run against live inference.

## What it does

1. Checks out each ref into a temporary `git worktree` and imports that ref's own `src/generation.mjs`, so every variant uses its exact prompt, model registry, repair and font code. The freeform generation architecture is unchanged; the runner calls the same `generationMessages`, `dispatchBound` and `generateText` the Worker uses.
2. Plans the generations, interleaving variants per prompt (A, B, A, B…) so an early stop still leaves comparable pairs, and prints each call's worst-case neuron bound.
3. Before every call, reads the account's Workers AI neurons used since 00:00 UTC from the GraphQL analytics API and refuses the call if its worst-case bound would exceed the run budget, or the daily free allowance minus a reserve kept for the production app. Analytics lags, so the run's own spend is added when larger. Unknown usage stops the run.
4. Calls `POST /accounts/{id}/ai/run/{model}` once per generation. No retries. A quota, rate-limit or authorization error stops the run.
5. Renders each successful document in Chromium with JavaScript disabled, every network request refused and the product `CONTENT_CSP` applied, at 1440×900 and 390×844, and records horizontal overflow, h1 count, sections, broken in-page anchors and images missing alt.
6. Writes, under `--out`:
   - `results.json`: run metadata (refs, commit SHAs, prompt versions, budget, every capacity check) and one row per generation.
   - `results.csv`: the same rows with an empty `humanScore` column for blinded scoring.
   - `summary.md`: per-variant and per-generation tables.
   - `index.html` and `screens/`: a blind gallery (ids only) of desktop and mobile screenshots.
   - `html/`: the repaired documents.

Each row records model, ref, prompt version (a hash of the system prompt), prompt id, status or error code, latency, input and output tokens, neurons, document size, embedded heading fonts, curated photos used, repair counts and the browser checks.

## Defaults and budget

| Setting        | Default            | Meaning                                                      |
| -------------- | ------------------ | ------------------------------------------------------------ |
| `--limit`      | 8                  | Generations in one run                                       |
| `--run-budget` | 3000               | Worst-case neurons the run may commit                        |
| `--reserve`    | 5000               | Daily neurons left untouched for the production app          |
| `--daily-free` | 10000              | Workers AI free allowance per UTC day                        |
| `--model`      | gemma              | Key in `MODELS`                                              |
| `--refs`       | `origin/main,HEAD` | Refs to compare                                              |
| `--prompts`    | fixed              | `fixed`, `starters`, `all`, or a JSON file of `{id, prompt}` |

A Gemma generation is bounded at about 260–300 neurons, so the default run (8 calls) commits at most about 2,300 neurons and leaves at least 5,000 of the 10,000 free daily neurons for production. Workers AI on the free plan stops at the daily allowance rather than billing, and the runner stops well before it.

## Credentials

The runner needs a dedicated Cloudflare API token, separate from production secrets, with only:

- Account › Workers AI › Read (runs models)
- Account › Account Analytics › Read (reads today's usage)

scoped to the Liveward account. The token is read from `CLOUDFLARE_AI_TOKEN` when set, or may be injected by the environment's network proxy for `api.cloudflare.com`. It is never printed, logged or written to the results. Never commit it, paste it into chat or store it in the repository. `CLOUDFLARE_ACCOUNT_ID` overrides the default account id.

## Usage

```sh
# Plan only: no network, prints worst-case bounds
node scripts/benchmark-generation.mjs --out /tmp/bench --dry-run

# main vs this branch, 4 fixed prompts × 2 variants
node scripts/benchmark-generation.mjs --out /mnt/project-files/benchmarks/$(date -u +%Y%m%dT%H%M)

# Two starter prompts only
node scripts/benchmark-generation.mjs --out /tmp/bench --prompts starters \
  --ids starter-florists,starter-local-services --limit 4
```

`--out` must be outside the repository. Rendering uses the preinstalled Playwright (`require("playwright")`); it is not a repository dependency. `--no-render` skips it.

## Limits

- Automated checks are not a quality score. Score the blind gallery with the rubric in `docs/V0.5.1-benchmark.md` and record it in `humanScore`.
- The render step is a development check: it disables scripts, refuses all requests and applies the product CSP, but it is not the network-namespace isolation the V0.5.1 audit protocol requires for formal baselines.
- Neurons are computed from reported token usage at the published rates in `MODELS`. Analytics totals may differ slightly and lag by minutes.
- Generations are single samples; differences of one or two runs are anecdotal.

## Tests

`tests/benchmark.test.mjs` covers the capacity decision (including fail-closed and reserve cases), neuron arithmetic, the analytics query, CSV and summary output, and prompt extraction. It uses no credentials or network.
