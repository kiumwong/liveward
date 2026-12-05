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
test("reasoning-off models disable thinking at dispatch; others send no toggle", () => {
  // Regression test for the 2026-12-05 GLM truncation failures: both GLM
  // attempts consumed exactly 8192 output tokens and failed with
  // finish_reason "length" because reasoning shared the output cap. GLM and
  // Gemma expose the documented chat_template_kwargs.enable_thinking field
  // (reasoning default-on but not mandatory), so dispatch disables it and
  // the cap is spent on the document. GPT-OSS cannot disable reasoning
  // ("Reasoning cannot be disabled" in its schema) and Qwen does not
  // reason, so neither sends the field.
  for (const key of ["glm", "gemma"]) {
    const opts = inferenceOptions(MODELS[key], []);
    assert.equal(opts.max_tokens, 8192);
    assert.deepEqual(opts.chat_template_kwargs, { enable_thinking: false });
  }
  for (const key of ["gpt", "qwen"]) {
    const opts = inferenceOptions(MODELS[key], []);
    assert.equal(opts.max_tokens, MODELS[key].max);
    assert.equal("chat_template_kwargs" in opts, false);
  }
  // The toggle is copied: mutating a dispatched options object must not
  // change the frozen registry for later dispatches.
  const opts = inferenceOptions(MODELS.glm, []);
  opts.chat_template_kwargs.enable_thinking = true;
  assert.deepEqual(MODELS.glm.chatTemplateKwargs, { enable_thinking: false });
  assert.deepEqual(inferenceOptions(MODELS.glm, []).chat_template_kwargs, {
    enable_thinking: false,
  });
});
test("GLM dispatch carries the reasoning-off toggle on a successful generation", async () => {
  let seen;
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
  );
  assert.equal(r.html, html);
  assert.deepEqual(seen.chat_template_kwargs, { enable_thinking: false });
  assert.equal(seen.max_tokens, 8192);
});
test("truncation detected using actual provider finish reason", async () => {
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
    ),
    (e) => e.code === "truncated" && e.metrics.neurons === 150.6894,
  );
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
          assert.equal(opts.max_tokens, model.max);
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
