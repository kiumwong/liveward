import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { DatabaseSync } from "node:sqlite";
import {
  BEST_FIRST,
  GEMINI_MODELS,
  createTestingModelsHttp,
  geminiModel,
  geminiTesting,
  usedUp,
} from "../src/gemini-testing.mjs";
import { countModelRequest, readModelRequests } from "../src/model-usage.mjs";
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
  GEMINI_ADDED_MODELS: "gemma-4-31b-it,gemma-4-26b-a4b-it,antigravity-preview-09-2026",
};
const binding = (accountId) => ({
  authorize: async () => ({
    status: "authenticated",
    accountId,
    accountRef,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  }),
});

// Cloudflare adds the visitor's country; Node's Request has no such field.
const from = (country, request) => Object.defineProperty(request, "cf", { value: { country } });
const ask = (model = "gemini-3.6-flash") => ({ model, googleConsent: true });

// Google's three reply shapes, each holding the same page.
const googleSays = (url, content = html) => {
  if (url.endsWith(":generateContent"))
    return {
      candidates: [
        {
          finishReason: "STOP",
          content: { parts: [{ text: "secret thought", thought: true }, { text: content }] },
        },
      ],
    };
  if (url.endsWith("/interactions")) return { id: "run-1", status: "in_progress" };
  if (url.endsWith("/run-1"))
    return {
      id: "run-1",
      status: "completed",
      environment_id: "env-1",
      steps: [
        { type: "model_output", content: [{ type: "text", text: "Working on it" }] },
        { type: "model_output", content: [{ type: "text", text: content }] },
      ],
    };
  return { choices: [{ finish_reason: "stop", message: { content } }] };
};

let clock = 0;
function generation({
  accountId = founder,
  settings = env,
  google,
  countRequest,
  readRequests,
  country = "US",
} = {}) {
  const calls = { google: [], agent: [], cloudflare: [], reserved: [], finished: [] };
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
    gemini: geminiTesting(
      settings,
      async (url, init) => {
        if (!init.body) {
          calls.agent.push(init.method + " " + url.split("/v1beta/")[1]);
          if (init.method !== "GET") return new Response("");
        } else calls.google.push({ url, init, body: JSON.parse(init.body) });
        return google ? google(url, init) : Response.json(googleSays(url));
      },
      async (ms) => void (clock += ms),
      () => clock,
    ),
    countRequest,
    readRequests,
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
        from(
          country,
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
        ),
      )
    ).json();
  return { calls, send };
}

test("the founder can generate with every listed Gemini model, outside the Cloudflare allowance", async () => {
  const g = generation();
  for (const { id } of GEMINI_MODELS) assert.equal((await g.send(ask(id))).status, "completed");
  assert.deepEqual(
    g.calls.google.map(
      (c) => c.body.model ?? c.body.agent ?? /models\/(.+):/.exec(new URL(c.url).pathname)[1],
    ),
    GEMINI_MODELS.map((m) => m.id),
  );
  const { url, init, body } = g.calls.google[0];
  assert.equal(new URL(url).hostname, "generativelanguage.googleapis.com");
  assert.equal(init.headers.Authorization, "Bearer test-key");
  assert.equal(body.max_tokens, 32768);
  assert.ok(g.calls.reserved.every((c) => c.neurons === 1));
  assert.deepEqual(g.calls.cloudflare, []);
  for (const call of g.calls.google) assert.ok(!call.url.includes("test-key"));
  const gemma = g.calls.google.find((c) => c.url.includes("gemma-4-31b-it"));
  assert.equal(gemma.init.headers["x-goog-api-key"], "test-key");
  assert.equal(gemma.body.generationConfig.thinkingConfig.thinkingLevel, "minimal");
  // The agent has no web tool and no network, and what it leaves at Google is deleted.
  const agent = g.calls.google.at(-1).body;
  assert.match(agent.input, /A bakery/);
  assert.deepEqual(agent.tools, [{ type: "code_execution" }]);
  assert.deepEqual(agent.environment, { type: "remote", network: "disabled" });
  assert.deepEqual(g.calls.agent, [
    "GET interactions/run-1",
    "DELETE interactions/run-1",
    "DELETE environments/env-1",
  ]);
});

test("an Antigravity run that takes too long is stopped, and deleted only once it ended", async () => {
  const late = async (statusAfterCancel, dropped = () => false) => {
    let status = "in_progress";
    let checks = 0;
    const g = generation({
      google: (url) => {
        if (url.endsWith("/run-1") && dropped(++checks)) return new Response("", { status: 503 });
        return Response.json({ id: "run-1", status });
      },
    });
    const push = g.calls.agent.push.bind(g.calls.agent);
    g.calls.agent.push = (call) => {
      if (call.endsWith("/cancel")) status = statusAfterCancel;
      return push(call);
    };
    const result = await g.send(ask("antigravity-preview-09-2026"));
    assert.deepEqual(result, { status: "failed_counted", reason: "ai_timeout" });
    assert.equal(g.calls.google.length, 1, "never sent twice");
    return g.calls.agent;
  };
  const stopped = await late("cancelled", (n) => n === 2);
  assert.equal(stopped.filter((c) => c.startsWith("GET")).length, 31);
  assert.deepEqual(stopped.slice(-3), [
    "POST interactions/run-1/cancel",
    "GET interactions/run-1",
    "DELETE interactions/run-1",
  ]);
  const unconfirmed = await late("in_progress");
  assert.ok(unconfirmed.includes("POST interactions/run-1/cancel"));
  assert.ok(!unconfirmed.some((c) => c.startsWith("DELETE")));
});

test("a Gemma or Antigravity reply that isn't a finished page says why", async () => {
  for (const [model, data, reason] of [
    ["gemma-4-31b-it", { candidates: [{ finishReason: "MAX_TOKENS" }] }, "ai_length"],
    ["gemma-4-31b-it", { candidates: [{ finishReason: "SAFETY" }] }, "ai_declined"],
    ["gemma-4-31b-it", { promptFeedback: { blockReason: "OTHER" } }, "ai_declined"],
    ["gemma-4-31b-it", { candidates: [{ finishReason: "OTHER" }] }, "ai_error"],
    ["antigravity-preview-09-2026", { id: "run-1", status: "incomplete" }, "ai_length"],
    ["antigravity-preview-09-2026", { id: "run-1", status: "failed" }, "ai_error"],
    ["antigravity-preview-09-2026", { id: "run-1", status: "completed" }, "ai_format"],
    ["antigravity-preview-09-2026", { id: "../x", status: "completed" }, "ai_error"],
  ]) {
    const g = generation({ google: () => Response.json(data) });
    assert.deepEqual(await g.send(ask(model)), { status: "failed_counted", reason });
  }
});

// Just enough of D1 over SQLite for the one counter table.
function counterDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE generation_quota (day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: () => sqlite.prepare(sql).run(...args),
  });
  return {
    sqlite,
    prepare: (sql) => statement(sql),
    batch: async (all) => all.map((s) => s.run()),
  };
}

test("requests are counted per model for every account, and restart at each provider's midnight", async () => {
  const db = counterDb();
  let now = Date.parse("2027-01-02T03:00:00Z"); // 7 PM Jan 1, Pacific
  const countRequest = (id) => countModelRequest(db, id, { now });
  await generation({ countRequest }).send(ask());
  const busy = () => new Response("", { status: 503 });
  await generation({ countRequest, google: busy }).send(ask());
  await generation({ countRequest, accountId: customer }).send({});
  await generation({ countRequest, accountId: customer }).send({ html }); // a refinement
  await generation({ countRequest, accountId: customer }).send(ask());
  let used = await readModelRequests(db, now);
  assert.deepEqual(
    [...used].filter(([, n]) => n),
    [
      ["gemma", 2],
      ["gemini-3.6-flash", 2],
    ],
  );
  now = Date.parse("2027-01-02T09:00:00Z"); // after midnight Pacific
  used = await readModelRequests(db, now);
  assert.equal(used.get("gemini-3.6-flash"), 0);
  assert.equal(used.get("gemma"), 2);
  db.sqlite.exec("INSERT INTO generation_quota VALUES ('2027-01-02',5),('!photo:2027-01-02',7)");
  await countRequest("gemini-helium");
  assert.deepEqual(
    db.sqlite
      .prepare("SELECT day FROM generation_quota ORDER BY day")
      .all()
      .map((r) => r.day),
    [
      "!model:2027-01-02:@cf/google/gemma-4-26b-a4b-it",
      "!model:2027-01-02:gemini-helium",
      "!photo:2027-01-02",
      "2027-01-02",
    ],
  );
  // A damaged count is unknown, never 0.
  db.sqlite.exec("UPDATE generation_quota SET count='x' WHERE day LIKE '!model:%helium'");
  assert.equal((await readModelRequests(db, now)).get("gemini-helium"), null);
  assert.equal(await readModelRequests({}, now), null);
  // While the source is frozen or replaced, nothing is counted.
  const sourceFence = { sourceId: founder, incarnation: customer };
  db.sqlite.exec(`CREATE TABLE deployment_identity (singleton, restore_ready, id);
    CREATE TABLE workspace_erasure_authority (singleton, source_id, incarnation);
    INSERT INTO deployment_identity VALUES (1, 1, '${sourceFence.sourceId}');
    INSERT INTO workspace_erasure_authority VALUES (1, '${sourceFence.sourceId}', '${sourceFence.incarnation}')`);
  const lite = async () => (await readModelRequests(db, now)).get("gemini-3.5-flash-lite");
  await countModelRequest(db, "gemini-3.5-flash-lite", { now, sourceFence });
  assert.equal(await lite(), 1);
  db.sqlite.exec("UPDATE deployment_identity SET restore_ready=0");
  await countModelRequest(db, "gemini-3.5-flash-lite", { now, sourceFence });
  assert.equal(await lite(), 1);
  // A count that can't be written never costs the person their page.
  const broken = generation({ countRequest: () => Promise.reject(Error("down")) });
  assert.equal((await broken.send(ask())).status, "completed");
});

test("no other account, and no one without the key, reaches Google", async () => {
  const other = generation({ accountId: customer });
  assert.equal((await other.send(ask())).status, "forbidden");
  assert.deepEqual(other.calls.reserved, []);
  for (const settings of [
    { ...env, GEMINI_API_KEY: undefined },
    { GEMINI_API_KEY: "test-key", GEMINI_IN_CREATE: "founder" },
    { ...env, GEMINI_IN_CREATE: "off" },
    { ...env, GEMINI_IN_CREATE: undefined },
  ]) {
    const off = generation({ settings });
    assert.equal((await off.send(ask())).status, "invalid_input");
  }
  // The ordinary models still work for everyone, and an existing page never goes to Google.
  assert.equal((await other.send({ model: "gpt" })).status, "completed");
  assert.deepEqual(other.calls.cloudflare, ["@cf/openai/gpt-oss-120b"]);
  const refine = generation();
  assert.equal((await refine.send({ ...ask(), html })).status, "invalid_input");
  assert.deepEqual([...other.calls.google, ...refine.calls.google], []);
});

test("a refused or dropped Gemini call ends the attempt instead of blocking the next Create", async () => {
  const busy = generation({ google: () => new Response("secret prompt", { status: 503 }) });
  assert.deepEqual(await busy.send(ask()), {
    status: "failed_counted",
    reason: "ai_busy",
  });
  const dropped = generation({
    google: () => {
      throw Error("network");
    },
  });
  await dropped.send(ask());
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
    const result = await generation({ google }).send(ask("gemini-helium"));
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
  const list = async (accountId, settings = env, country = "US", used = 3) => {
    const handle = createTestingModelsHttp({
      studioOrigin: origin,
      accountBinding: binding(accountId),
      gemini: geminiTesting(settings),
      readRequests: async () => new Map([["gemini-3.6-flash", used]]),
      readLeft: async () => 197,
      builtIn: [{ id: "gemma", label: "Gemma 4 26B" }],
    });
    return createTestingModelsClient({
      getIdentity: () => ({
        status: "active",
        epoch: 1,
        accountRef,
        expiresAt: Date.now() + 60000,
      }),
      fetchFn: (path, init) =>
        handle(from(country, new Request(origin + path, { headers: init.headers }))),
    })();
  };
  const models = await list(founder);
  assert.equal(models.length, 11); // one of Create's own, for its count
  assert.deepEqual(models[0], {
    id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    perDay: 20,
    used: 3,
    left: 197,
    recommended: true,
    best: true,
  });
  assert.deepEqual(models.at(-1), { id: "gemma", label: "Gemma 4 26B", builtIn: true, used: null });
  assert.deepEqual(await list(customer), []);
  assert.deepEqual(await list(founder, {}), []);
  // A newer model is neither listed nor run until the setting names it.
  const settings = { ...env, GEMINI_ADDED_MODELS: undefined };
  assert.equal((await list(founder, settings)).length, 8);
  const off = generation({ settings });
  assert.equal((await off.send(ask("gemma-4-31b-it"))).status, "invalid_input");
  assert.equal((await off.send(ask("antigravity-preview-09-2026"))).status, "invalid_input");
  assert.deepEqual([...off.calls.google, ...off.calls.reserved], []);
  // Opened to everyone: other accounts see no counts, and no model that is used up.
  const open = { ...env, GEMINI_IN_CREATE: "everyone" };
  assert.deepEqual((await list(customer, open))[0], {
    id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    recommended: true,
    best: true,
  });
  assert.equal((await list(customer, open)).length, 9);
  // Antigravity stays with the founder.
  assert.ok(!(await list(customer, open)).some((m) => m.id.startsWith("antigravity-")));
  assert.equal((await list(customer, open, "US", 20)).length, 8);
  assert.equal((await list(founder, open, "US", 20)).length, 11);
  assert.deepEqual(await list(customer, open, "FR"), []);
  // Gemma 4 26B is the last resort, so "best" stays while anything is left.
  const only = new Map(GEMINI_MODELS.map((m) => [m.id, m.perDay]));
  only.delete("gemma-4-26b-a4b-it");
  const last = BEST_FIRST.find((id) => !usedUp(geminiModel(id), only));
  assert.equal(last, "gemma-4-26b-a4b-it");
  // The better models go first; when one runs out, the next takes its place.
  const best = async (...args) => (await list(...args)).filter((m) => m.best).map((m) => m.id);
  assert.deepEqual(await best(customer, open, "US", 20), ["gemini-3.8-flash"]);
  assert.deepEqual(await best(founder, open, "US", 20), ["gemini-3.8-flash"]);
});

test("opened to everyone, Google needs agreement to each request, an allowed country and free requests", async () => {
  const settings = { ...env, GEMINI_IN_CREATE: "everyone" };
  const ok = generation({ accountId: customer, settings });
  assert.equal((await ok.send(ask())).status, "completed");
  assert.equal((await ok.send(ask("antigravity-preview-09-2026"))).status, "forbidden");
  assert.equal((await ok.send({ model: "gemini-3.6-flash" })).status, "forbidden");
  assert.equal((await ok.send({ ...ask(), googleConsent: "yes" })).status, "invalid_input");
  assert.equal((await ok.send({ model: "gpt", googleConsent: true })).status, "invalid_input");
  assert.equal(ok.calls.google.length, 1);
  for (const country of ["DE", "GB", "CH", "NO", "RE", "CN", "XX", "T1", undefined])
    for (const accountId of [customer, founder]) {
      // null, not undefined: undefined would take the helper's default country.
      const g = generation({ accountId, settings, country: country ?? null });
      assert.equal((await g.send(ask())).status, "forbidden", String(country));
      assert.deepEqual([...g.calls.google, ...g.calls.reserved], []);
    }
  const readRequests = async () => new Map([["gemini-3.6-flash", 20]]);
  const full = generation({ accountId: customer, settings, readRequests });
  const refused = await full.send(ask());
  assert.deepEqual(refused, { status: "limit", reason: "model_used_up" });
  // Only that model is out: no reset to wait for, and another one is offered.
  const shown = mapCreateOutcome(refused, { attemptId: "a" });
  assert.deepEqual(
    [shown.reason, shown.counted, shown.retryAllowed],
    ["model-used-up", false, false],
  );
  assert.match(landingCreateMessage(refused), /no free requests left today.*another AI model/);
  assert.deepEqual([...full.calls.google, ...full.calls.reserved], []);
  assert.equal((await full.send(ask("gemini-helium"))).status, "completed");
  const unread = generation({ accountId: customer, settings, readRequests: async () => null });
  assert.equal((await unread.send(ask())).status, "completed");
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
