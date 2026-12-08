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
} from "../src/providers.mjs";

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

test("only listed providers with a key and acceptable terms are enabled", () => {
  assert.deepEqual(enabledFallbacks({}), []);
  assert.deepEqual(enabledFallbacks({ FALLBACK_PROVIDERS: "cerebras" }), []);
  assert.deepEqual(enabledFallbacks({ CEREBRAS_API_KEY: key }), []);
  assert.deepEqual(
    enabledFallbacks({ FALLBACK_PROVIDERS: "cerebras", CEREBRAS_API_KEY: "short" }),
    [],
  );
  assert.deepEqual(
    enabledFallbacks({ FALLBACK_PROVIDERS: "gemini, cerebras", CEREBRAS_API_KEY: key }),
    [cerebras],
  );
  for (const p of Object.values(FALLBACK_PROVIDERS)) {
    assert.equal(p.terms.trainsOnData, false);
    assert.equal(p.terms.commercialUse, true);
    assert.equal(p.terms.regionBlock, null);
    assert.match(p.endpoint, /^https:\/\//);
  }
});

test("fallback ledger admits requests within its daily budgets and fails closed", async () => {
  const { sqlite, db } = sqliteDb();
  const day = "2026-12-08";
  const r1 = await reserveFallback(db, cerebras, day, 20000);
  assert.deepEqual(r1, { provider: "cerebras", requests: 1, tokens: 20000 });
  assert.equal(await reserveFallback(db, cerebras, day, cerebras.dailyTokenBudget), null);
  const results = [];
  for (let i = 0; i < cerebras.dailyRequestBudget; i++)
    results.push(await reserveFallback(db, cerebras, day, 1000));
  assert.equal(results.filter(Boolean).length, cerebras.dailyRequestBudget - 1);
  assert.equal(
    sqlite
      .prepare("SELECT count FROM generation_quota WHERE day=?")
      .get("!fallback:cerebras:requests:" + day).count,
    cerebras.dailyRequestBudget,
  );
  // Keys sort before calendar dates and never collide with the Cloudflare rows.
  assert.equal(
    sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(day),
    undefined,
  );
  await assert.rejects(reserveFallback(db, cerebras, "bad", 10));
  await assert.rejects(reserveFallback(db, cerebras, day, 0));
  sqlite.close();
});

test("a request that cannot fit the per-minute token limit is never reserved", async () => {
  const { sqlite, db } = sqliteDb();
  const env = { FALLBACK_PROVIDERS: "cerebras", CEREBRAS_API_KEY: key };
  const small = [{ role: "user", content: "x".repeat(1000) }];
  assert.ok(tokenBound(cerebras, small).total <= cerebras.tokensPerMinute);
  const ok = await reserveFirstFallback(db, env, "2026-12-08", small);
  assert.equal(ok.provider, cerebras);
  const huge = [{ role: "user", content: "x".repeat(cerebras.tokensPerMinute) }];
  assert.equal(await reserveFirstFallback(db, env, "2026-12-08", huge), null);
  sqlite.close();
});

test("runner calls only the allowlisted endpoint and model and hides provider bodies", async () => {
  const calls = [];
  const env = { CEREBRAS_API_KEY: key };
  const ok = fallbackRunner(cerebras, env, async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop" }] }), { status: 200 });
  });
  await ok.run("gpt-oss-120b", { messages: [{ role: "user", content: "hi" }] });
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

async function exhaustCloudflare(sqlite, day) {
  sqlite.exec(`INSERT INTO generation_quota VALUES ('${day}', 25), ('!neurons:${day}', 9000)`);
}

test("auto generation falls back only after the Cloudflare daily ceiling is reached", async (t) => {
  const { sqlite, db } = sqliteDb();
  t.after(() => sqlite.close());
  const day = new Date().toISOString().slice(0, 10);
  await exhaustCloudflare(sqlite, day);
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(url);
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: html } }],
        usage: { prompt_tokens: 900, completion_tokens: 400, total_tokens: 1300 },
      }),
      { status: 200 },
    );
  };
  t.after(() => (globalThis.fetch = realFetch));
  const AI = {
    run: async () => {
      throw Error("Cloudflare must not be called once its ceiling is reached");
    },
  };
  const env = { DB: db, AI, FALLBACK_PROVIDERS: "cerebras", CEREBRAS_API_KEY: key };

  const r = await studioCall({ prompt: "a bakery site" }, env);
  const data = await r.json();
  assert.equal(r.status, 200);
  assert.equal(data.provider, "cerebras");
  assert.equal(data.model, "gpt-oss-120b");
  assert.match(data.html, /Fallback/);
  assert.equal(data.metrics.totalTokens, 1300);
  assert.deepEqual(seen, ["https://api.cerebras.ai/v1/chat/completions"]);

  // An explicitly chosen Cloudflare model never silently moves to a fallback.
  const explicit = await studioCall({ prompt: "a bakery site", model: "gemma" }, env);
  assert.equal(explicit.status, 429);
  assert.equal((await explicit.json()).code, "pilot_limit");

  // Without the opt-in variable or key, behavior is unchanged.
  const off = await studioCall({ prompt: "a bakery site" }, { DB: db, AI });
  assert.equal(off.status, 429);
  assert.equal(seen.length, 1);
});

test("fallback output gets the same validation and a truncation is not retried", async (t) => {
  const { sqlite, db } = sqliteDb();
  t.after(() => sqlite.close());
  const day = new Date().toISOString().slice(0, 10);
  await exhaustCloudflare(sqlite, day);
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "<html>" } }] }),
      { status: 200 },
    );
  };
  t.after(() => (globalThis.fetch = realFetch));
  const env = { DB: db, AI: {}, FALLBACK_PROVIDERS: "cerebras", CEREBRAS_API_KEY: key };
  const r = await studioCall({ prompt: "a bakery site" }, env);
  const data = await r.json();
  assert.equal(r.status, 502);
  assert.equal(data.code, "truncated");
  assert.equal(data.provider, "cerebras");
  assert.equal(calls, 1);
});
