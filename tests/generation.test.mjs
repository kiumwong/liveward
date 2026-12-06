import test from "node:test";
import assert from "node:assert/strict";
import {
  MODELS,
  generateText,
  extractDocument,
  generationMessages,
  inferenceOptions,
  usageMetrics,
} from "../src/generation.mjs";
const html = "<!doctype html><html><body>OK</body></html>";
test("extracts complete document from prose and markdown", () =>
  assert.equal(
    extractDocument(
      "Here is your website:\n" +
        String.fromCharCode(96).repeat(3) +
        "html\n" +
        html +
        "\n" +
        String.fromCharCode(96).repeat(3),
    ),
    html,
  ));
test("rejects missing and ambiguous documents", () => {
  assert.throws(() => extractDocument("<html><body>partial"), { code: "incomplete_html" });
  assert.throws(() => extractDocument(html + html), { code: "incomplete_html" });
});
test("GLM dispatches documented max_completion_tokens with reasoning enabled; others keep max_tokens", () => {
  // Revision of the 2026-12-05 GLM fix: the founder reversed the
  // reasoning-off toggle (draft head fd323b12), so reasoning is preserved
  // and GLM gets a larger completion budget instead. The live provider
  // schema marks max_tokens as deprecated in favor of max_completion_tokens
  // ("An upper bound for the number of tokens that can be generated for a
  // completion", no stated maximum), so GLM sends max_completion_tokens:
  // 16384 and no max_tokens. No model sends a reasoning toggle. Gemma,
  // GPT-OSS and Qwen are byte-identical to main: max_tokens at their caps.
  const glm = inferenceOptions(MODELS.glm, []);
  assert.equal(glm.max_completion_tokens, 16384);
  assert.equal("max_tokens" in glm, false);
  assert.equal("chat_template_kwargs" in glm, false);
  for (const key of ["gemma", "gpt", "qwen"]) {
    const opts = inferenceOptions(MODELS[key], []);
    assert.equal(opts.max_tokens, MODELS[key].max);
    assert.equal("max_completion_tokens" in opts, false);
    assert.equal("chat_template_kwargs" in opts, false);
  }
});
test("GLM dispatch carries max_completion_tokens on a successful generation", async () => {
  let seen;
  let outputs = 0;
  const r = await generateText(
    {
      run: async (id, opts) => {
        seen = opts;
        return {
          choices: [{ finish_reason: "stop", message: { content: html } }],
          usage: { prompt_tokens: 1289, completion_tokens: 3200, total_tokens: 4489 },
        };
      },
    },
    MODELS.glm,
    [],
    () => {
      outputs += 1;
    },
  );
  assert.equal(r.html, html);
  assert.equal(seen.max_completion_tokens, 16384);
  assert.equal("max_tokens" in seen, false);
  assert.equal("chat_template_kwargs" in seen, false);
  // The "checking generated HTML" stage fires once, on a completed output.
  assert.equal(outputs, 1);
});
test("truncation detected using actual provider finish reason", async () => {
  let outputs = 0;
  await assert.rejects(
    generateText(
      {
        run: async () => ({
          choices: [{ finish_reason: "length", message: { content: "<html>" } }],
          usage: {
            prompt_tokens: 290,
            completion_tokens: 4096,
            total_tokens: 4386,
            neurons: 150.6894,
          },
        }),
      },
      MODELS.glm,
      [],
      () => {
        outputs += 1;
      },
    ),
    (e) => e.code === "truncated" && e.metrics.neurons === 150.6894,
  );
  // The "checking generated HTML" stage must not fire on a truncated run:
  // no complete HTML was produced to check, and announcing the stage first
  // made the truncation error look like a validation failure (the
  // founder's 2026-12-05 log showed exactly that).
  assert.equal(outputs, 0);
});
test("normalizes measured usage and preserves unknown metrics", () => {
  const m = usageMetrics(
    { usage: { prompt_tokens: 352, completion_tokens: 3943, total_tokens: 4295, neurons: 280.04 } },
    123,
  );
  assert.equal(m.totalTokens, 4295);
  assert.equal(m.neurons, 280.04);
  assert.equal(usageMetrics({}, 5).neurons, null);
});
test("reasoning model receives compact HTML instructions", () =>
  assert.match(generationMessages("test", null, MODELS.gpt)[0].content, /Keep reasoning brief/));
test("model-specific request caps and chat output", async () => {
  for (const model of Object.values(MODELS)) {
    const r = await generateText(
      {
        run: async (id, opts) => {
          assert.equal(id, model.id);
          // GLM sends its budget as the documented max_completion_tokens;
          // every other model keeps max_tokens.
          if (model.completionParam === "max_completion_tokens") {
            assert.equal(opts.max_completion_tokens, model.max);
            assert.equal("max_tokens" in opts, false);
          } else {
            assert.equal(opts.max_tokens, model.max);
            assert.equal("max_completion_tokens" in opts, false);
          }
          return {
            choices: [{ finish_reason: "stop", message: { content: html } }],
            usage: { prompt_tokens: 23, completion_tokens: 100, total_tokens: 123 },
          };
        },
      },
      model,
      [],
    );
    assert.equal(r.html, html);
    assert.equal(r.metrics.totalTokens, 123);
  }
});
test("quota and timeout errors are classified without exposing raw data", async () => {
  for (const [status, code] of [
    [429, "provider_limit"],
    [504, "provider_timeout"],
    [403, "model_unavailable"],
  ])
    await assert.rejects(
      generateText(
        {
          run: async () => {
            throw Object.assign(new Error("secret provider detail"), { status });
          },
        },
        MODELS.gpt,
        [],
      ),
      (e) => e.code === code && !e.message.includes("secret provider detail"),
    );
});
test("model refusal distinguished from empty content", async () => {
  await assert.rejects(
    generateText(
      { run: async () => ({ choices: [{ message: { refusal: "private detail" } }] }) },
      MODELS.gpt,
      [],
    ),
    { code: "model_refusal" },
  );
  await assert.rejects(generateText({ run: async () => ({ response: "" }) }, MODELS.qwen, []), {
    code: "empty_output",
  });
});

test("Gemma chat contract rejects refusal, truncation, malformed output and unknown usage", async () => {
  const good = {
    choices: [{ finish_reason: "stop", message: { content: html } }],
    usage: { prompt_tokens: 10, completion_tokens: 20 },
  };
  assert.equal((await generateText({ run: async () => good }, MODELS.gemma, [])).html, html);
  for (const [result, code] of [
    [{ choices: [{ finish_reason: "length", message: { content: html } }] }, "truncated"],
    [
      { choices: [{ finish_reason: "content_filter", message: { refusal: "refused" } }] },
      "model_refusal",
    ],
    [{ response: html }, "provider_contract"],
    [{ ...good, usage: undefined }, "usage_unknown"],
  ])
    await assert.rejects(generateText({ run: async () => result }, MODELS.gemma, []), { code });
});
