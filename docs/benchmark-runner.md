# Generation benchmark runner

`scripts/benchmark-generation.mjs` compares website generation between git refs (for example `main` and a PR branch) on real Workers AI output, within a fixed free-tier budget. It is an operator tool for engineering work on prompts, repair and fonts. It never runs in CI and is not part of the deployed Worker.

Authoring agent: Claude (PR #139). Status: draft.

## What it does

1. Checks out each ref into a temporary `git worktree` and loads that ref's own `src/generation.mjs` in a separate child process (`scripts/benchmark/variant-worker.mjs`), so every variant uses its exact prompt, model registry, repair and font code. The freeform generation architecture is unchanged; the child calls the same `generationMessages`, `dispatchBound` and `generateText` the Worker uses.
2. Plans the generations, interleaving variants per prompt (A, B, A, B…) so an early stop still leaves comparable pairs, and prints each call's worst-case neuron bound.
3. Before every call, reads the account's Workers AI neurons used since 00:00 UTC from the GraphQL analytics API and refuses the call if its worst-case bound would exceed the run budget, or the daily free allowance minus a reserve kept for the production app. Analytics lags, so the run's own spend is added when larger. Unknown usage stops the run.
4. Calls `POST /accounts/{id}/ai/run/{model}` once per generation, only through the dispatch gate (below). No retries. A quota, rate-limit, authorization or gate refusal stops the run.
5. Renders each successful document in Chromium with JavaScript disabled, every network request refused and the product `CONTENT_CSP` applied, at 1440×900 and 390×844, and records horizontal overflow, h1 count, sections, broken in-page anchors and images missing alt.
6. Writes, under `--out`:
   - `results.json`: run metadata (refs, commit SHAs, prompt versions, budget, every capacity check) and one row per generation.
   - `results.csv`: the same rows with an empty `humanScore` column for blinded scoring.
   - `summary.md`: per-variant and per-generation tables. It reveals the variants, so read it after scoring.
   - `index.html` and `screens/`: a blind gallery of desktop and mobile screenshots, labelled with shuffled blind ids (`s01`…). The shuffle seed is in `results.json`.
   - `html/`: the repaired documents, named by blind id.

Each row records model, ref, prompt version (a hash of the shared system prompt), the hashes of that job's exact system prompt (including photo hints) and user prompt (including starter wording), prompt id, status or error code, latency, input and output tokens, neurons, document size, embedded heading fonts, curated photos used, repair counts and the browser checks.

## Isolation of benchmarked code

Branch code is untrusted input to the runner, so it never runs in the process that holds the token:

- Each variant runs in a child process started with every credential-like variable removed (`CLOUDFLARE_*` and any name containing TOKEN, SECRET, PASSWORD, API_KEY, CREDENTIAL or AUTH). The child has no network role: its provider asks the parent over IPC, and the parent calls only the planned model's `ai/run` endpoint with the planned model id.
- Only commits that are on an `origin` branch (pushed, reviewable code) are accepted. `--allow-local` accepts your own unpushed commits.
- Residual risk: the child runs as the same OS user, so it is not a sandbox against deliberately malicious code (it could, for example, read other processes' files). Benchmark only branches from trusted contributors, and review a branch before running it.

## Attempt ledger and dispatch gate

The founder-approved screening pilot allows **eight attempts in total**, not eight per run. `--ledger <file>` names the pilot's attempt ledger; it is required for live runs and must be outside the repository. Use one ledger per approved pilot and keep it with the results (for example `/mnt/project-files/benchmarks/<pilot>/ledger.json`).

Every outbound call goes through `scripts/benchmark/gate.mjs`:

- The runner authorizes a job only after its capacity check passes. The child process can call the provider only while that job runs, and only once: a second call for the same job is refused.
- The runner hashes the job's exact messages at planning time and derives the worst-case bound itself, with its own model registry. At dispatch it refuses any request whose model, messages or completion cap differ, or whose bound exceeds the checked one.
- Before the call, the attempt is written to the ledger under a lock file. When the ledger already holds eight attempts, the call is refused without reaching the provider. Failed calls stay counted, and a call interrupted by a crash or restart stays counted as `dispatched`.
- The count lives in the file, so it survives restarts, and the lock serializes concurrent runs on the same ledger. A ledger's limit can only be lowered, never raised above eight.
- If a run dies while holding the lock, later runs stop with a message naming the lock file; delete it only when no run is active.

A new pilot (a new ledger) needs its own founder approval.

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

Overrides can only make a run stricter: `--run-budget` above 3,000, `--reserve` below 5,000, `--daily-free` above 10,000 or `--limit` above 8 are refused, so a typo cannot spend the production reserve.

A Gemma generation is bounded at about 260–300 neurons, so the default run (8 calls) commits at most about 2,300 neurons and leaves at least 5,000 of the 10,000 free daily neurons for production. Workers AI on the free plan stops at the daily allowance rather than billing, and the runner stops well before it.

## Credentials

The runner needs a dedicated Cloudflare API token, separate from production secrets, with only:

- Account › Workers AI › Read (runs models)
- Account › Account Analytics › Read (reads today's usage)

scoped to the Liveward account. The token is read from `CLOUDFLARE_AI_TOKEN`. It is never printed, logged, passed to variant processes or written to the results. Never commit it, paste it into chat or store it in the repository. The account id comes from `CLOUDFLARE_ACCOUNT_ID`, or else from the token when it can see exactly one account; nothing account-specific is hard-coded.

## Usage

```sh
# Plan only: no network, prints worst-case bounds and the ledger's remaining attempts
node scripts/benchmark-generation.mjs --out /tmp/bench --ledger /mnt/project-files/benchmarks/pilot/ledger.json --dry-run

# main vs this branch, 4 fixed prompts × 2 variants
node scripts/benchmark-generation.mjs --ledger /mnt/project-files/benchmarks/pilot/ledger.json \
  --out /mnt/project-files/benchmarks/pilot/$(date -u +%Y%m%dT%H%M)

# Two starter prompts only
node scripts/benchmark-generation.mjs --ledger /mnt/project-files/benchmarks/pilot/ledger.json \
  --out /tmp/bench --prompts starters --ids starter-florists,starter-local-services --limit 4
```

`--out` must be outside the repository. Rendering uses the preinstalled Playwright (`require("playwright")`); it is not a repository dependency. `--no-render` skips it.

## Retention

Benchmark outputs (HTML, screenshots, results) are working material, not records. `results.json` carries an `expiresAt` 30 days after the run; delete the run's `--out` directory by then (`rm -rf <out>`). Results are written after every generation, so an interrupted run keeps what it measured. The ledger holds no prompts, HTML or credentials, only attempt metadata, and is kept as the pilot's audit record.

## Limits

- Automated checks are not a quality score. Score the blind gallery with the rubric in `docs/V0.5.1-benchmark.md` and record it in `humanScore`.
- The render step is a development check: it disables scripts, refuses all requests and applies the product CSP, but it is not the network-namespace isolation the V0.5.1 audit protocol requires for formal baselines.
- Analytics lags by a few minutes, so production generations during a run are not seen at once. The 5,000-neuron reserve (about 17 worst-case production generations) absorbs that lag.
- Neurons are computed from reported token usage at the published rates in `MODELS`. Analytics totals may differ slightly and lag by minutes.
- Generations are single samples; differences of one or two runs are anecdotal.

## Tests

`tests/benchmark-gate.test.mjs` shows that a duplicate dispatch, an unauthorized or altered request, a ninth attempt (including after a restart), a raised ledger limit and a held lock never reach the provider, and that failed and interrupted attempts stay counted. `tests/benchmark.test.mjs` covers the capacity decision (including fail-closed and reserve cases), neuron arithmetic, the analytics query, CSV and summary output, and prompt extraction. It uses no credentials or network.
