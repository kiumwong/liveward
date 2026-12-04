import test from "node:test";
import assert from "node:assert/strict";
import { createWorkersAiProvider } from "../scripts/benchmark/provider.mjs";
import { TOKEN } from "./benchmark-helpers.mjs";

const ACCOUNT_ID = "3ebd6e1ef3ec9a510212708e40c49302";

test("provider unwraps the Workers AI envelope and calls the API once", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        result: { response: "<html></html>", usage: { total_tokens: 10 } },
      }),
    };
  };
  const provider = createWorkersAiProvider({ fetchImpl, token: TOKEN, accountId: ACCOUNT_ID });
  const result = await provider.run("@cf/qwen/qwen2.5-coder-32b-instruct", {
    messages: [],
    max_tokens: 6144,
  });
  assert.equal(result.response, "<html></html>");
  assert.equal(result.usage.total_tokens, 10);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, new RegExp(`/accounts/${ACCOUNT_ID}/ai/run/`));
  assert.match(calls[0].url, /qwen2\.5-coder-32b-instruct/);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].options.method, "POST");
  // No retry: a failed call surfaces once.
  const failing = async () => ({
    ok: false,
    status: 429,
    json: async () => ({ success: false, errors: [{ message: "rate limited" }] }),
  });
  const failingProvider = createWorkersAiProvider({
    fetchImpl: failing,
    token: TOKEN,
    accountId: ACCOUNT_ID,
  });
  await assert.rejects(
    () => failingProvider.run("@cf/qwen/qwen2.5-coder-32b-instruct", {}),
    (error) => {
      assert.equal(error.status, 429);
      assert.match(error.message, /rate limited/);
      return true;
    },
  );
});

test("provider refuses to construct without a credential or account", () => {
  assert.throws(
    () => createWorkersAiProvider({ token: "", accountId: ACCOUNT_ID }),
    /credential is required/,
  );
  assert.throws(
    () => createWorkersAiProvider({ token: TOKEN, accountId: "" }),
    /account id is required/,
  );
});
