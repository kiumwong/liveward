# Model catalog (issue #33)

Central registry: `src/generation.mjs` `MODELS`. The Studio selector
(`public/index.html` `#model`) lists every registry key plus `auto`; the API
accepts the same keys plus `auto`/omitted. Unknown keys are rejected with
400 and no silent fallback. The configured default comes from the `AI_MODEL`
var; when it names no registry model, the code default applies.

## Default

**Gemma 4 26B (`@cf/google/gemma-4-26b-a4b-it`)** is the effective default:
code fallback (`DEFAULT_MODEL`), `wrangler.jsonc` `vars.AI_MODEL`, the Studio
`auto` label ("Default · Gemma 4 (Recommended)"), and this document.

Caveat: `wrangler.jsonc` sets `keep_vars: true`, so a dashboard `AI_MODEL`
override (if one exists) wins over the file on deploy. The deployed override
value could not be read during this change (the Worker settings read was
never approved in time), so after deployment the founder should confirm the
live selector shows Gemma as the default; if it still shows Qwen, remove or
update the dashboard override. Qwen 2.5 Coder stays explicitly selectable
as the benchmark control.

## Verified registry (2026-12-04)

Verified against the live Workers AI account catalog
(`GET /accounts/{id}/ai/models/search`, 25 Text Generation models) and the
published pricing page (updated 2026-11-18; free allocation 10,000
Neurons/day). Deprecation status checked against the 2026-11-05 changelog
(deprecation date Nov 20, 2026). Full per-model evidence and the exclusion
list live in `~/workspace/liveward/model-inventory-33.md` (working notes, not
in the repo).

| Key             | Model ID                                     | Context | Reasoning | max_tokens | Neurons / M in / out |
| --------------- | -------------------------------------------- | ------- | --------- | ---------- | -------------------- |
| gemma (default) | @cf/google/gemma-4-26b-a4b-it                | 256,000 | yes       | 8192       | 9,091 / 27,273       |
| qwen (control)  | @cf/qwen/qwen2.5-coder-32b-instruct          | 32,768  | no        | 6144       | 60,000 / 90,909      |
| qwen38          | @cf/qwen/qwen3.8-27b                         | 262,144 | yes       | 8192       | 40,909 / 290,909     |
| gpt             | @cf/openai/gpt-oss-120b                      | 128,000 | yes       | 8192       | 31,818 / 68,182      |
| gpt20           | @cf/openai/gpt-oss-20b                       | 128,000 | yes       | 8192       | 18,182 / 27,273      |
| glm             | @cf/zai-org/glm-4.7-flash                    | 131,072 | yes       | 8192       | 5,500 / 36,400       |
| llama33         | @cf/meta/llama-3.3-70b-instruct-fp8-fast     | 24,000  | no        | 8192       | 26,668 / 204,805     |
| llama32         | @cf/meta/llama-3.2-11b-vision-instruct       | 128,000 | no        | 8192       | 4,410 / 61,493       |
| llama4          | @cf/meta/llama-4-scout-17b-16e-instruct      | 131,000 | no        | 8192       | 24,545 / 77,273      |
| mistral         | @cf/mistralai/mistral-small-3.1-24b-instruct | 128,000 | no        | 8192       | 31,876 / 50,488      |
| granite         | @cf/ibm-granite/granite-4.0-h-micro          | 131,000 | no        | 8192       | 1,542 / 10,158       |
| sealion         | @cf/aisingapore/gemma-sea-lion-v4-27b-it     | 128,000 | no        | 8192       | 31,876 / 50,488      |

Style: reasoning models get the compact final-document instructions
("concise"); the rest keep the code profile. No reasoning-effort parameter
is sent (V0.2.1: no undocumented reasoning flags; reasoning is not forcibly
disabled — each model runs its default reasoning behavior).

## Cost bounds

`maxNeurons(model, inputTokens)` in `src/generation.mjs` gives the
conservative worst-case neuron cost of one attempt: the caller-supplied
input estimate (system + reference context + provider overhead) at the input
rate, plus the full output cap at the output rate. Reasoning tokens are
billed as output tokens, so for reasoning models the output term already
covers `maxReasoningTokens` (= `max`); non-reasoning models record 0.

Worst case at the caps (10,000-token input estimate): Qwen 3.8 is the most
expensive at ~2,793 neurons per attempt (2,383 output + 409 input);
Gemma 4 is ~315. A full day of 10 max-cost attempts stays inside the 10,000
free daily neuron allowance for most models, but not for three: Qwen 3.8
(~27,930/day), Llama 3.3 (~19,450/day), and Qwen 2.5 Coder (~11,590/day) —
the benchmark control itself. The benchmark manifest must use the
per-model bound, never a typical-use estimate.

## Known limits

- Llama 3.3 70B has the smallest context window (24,000 tokens). A refine
  with a near-maximum 48,000-character HTML input plus a long prompt can
  approach it; the provider then fails the request and the Worker reports a
  provider error. No input truncation is applied.
- Model input/output schemas (including the exact `reasoning_effort`
  parameter shape) were not fetched during verification; the registry sends
  only `{messages, max_tokens}`, as before.
- Catalog availability is not a quality claim: no live generation was run
  for any model in this change, and none is authorized until the benchmark
  gates pass.

## Exclusions (summary)

Deprecated Nov 20, 2026: `@cf/qwen/qwen3-30b-a3b-fp8` (absent from the
account catalog despite the pricing page retaining the ID), GLM 5.2,
GLM 5.3-flash, DeepSeek R1 distill, DeepSeek V4 Pro/Flash-0731, QwQ-32B,
Kimi K2.6/2.7, Llama 3.2 1B/3B, Llama 3.1 8B FP8. Out of scope or
specialized (not enabled): GLM 5.3 and DeepSeek V4.1 Flash (frontier-priced),
Inkling 2 Small, Apertus, EuroLLM, PhoneLLM (unknown-rate or unvetted),
Llama Guard 3 and the Clef/Clairic decision models (specialized), all
embedding/image/audio/translation/classification models.
