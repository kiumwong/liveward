import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { GEMINI_MODELS, createTestingModelsHttp, geminiTesting } from "../src/gemini-testing.mjs";
import { createCreationContract } from "../public/join/studio-join.mjs";
import { mapCreateOutcome, reasonCopy } from "../public/lw-create-progress.mjs";
import {
  createLandingCreateController,
  landingCreateMessage,
} from "../public/lw-landing-create.mjs";
import { createTestingModelsClient } from "../public/testing-models-client.mjs";

const origin = "https://studio.example";
const founder = "10000000-0000-4000-8000-000000000001";
const customer = "10000000-0000-4000-8000-000000000002";
const accountRef = "w1_" + "A".repeat(43);
const cookie = "__Host-liveward_session=" + "A".repeat(43);
const html =
  "<!doctype html><html><head><title>Studio</title></head><body><main><h1>Studio</h1></main></body></html>";
const env = {
  FOUNDER_ALLOWANCE_ACCOUNT_ID: founder,
  GEMINI_API_KEY: "test-key",
  GEMINI_IN_CREATE: "founder",
};
const binding = (accountId) => ({
  authorize: async () => ({
    status: "authenticated",
    accountId,
    accountRef,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  }),
});

function generation({ accountId = founder, settings = env, google } = {}) {
  const calls = { google: [], cloudflare: [], reserved: [], finished: [] };
  const handle = createAccountGenerationHttp({
    mode: "test",
    studioOrigin: origin,
    configuredModel: "@cf/google/gemma-4-26b-a4b-it",
    accountBinding: binding(accountId),
    ledger: {
      reserve: async (c) => {
        calls.reserved.push(c);
        return { ...c, day: "2027-01-01", status: "reserved" };
      },
      claim: async (c) => ({ ...c, status: "claimed" }),
      finish: async (c) => {
        calls.finished.push(c.terminal);
        return { ...c, status: "settled" };
      },
    },
    provider: {
      run: async (id) => {
        calls.cloudflare.push(id);
        return {
          choices: [{ finish_reason: "stop", message: { content: html } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        };
      },
    },
    gemini: geminiTesting(settings, async (url, init) => {
      calls.google.push({ url, init, body: JSON.parse(init.body) });
      return google
        ? google()
        : Response.json({ choices: [{ finish_reason: "stop", message: { content: html } }] });
    }),
    deliveryDb: {
      withSession: () => ({
        prepare: () => ({
          bind: (session_digest, account_id) => ({
            all: async () => ({
              success: true,
              results: [{ session_digest, account_id, expires_at: Date.now() + 60000 }],
            }),
          }),
        }),
      }),
    },
  });
  const send = async (data) =>
    (
      await handle(
        new Request(origin + "/api/generate", {
          method: "POST",
          headers: {
            Origin: origin,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
            "X-Liveward-Operation": crypto.randomUUID(),
            "X-Liveward-Account-Ref": accountRef,
            Cookie: cookie,
          },
          body: JSON.stringify({ prompt: "A bakery", ...data }),
        }),
      )
    ).json();
  return { calls, send };
}

test("the founder can generate with every listed Gemini model, outside the Cloudflare allowance", async () => {
  const g = generation();
  for (const { id } of GEMINI_MODELS)
    assert.equal((await g.send({ model: id })).status, "completed");
  assert.deepEqual(
    g.calls.google.map((c) => c.body.model),
    GEMINI_MODELS.map((m) => m.id),
  );
  const { url, init, body } = g.calls.google[0];
  assert.equal(new URL(url).hostname, "generativelanguage.googleapis.com");
  assert.equal(init.headers.Authorization, "Bearer test-key");
  assert.equal(body.max_tokens, 32768);
  assert.ok(g.calls.reserved.every((c) => c.neurons === 1));
  assert.deepEqual(g.calls.cloudflare, []);
});

test("no other account, and no one without the key, reaches Google", async () => {
  const other = generation({ accountId: customer });
  assert.equal((await other.send({ model: "gemini-3.6-flash" })).status, "forbidden");
  assert.deepEqual(other.calls.reserved, []);
  for (const settings of [
    { ...env, GEMINI_API_KEY: undefined },
    { GEMINI_API_KEY: "test-key", GEMINI_IN_CREATE: "founder" },
    { ...env, GEMINI_IN_CREATE: "off" },
    { ...env, GEMINI_IN_CREATE: undefined },
  ]) {
    const off = generation({ settings });
    assert.equal((await off.send({ model: "gemini-3.6-flash" })).status, "invalid_input");
  }
  // The ordinary models still work for everyone, and an existing page never goes to Google.
  assert.equal((await other.send({ model: "gpt" })).status, "completed");
  assert.deepEqual(other.calls.cloudflare, ["@cf/openai/gpt-oss-120b"]);
  const refine = generation();
  assert.equal((await refine.send({ model: "gemini-3.6-flash", html })).status, "invalid_input");
  assert.deepEqual([...other.calls.google, ...refine.calls.google], []);
});

test("a refused or dropped Gemini call ends the attempt instead of blocking the next Create", async () => {
  const busy = generation({ google: () => new Response("secret prompt", { status: 503 }) });
  assert.deepEqual(await busy.send({ model: "gemini-3.6-flash" }), {
    status: "failed_counted",
    reason: "ai_busy",
  });
  const dropped = generation({
    google: () => {
      throw Error("network");
    },
  });
  await dropped.send({ model: "gemini-3.6-flash" });
  assert.deepEqual(
    [...busy.calls.finished, ...dropped.calls.finished],
    ["failed_counted", "failed_counted"],
  );
});

test("a failed Gemini call says why, without the provider's words", async () => {
  const said = (content, finish_reason = "stop") =>
    Response.json({ choices: [{ finish_reason, message: { content } }] });
  for (const [reason, google] of [
    ["ai_quota", () => new Response("secret prompt", { status: 429 })],
    ["ai_model", () => new Response("secret prompt", { status: 404 })],
    ["ai_model", () => new Response("secret prompt", { status: 400 })],
    ["ai_error", () => new Response("secret prompt", { status: 500 })],
    ["ai_timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
    ["ai_length", () => said("<html>", "length")],
    ["ai_declined", () => said("", "content_filter")],
    ["ai_format", () => said("Here is your secret prompt")],
    ["ai_format", () => said(null)],
  ]) {
    const result = await generation({ google }).send({ model: "gemini-helium" });
    assert.deepEqual(result, { status: "failed_counted", reason });
    const view = mapCreateOutcome(result, { attemptId: "a" });
    assert.equal(view.counted, true);
    assert.equal(view.reason, reason);
    assert.match(reasonCopy(reason), /^Google.*counted against your allowance/);
  }
  // Nothing else can put a reason on the screen.
  const odd = { status: "failed_counted", reason: "constructor" };
  assert.equal(mapCreateOutcome(odd, { attemptId: "a" }).reason, "counted");
});

test("the extra models are listed for the founder only", async () => {
  const list = async (accountId, settings = env) => {
    const handle = createTestingModelsHttp({
      studioOrigin: origin,
      accountBinding: binding(accountId),
      gemini: geminiTesting(settings),
    });
    return createTestingModelsClient({
      getIdentity: () => ({
        status: "active",
        epoch: 1,
        accountRef,
        expiresAt: Date.now() + 60000,
      }),
      fetchFn: (path, init) => handle(new Request(origin + path, { headers: init.headers })),
    })();
  };
  const models = await list(founder);
  assert.equal(models.length, 7);
  assert.deepEqual(models[0], {
    id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    recommended: true,
  });
  assert.deepEqual(await list(customer), []);
  assert.deepEqual(await list(founder, {}), []);
});

test("Create sends the chosen model once, then returns refinement to the default", async () => {
  const model = { value: "auto", options: [{ value: "auto" }, { value: "gpt" }] };
  const boxes = { model, prompt: { value: "" }, title: { value: "" } };
  const sent = [];
  const contract = createCreationContract({
    submit: async () => {
      sent.push(model.value);
      return { status: "limit", reason: "shared_compute" };
    },
    quotaAdapter: {},
    appSeam: {},
    doc: { getElementById: (id) => boxes[id] ?? null },
    identityHolder: { get: () => ({ accountRef: "a", epoch: 1 }) },
  });
  let choice = "gpt";
  const controller = createLandingCreateController({
    creationContract: contract,
    getIdentity: () => ({ accountRef: "a", epoch: 1 }),
    getLandingState: () => ({ brief: "A bakery", model: choice, references: [] }),
  });
  const limited = await controller.create({ consent: true });
  assert.equal(model.value, "auto");
  assert.match(landingCreateMessage(limited), /left for this AI model/);
  assert.equal(mapCreateOutcome(limited, { attemptId: "a" }).limitScope, "model");
  choice = "auto";
  const shared = await controller.create({ consent: true });
  assert.equal(mapCreateOutcome(shared, { attemptId: "b" }).limitScope, "shared");
  choice = "not-offered";
  assert.equal((await controller.create({ consent: true })).counted, false);
  assert.deepEqual(sent, ["gpt", "auto"]);
});
