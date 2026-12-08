import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import {
  FALLBACK_PROVIDERS,
  enabledFallbacks,
  reserveFallback,
  reserveFirstFallback,
  tokenBound,
  fallbackRunner,
  validProviderResponse,
  TERMS_MAX_AGE_DAYS,
  MAX_RESPONSE_BYTES,
} from "../src/providers.mjs";
import { quotaExhaustion } from "../src/worker.mjs";

const secret = "a".repeat(40);
const key = "k".repeat(32);
const html = "<!doctype html><html><body><h1>Fallback</h1></body></html>";
const cerebras = FALLBACK_PROVIDERS.cerebras;

function sqliteDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          const named = Object.fromEntries(args.map((v, i) => [i + 1, v]));
          return {
            all: async () => ({ success: true, results: sqlite.prepare(sql).all(named) }),
            run: async () => ({ success: true }),
            first: async () => sqlite.prepare(sql).get(named) ?? null,
          };
        },
        all: async () => ({ success: true, results: sqlite.prepare(sql).all() }),
        run: async () => ({ success: true }),
        first: async () => null,
      };
    },
  };
  return { sqlite, db };
}

// Fixed clock: the terms freshness check makes real time matter.
const NOW = Date.parse("2026-12-08T12:00:30Z");
const DAY = "2026-12-08";
const ACTIVE = "cerebras@2026-12-08";
const ok200 = (
  content = html,
  finish = "stop",
  usage = { prompt_tokens: 900, completion_tokens: 400, total_tokens: 1300 },
) =>
  new Response(
    JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }], usage }),
    {
      status: 200,
    },
  );

test("only founder-activated providers with a key, fresh terms and acceptable terms are enabled", () => {
  const env = { FALLBACK_PROVIDERS: ACTIVE, CEREBRAS_API_KEY: key };
  assert.deepEqual(enabledFallbacks({}, NOW), []);
  assert.deepEqual(enabledFallbacks({ CEREBRAS_API_KEY: key }, NOW), []);
  assert.deepEqual(enabledFallbacks({ ...env, CEREBRAS_API_KEY: "short" }, NOW), []);
  // Listing without a dated founder activation is not enough.
  assert.deepEqual(enabledFallbacks({ ...env, FALLBACK_PROVIDERS: "cerebras" }, NOW), []);
  // Activation before the terms check, in the future, or malformed is refused.
  for (const bad of [
    "cerebras@2026-12-01",
    "cerebras@2026-12-09",
    "cerebras@yesterday",
    "cerebras@2026-12-08@x",
  ])
    assert.deepEqual(enabledFallbacks({ ...env, FALLBACK_PROVIDERS: bad }, NOW), [], bad);
  assert.deepEqual(
    enabledFallbacks({ ...env, FALLBACK_PROVIDERS: "gemini@2026-12-08, " + ACTIVE }, NOW),
    [cerebras],
  );
  assert.deepEqual(enabledFallbacks(env, NOW), [cerebras]);
  // Terms older than the freshness window disable the provider until rechecked.
  const stale = Date.parse(cerebras.terms.checked) + (TERMS_MAX_AGE_DAYS + 1) * 86400000;
  assert.deepEqual(enabledFallbacks(env, stale), []);
  for (const p of Object.values(FALLBACK_PROVIDERS)) {
    assert.equal(p.terms.trainsOnData, false);
    assert.equal(p.terms.commercialUse, true);
    assert.equal(p.terms.regionBlock, null);
    assert.match(p.endpoint, /^https:\/\//);
  }
});

test("fallback ledger enforces daily budgets and fails closed", async () => {
  const { sqlite, db } = sqliteDb();
  const r1 = await reserveFallback(db, cerebras, NOW, 20000);
  assert.deepEqual(r1, { provider: "cerebras", requests: 1, tokens: 20000 });
  assert.equal(await reserveFallback(db, cerebras, NOW, cerebras.dailyTokenBudget), null);
  // Spread requests over minutes so only the daily request budget binds.
  const results = [];
  for (let i = 1; i <= cerebras.dailyRequestBudget; i++)
    results.push(await reserveFallback(db, cerebras, NOW + i * 120000, 1000));
  assert.equal(results.filter(Boolean).length, cerebras.dailyRequestBudget - 1);
  const count = (k) =>
    sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(k)?.count;
  assert.equal(count("!fallback:cerebras:requests:" + DAY), cerebras.dailyRequestBudget);
  // Keys sort before calendar dates and never collide with the Cloudflare rows.
  assert.equal(count(DAY), undefined);
  await assert.rejects(reserveFallback(db, cerebras, 0, 10));
  await assert.rejects(reserveFallback(db, cerebras, NOW, 0));
  sqlite.close();
});

test("aggregate per-minute RPM and TPM hold across any rolling minute", async () => {
  const { sqlite, db } = sqliteDb();
  const minute = Math.floor(NOW / 60000) * 60000;
  // RPM: 5 requests in one minute, the 6th refused, and still refused just after the boundary.
  for (let i = 0; i < cerebras.requestsPerMinute; i++)
    assert.ok(await reserveFallback(db, cerebras, minute + i * 1000, 100));
  assert.equal(await reserveFallback(db, cerebras, minute + 50000, 100), null);
  assert.equal(await reserveFallback(db, cerebras, minute + 61000, 100), null);
  // Two minutes later both buckets have aged out.
  assert.ok(await reserveFallback(db, cerebras, minute + 120000, 100));
  // TPM is aggregate, not per-request fit: 2 × 16K cannot share a window.
  const later = minute + 600000;
  assert.ok(await reserveFallback(db, cerebras, later, 16000));
  assert.equal(await reserveFallback(db, cerebras, later + 30000, 16000), null);
  assert.equal(await reserveFallback(db, cerebras, later + 90000, 16000), null);
  assert.ok(await reserveFallback(db, cerebras, later + 120000, 16000));
  // A malformed ledger row fails closed.
  sqlite
    .prepare("INSERT INTO generation_quota VALUES (?, 'x')")
    .run("!fallback:cerebras:rpm:" + Math.floor((later + 900000) / 60000));
  assert.equal(await reserveFallback(db, cerebras, later + 900000, 100), null);
  sqlite.close();
});

test("concurrent fallback reservations never exceed the per-minute limit", async () => {
  const { sqlite, db } = sqliteDb();
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => reserveFallback(db, cerebras, NOW + i, 1000)),
  );
  assert.equal(results.filter(Boolean).length, cerebras.requestsPerMinute);
  sqlite.close();
});

test("a request that cannot fit the per-minute token limit is never reserved", async () => {
  const { sqlite, db } = sqliteDb();
  const env = { FALLBACK_PROVIDERS: ACTIVE, CEREBRAS_API_KEY: key };
  const small = [{ role: "user", content: "x".repeat(1000) }];
  assert.ok(tokenBound(cerebras, small).total <= cerebras.tokensPerMinute);
  const ok = await reserveFirstFallback(db, env, NOW, small);
  assert.equal(ok.provider, cerebras);
  const huge = [{ role: "user", content: "x".repeat(cerebras.tokensPerMinute) }];
  assert.equal(await reserveFirstFallback(db, env, NOW, huge), null);
  sqlite.close();
});

test("only a well-formed, exhausted Cloudflare ledger counts as exhaustion", async () => {
  const { sqlite, db } = sqliteDb();
  const set = (attempts, neurons) => {
    sqlite.exec("DELETE FROM generation_quota");
    if (attempts !== undefined)
      sqlite.prepare("INSERT INTO generation_quota VALUES (?, ?)").run(DAY, attempts);
    if (neurons !== undefined)
      sqlite.prepare("INSERT INTO generation_quota VALUES (?, ?)").run("!neurons:" + DAY, neurons);
  };
  set(25, 9000);
  assert.equal(await quotaExhaustion(db, DAY, 400), "exhausted");
  set(3, 9800);
  assert.equal(await quotaExhaustion(db, DAY, 400), "exhausted");
  set(3, 1000);
  assert.equal(
    await quotaExhaustion(db, DAY, 400),
    "unknown",
    "room left means the refusal was not exhaustion",
  );
  assert.equal(await quotaExhaustion(db, DAY, 20000), "oversize");
  set(5, undefined);
  assert.equal(await quotaExhaustion(db, DAY, 400), "unknown", "legacy row without neuron history");
  set(26, 100);
  assert.equal(await quotaExhaustion(db, DAY, 400), "unknown");
  set("x", 9000);
  assert.equal(await quotaExhaustion(db, DAY, 400), "unknown");
  const broken = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          throw Error("D1 down");
        },
      }),
    }),
  };
  assert.equal(await quotaExhaustion(broken, DAY, 400), "unknown");
  sqlite.close();
});

test("runner calls only the allowlisted endpoint and model and hides provider bodies", async () => {
  const calls = [];
  const env = { CEREBRAS_API_KEY: key };
  const ok = fallbackRunner(cerebras, env, async (url, init) => {
    calls.push({ url, init });
    return ok200();
  });
  const data = await ok.run("gpt-oss-120b", { messages: [{ role: "user", content: "hi" }] });
  assert.equal(data.choices[0].message.content, html);
  assert.equal(calls[0].url, "https://api.cerebras.ai/v1/chat/completions");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.headers.Authorization, "Bearer " + key);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.model, "gpt-oss-120b");
  assert.equal(sent.max_completion_tokens, 8192);
  await assert.rejects(ok.run("other-model", { messages: [] }), /allowlisted/);
  const limited = fallbackRunner(
    cerebras,
    env,
    async () => new Response("prompt echo: secret user text", { status: 429 }),
  );
  await assert.rejects(limited.run("gpt-oss-120b", { messages: [] }), (e) => {
    assert.equal(e.status, 429);
    assert.doesNotMatch(e.message, /secret user text/);
    return true;
  });
});

test("provider responses are size-bounded and schema-checked", async () => {
  const env = { CEREBRAS_API_KEY: key };
  const runner = (res) => fallbackRunner(cerebras, env, async () => res);
  const contract = (e) => e.code === "provider_contract";
  const big = "x".repeat(MAX_RESPONSE_BYTES + 1);
  await assert.rejects(
    runner(new Response(big, { status: 200 })).run("gpt-oss-120b", { messages: [] }),
    contract,
  );
  await assert.rejects(
    runner(
      new Response("{}", {
        status: 200,
        headers: { "Content-Length": String(MAX_RESPONSE_BYTES + 1) },
      }),
    ).run("gpt-oss-120b", { messages: [] }),
    contract,
  );
  await assert.rejects(
    runner(new Response("not json", { status: 200 })).run("gpt-oss-120b", { messages: [] }),
    contract,
  );
  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
  for (const bad of [
    {},
    { choices: [], usage },
    {
      choices: [{ finish_reason: "stop", message: { content: html } }, { finish_reason: "stop" }],
      usage,
    },
    { choices: [{ message: { content: html } }], usage },
    { choices: [{ finish_reason: "stop", message: { content: 42 } }], usage },
    { choices: [{ finish_reason: "stop", message: { content: html } }] },
    {
      choices: [{ finish_reason: "stop", message: { content: html } }],
      usage: { ...usage, total_tokens: "20" },
    },
    {
      choices: [{ finish_reason: "stop", message: { content: html } }],
      usage: { ...usage, completion_tokens: 9000, total_tokens: 9010 },
    },
    {
      choices: [{ finish_reason: "stop", message: { content: html } }],
      usage: { ...usage, total_tokens: 5 },
    },
  ])
    assert.throws(() => validProviderResponse(bad, cerebras), contract, JSON.stringify(bad));
  const clean = validProviderResponse(
    {
      id: "x",
      extra: { echo: "prompt" },
      choices: [{ finish_reason: "stop", message: { content: html, other: 1 } }],
      usage,
    },
    cerebras,
  );
  assert.deepEqual(Object.keys(clean), ["choices", "usage"]);
  assert.equal(clean.choices[0].message.other, undefined);
});

function studioCall(body, env) {
  return worker.fetch(
    new Request("https://liveward.example/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
}

function setup(t, { attempts = 25, neurons = 9000 } = {}) {
  const { sqlite, db } = sqliteDb();
  t.after(() => sqlite.close());
  t.mock.method(Date, "now", () => NOW);
  sqlite
    .prepare("INSERT INTO generation_quota VALUES (?, ?), (?, ?)")
    .run(DAY, attempts, "!neurons:" + DAY, neurons);
  const realFetch = globalThis.fetch;
  const seen = [];
  let reply = () => ok200();
  globalThis.fetch = async (url) => {
    seen.push(url);
    return reply();
  };
  t.after(() => (globalThis.fetch = realFetch));
  const AI = {
    run: async () => {
      throw Error("Cloudflare must not be called once its ceiling is reached");
    },
  };
  const env = { DB: db, AI, FALLBACK_PROVIDERS: ACTIVE, CEREBRAS_API_KEY: key };
  return { sqlite, env, seen, setReply: (f) => (reply = f) };
}
const optIn = { prompt: "a bakery site", allowExternalFallback: true };

test("auto generation falls back only with consent after verified exhaustion", async (t) => {
  const { env, seen } = setup(t);
  const r = await studioCall(optIn, env);
  const data = await r.json();
  assert.equal(r.status, 200);
  assert.equal(data.provider, "cerebras");
  assert.equal(data.model, "gpt-oss-120b");
  assert.match(data.html, /Fallback/);
  assert.equal(data.metrics.totalTokens, 1300);
  assert.deepEqual(seen, ["https://api.cerebras.ai/v1/chat/completions"]);

  // No explicit consent: no external transfer.
  for (const allow of [undefined, false, "true", 1]) {
    const r2 = await studioCall({ prompt: "a bakery site", allowExternalFallback: allow }, env);
    assert.equal(r2.status, 429, String(allow));
  }
  // An explicitly chosen Cloudflare model never silently moves to a fallback.
  const explicit = await studioCall({ ...optIn, model: "gemma" }, env);
  assert.equal(explicit.status, 429);
  assert.equal((await explicit.json()).code, "pilot_limit");
  // Without the founder activation or key, behavior is unchanged.
  const off = await studioCall(optIn, { DB: env.DB, AI: env.AI });
  assert.equal(off.status, 429);
  assert.equal(seen.length, 1);
});

test("an ambiguous Cloudflare refusal never moves work to a fallback", async (t) => {
  // Legacy row: attempts recorded but no neuron history, so reserveGeneration refuses.
  const { sqlite, env, seen } = setup(t, { attempts: 3, neurons: 0 });
  sqlite.prepare("DELETE FROM generation_quota WHERE day = ?").run("!neurons:" + DAY);
  const r = await studioCall(optIn, env);
  assert.equal(r.status, 429);
  assert.deepEqual(seen, []);
});

test("fallback output gets the same validation and a truncation is not retried", async (t) => {
  const { env, seen, setReply } = setup(t);
  setReply(() => ok200("<html>", "length"));
  const r = await studioCall(optIn, env);
  const data = await r.json();
  assert.equal(r.status, 502);
  assert.equal(data.code, "truncated");
  assert.equal(data.provider, "cerebras");
  assert.equal(seen.length, 1);
});
