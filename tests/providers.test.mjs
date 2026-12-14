import test from "node:test";
import assert from "node:assert/strict";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import {
  FALLBACK_PROVIDERS,
  consentedFallback,
  enabledFallbacks,
  reserveFallback,
  reserveFirstFallback,
  tokenBound,
  fallbackRunner,
  validProviderResponse,
  holdProvider,
  holdKey,
  claimDispatch,
  intentKey,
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
            run: async () => (sqlite.prepare(sql).run(named), { success: true }),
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
const BIG = 1000;
const DAY = "2026-12-08";
const ACTIVE = "cerebras@2026-12-08";
const ATTESTED = {
  verifiedOn: "2026-12-08",
  plan: "free",
  billing: "none",
  dedicatedAccount: true,
  trainsOnData: false,
  regionBlock: null,
  model: "gpt-oss-120b",
  requestsPerMinute: 5,
  tokensPerMinute: 30000,
  tokensPerDay: 1000000,
};
const ELIGIBLE = {
  FALLBACK_PROVIDERS: ACTIVE,
  CEREBRAS_API_KEY: "k".repeat(32),
  FALLBACK_KILL_SWITCH: "off",
  FALLBACK_ELIGIBILITY: JSON.stringify({ cerebras: ATTESTED }),
};
const BOUND = { input: 2000, total: 2000 + 8192 };
const gemini = FALLBACK_PROVIDERS.gemini;
const GEMINI_ATTESTED = {
  verifiedOn: "2026-12-10",
  plan: "free",
  billing: "none",
  dedicatedAccount: true,
  trainsOnData: true,
  humanReview: true,
  regionBlock: null,
  model: "gemini-3.5-flash-lite",
  requestsPerMinute: 5,
  tokensPerMinute: 60000,
  requestsPerDay: 200,
};
const GNOW = Date.parse("2026-12-10T12:00:30Z");
const GDAY = "2026-12-10";
const GEMINI_ENV = {
  FALLBACK_PROVIDERS: "gemini@2026-12-10",
  GEMINI_API_KEY: "g".repeat(39),
  FALLBACK_KILL_SWITCH: "off",
  FALLBACK_ELIGIBILITY: JSON.stringify({ gemini: GEMINI_ATTESTED }),
};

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
  const env = { ...ELIGIBLE };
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
  // One provider at a time: listing two enables none, whatever their state.
  assert.deepEqual(
    enabledFallbacks({ ...env, FALLBACK_PROVIDERS: "gemini@2026-12-08, " + ACTIVE }, NOW),
    [],
  );
  assert.deepEqual(enabledFallbacks(env, NOW), [cerebras]);
  // Terms older than the freshness window disable the provider until rechecked.
  const stale = Date.parse(cerebras.terms.checked) + (TERMS_MAX_AGE_DAYS + 1) * 86400000;
  assert.deepEqual(enabledFallbacks(env, stale), []);
  for (const p of Object.values(FALLBACK_PROVIDERS)) {
    // Training is allowed only as an explicit, disclosed founder exception.
    assert.ok(p.terms.trainsOnData === false || p.terms.trainingDisclosed === true, p.key);
    assert.equal(p.terms.commercialUse, true);
    assert.equal(p.terms.regionBlock, null);
    assert.match(p.endpoint, /^https:\/\//);
  }
});

test("fallback ledger enforces daily budgets and fails closed", async () => {
  const { sqlite, db } = sqliteDb();
  const r1 = await reserveFallback(db, cerebras, NOW, 20000, BIG);
  assert.deepEqual(r1, { provider: "cerebras", requests: 1, tokens: 20000, attempts: 1, day: DAY });
  assert.equal(await reserveFallback(db, cerebras, NOW, cerebras.dailyTokenBudget), null);
  // Spread requests over minutes so only the daily request budget binds.
  const results = [];
  for (let i = 1; i <= cerebras.dailyRequestBudget; i++)
    results.push(await reserveFallback(db, cerebras, NOW + i * 120000, 1000, BIG));
  assert.equal(results.filter(Boolean).length, cerebras.dailyRequestBudget - 1);
  const count = (k) =>
    sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(k)?.count;
  assert.equal(count("!fallback:cerebras:requests:" + DAY), cerebras.dailyRequestBudget);
  // Every admitted fallback also took one shared app attempt; no neuron charge.
  assert.equal(count(DAY), cerebras.dailyRequestBudget);
  assert.equal(count("!neurons:" + DAY), 0);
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
  const env = { ...ELIGIBLE };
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
  const ok = fallbackRunner(cerebras, env, BOUND, async (url, init) => {
    calls.push({ url, init });
    return ok200();
  });
  const data = await ok.run("gpt-oss-120b", { messages: [{ role: "user", content: "hi" }] });
  assert.equal(data.choices[0].message.content, html);
  assert.equal(calls[0].url, "https://api.cerebras.ai/v1/chat/completions");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(calls[0].init.headers.Authorization, "Bearer " + key);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.model, "gpt-oss-120b");
  assert.equal(sent.max_completion_tokens, 8192);
  await assert.rejects(ok.run("other-model", { messages: [] }), /allowlisted/);
  // A redirect is returned unfollowed (redirect: "manual") and refused.
  const moved = fallbackRunner(
    cerebras,
    env,
    BOUND,
    async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }),
  );
  await assert.rejects(moved.run("gpt-oss-120b", { messages: [] }));
  const limited = fallbackRunner(
    cerebras,
    env,
    BOUND,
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
  const runner = (res) => fallbackRunner(cerebras, env, BOUND, async () => res);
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
    assert.throws(() => validProviderResponse(bad, cerebras, BOUND), contract, JSON.stringify(bad));
  const clean = validProviderResponse(
    {
      id: "x",
      extra: { echo: "prompt" },
      choices: [{ finish_reason: "stop", message: { content: html, other: 1 } }],
      usage,
    },
    cerebras,
    BOUND,
  );
  assert.deepEqual(Object.keys(clean), ["choices", "usage"]);
  assert.equal(clean.choices[0].message.other, undefined);
});

// A Studio request from an eligible country (request.cf.country).
function studioRequest(body, country = "US") {
  const req = new Request("https://liveward.example/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
    body: JSON.stringify(body),
  });
  Object.defineProperty(req, "cf", { value: { country } });
  return req;
}
function studioCall(body, env, country) {
  return worker.fetch(studioRequest(body, country), { PILOT_TOKEN: secret, ...env });
}

// Default: Cloudflare neurons exhausted with app attempts left, the only
// state in which a fallback may run (the shared attempt cap still binds).
function setup(t, { attempts = 10, neurons = DAILY_NEURON_LIMIT } = {}) {
  const { sqlite, db } = sqliteDb();
  t.after(() => sqlite.close());
  t.mock.method(Date, "now", () => GNOW);
  sqlite
    .prepare("INSERT INTO generation_quota VALUES (?, ?), (?, ?)")
    .run(GDAY, attempts, "!neurons:" + GDAY, neurons);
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
  // The Studio consent text names Gemini, so the Worker only falls back to it.
  const env = { DB: db, AI, ...GEMINI_ENV };
  return { sqlite, env, seen, setReply: (f) => (reply = f) };
}
const optIn = { prompt: "a bakery site", allowExternalFallback: true };

test("auto generation falls back only with consent after verified exhaustion", async (t) => {
  const { env, seen } = setup(t);
  const r = await studioCall(optIn, env);
  const data = await r.json();
  assert.equal(r.status, 200);
  assert.equal(data.provider, "gemini");
  assert.equal(data.model, "gemini-3.5-flash-lite");
  assert.match(data.html, /Fallback/);
  assert.equal(data.metrics.totalTokens, 1300);
  assert.deepEqual(seen, [gemini.endpoint]);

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
  sqlite.prepare("DELETE FROM generation_quota WHERE day = ?").run("!neurons:" + GDAY);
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
  assert.equal(data.provider, "gemini");
  assert.equal(seen.length, 1);
});

test("activation needs a fresh founder eligibility attestation and the kill switch off", () => {
  assert.deepEqual(enabledFallbacks(ELIGIBLE, NOW), [cerebras]);
  // Kill switch: anything but an explicit "off" disables every fallback.
  for (const kill of [undefined, "", "on", "OFF", "1"])
    assert.deepEqual(
      enabledFallbacks({ ...ELIGIBLE, FALLBACK_KILL_SWITCH: kill }, NOW),
      [],
      String(kill),
    );
  // Key, flag and activation date alone are not authorization.
  const noEvidence = { ...ELIGIBLE };
  delete noEvidence.FALLBACK_ELIGIBILITY;
  assert.deepEqual(enabledFallbacks(noEvidence, NOW), []);
  const attest = (patch) => ({
    ...ELIGIBLE,
    FALLBACK_ELIGIBILITY: JSON.stringify({ cerebras: { ...ATTESTED, ...patch } }),
  });
  for (const patch of [
    { plan: "developer" },
    { billing: "card_on_file" },
    { dedicatedAccount: false },
    { trainsOnData: true },
    { regionBlock: "EU" },
    { requestsPerMinute: 4 },
    { tokensPerMinute: 20000 },
    { tokensPerDay: 900000 },
    { verifiedOn: "2026-12-01" },
    { verifiedOn: "2026-12-09" },
    { verifiedOn: undefined },
  ])
    assert.deepEqual(enabledFallbacks(attest(patch), NOW), [], JSON.stringify(patch));
  assert.deepEqual(enabledFallbacks({ ...ELIGIBLE, FALLBACK_ELIGIBILITY: "{bad" }, NOW), []);
  // The attestation expires after ELIGIBILITY_MAX_AGE_DAYS.
  assert.deepEqual(enabledFallbacks(ELIGIBLE, NOW + 8 * 86400000), []);
});

test("partial or inconsistent ledger pairs fail closed and are never recreated", async () => {
  const minute = Math.floor(NOW / 60000);
  const base = "!fallback:cerebras:";
  for (const rows of [
    [["requests:" + DAY, 3]],
    [["tokens:" + DAY, 3000]],
    [["rpm:" + minute, 1]],
    [["tpm:" + (minute - 1), 1000]],
    [
      ["requests:" + DAY, 5],
      ["tokens:" + DAY, 4],
    ],
    [
      ["rpm:" + minute, 2],
      ["tpm:" + minute, 1],
    ],
  ]) {
    const { sqlite, db } = sqliteDb();
    for (const [k, v] of rows)
      sqlite.prepare("INSERT INTO generation_quota VALUES (?, ?)").run(base + k, v);
    const before = sqlite.prepare("SELECT day, count FROM generation_quota ORDER BY day").all();
    assert.equal(await reserveFallback(db, cerebras, NOW, 100), null, JSON.stringify(rows));
    assert.deepEqual(
      sqlite.prepare("SELECT day, count FROM generation_quota ORDER BY day").all(),
      before,
      "no missing side is recreated and prior charges are kept",
    );
    sqlite.close();
  }
});

test("usage beyond this request's reservation is rejected and holds the provider", async () => {
  const { sqlite, db } = sqliteDb();
  const contract = (e) => e.code === "provider_contract";
  let held = 0;
  const run = (usage) =>
    fallbackRunner(
      cerebras,
      { CEREBRAS_API_KEY: key },
      { input: 1000, total: 1000 + 8192 },
      async () => ok200(html, "stop", usage),
      async () => {
        held++;
        await holdProvider(db, cerebras);
      },
    ).run("gpt-oss-120b", { messages: [] });
  await assert.rejects(
    run({ prompt_tokens: 1001, completion_tokens: 10, total_tokens: 1011 }),
    contract,
  );
  assert.equal(held, 1);
  // Ambiguous totals (unexplained extra tokens on a provider without a
  // thinking allowance) mean usage is unknown: the provider is held too.
  await assert.rejects(
    run({ prompt_tokens: 10, completion_tokens: 10, total_tokens: 25 }),
    contract,
  );
  assert.equal(held, 2);
  // While held, nothing more is reserved; the ledger keeps its charges.
  assert.equal(await reserveFallback(db, cerebras, NOW, 100), null);
  sqlite.prepare("DELETE FROM generation_quota WHERE day = ?").run(holdKey(cerebras));
  assert.ok(await reserveFallback(db, cerebras, NOW, 100));
  sqlite.close();
});

test("only recognized finish reasons pass; a stop needs real content", () => {
  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
  const contract = (e) => e.code === "provider_contract";
  for (const choice of [
    { finish_reason: "tool_calls", message: { content: html } },
    { finish_reason: "function_call", message: { content: html } },
    { finish_reason: "", message: { content: html } },
    { finish_reason: "stop", message: { content: "   " } },
    { finish_reason: "stop", message: {} },
  ])
    assert.throws(
      () => validProviderResponse({ choices: [choice], usage }, cerebras, BOUND),
      contract,
      JSON.stringify(choice),
    );
  for (const finish of ["length", "content_filter"])
    assert.equal(
      validProviderResponse(
        { choices: [{ finish_reason: finish, message: { content: null } }], usage },
        cerebras,
        BOUND,
      ).choices[0].finish_reason,
      finish,
    );
  assert.throws(() => fallbackRunner(cerebras, {}, null), /reservation bounds/);
});

test("eligibility is rechecked at dispatch; the reservation stays charged", async (t) => {
  const { sqlite, env, seen } = setup(t);
  // The kill switch flips on right after the fallback reservation commits.
  const live = { PILOT_TOKEN: secret, ...env };
  const prepare = env.DB.prepare;
  live.DB = {
    prepare(sql) {
      const stmt = prepare(sql);
      if (!sql.includes("WITH c(k)")) return stmt;
      return {
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            all: async () => {
              const out = await bound.all();
              live.FALLBACK_KILL_SWITCH = "on";
              return out;
            },
          };
        },
      };
    },
  };
  const r = await worker.fetch(studioRequest(optIn), live);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, "fallback_unavailable");
  assert.deepEqual(seen, []);
  assert.equal(
    sqlite
      .prepare("SELECT count FROM generation_quota WHERE day = ?")
      .get("!fallback:gemini:requests:" + GDAY).count,
    1,
  );
});

test("a completion-only overrun or unknown usage holds the provider; the charge stays", async () => {
  const { sqlite, db } = sqliteDb();
  await reserveFallback(db, cerebras, NOW, 1000 + 8192);
  const ledger = () =>
    sqlite
      .prepare("SELECT day, count FROM generation_quota WHERE day NOT LIKE '%:hold' ORDER BY day")
      .all();
  const charged = ledger();
  const contract = (e) => e.code === "provider_contract";
  const bound = { input: 1000, total: 1000 + 8192 };
  const run = (body) =>
    fallbackRunner(
      cerebras,
      { CEREBRAS_API_KEY: key },
      bound,
      async () => new Response(JSON.stringify(body), { status: 200 }),
      () => holdProvider(db, cerebras),
    ).run("gpt-oss-120b", { messages: [] });
  const choices = [{ finish_reason: "stop", message: { content: html } }];
  const held = () =>
    sqlite.prepare("SELECT count FROM generation_quota WHERE day = ?").get(holdKey(cerebras))
      ?.count ?? 0;
  // Completion over the model cap, everything else in bounds.
  await assert.rejects(
    run({ choices, usage: { prompt_tokens: 10, completion_tokens: 8193, total_tokens: 8203 } }),
    contract,
  );
  assert.equal(held(), 1);
  // Over-bound even with an unrecognized finish reason: still held.
  await assert.rejects(
    run({
      choices: [{ finish_reason: "weird" }],
      usage: { prompt_tokens: 5000, completion_tokens: 1, total_tokens: 5001 },
    }),
    contract,
  );
  assert.equal(held(), 2);
  // Unknown usage (missing or malformed) also holds; nothing is refunded.
  for (const usage of [
    undefined,
    { prompt_tokens: "10", completion_tokens: 1, total_tokens: 11 },
  ]) {
    await assert.rejects(run({ choices, usage }), contract);
  }
  assert.equal(held(), 4);
  assert.deepEqual(ledger(), charged, "no refund of the reservation");
  sqlite.close();
});

test("a hold that cannot be confirmed fails closed", async () => {
  const broken = {
    prepare: () => ({ bind: () => ({ all: async () => ({ success: true, results: [] }) }) }),
  };
  await assert.rejects(holdProvider(broken, cerebras), /hold was not recorded/);
});

test("dispatch needs a single-use intent in the reservation's own UTC minute", async () => {
  const { sqlite, db } = sqliteDb();
  const reserve = async (at) => {
    const r = await reserveFallback(db, cerebras, at, 100);
    assert.ok(r);
    return r;
  };
  // Three adjacent minute boundaries: a send in the reservation's minute is
  // claimed once; a delayed send in the next minute is refused (LW90-REVIEW-05).
  for (const m of [0, 1, 2]) {
    const start = Math.floor(NOW / 60000) * 60000 + m * 60000;
    const early = await reserve(start + 1000);
    assert.equal(await claimDispatch(db, cerebras, early, start + 1000, start + 59999), true);
    assert.equal(
      await claimDispatch(db, cerebras, early, start + 1000, start + 59999),
      false,
      "replay",
    );
    const late = await reserve(start + 59000);
    assert.equal(
      await claimDispatch(db, cerebras, late, start + 59000, start + 60000),
      false,
      "delayed into the next minute " + m,
    );
  }
  const r = await reserve(NOW + 600000);
  assert.equal(
    await claimDispatch(db, cerebras, r, NOW + 600000, NOW + 599999),
    false,
    "clock went back",
  );
  assert.equal(
    await claimDispatch(db, cerebras, { ...r, day: "2026-12-07" }, NOW + 600000, NOW + 600001),
    false,
    "reservation day mismatch",
  );
  // No intent is created once the provider is held; the charge stays.
  await holdProvider(db, cerebras);
  const held = { ...r, requests: r.requests + 100 };
  assert.equal(await claimDispatch(db, cerebras, held, NOW + 600000, NOW + 600001), false, "held");
  assert.equal(
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM generation_quota WHERE day = ?")
      .get(intentKey(cerebras, held)).n,
    0,
  );
  const failing = {
    prepare: () => ({
      bind: () => ({
        all: async () => {
          throw Error("D1");
        },
      }),
    }),
  };
  assert.equal(
    await claimDispatch(failing, cerebras, r, NOW + 600000, NOW + 600001),
    false,
    "unknown",
  );
  sqlite.close();
});

test("a fallback reservation is charged against the shared app attempt cap", async () => {
  const { sqlite, db } = sqliteDb();
  const day = new Date(NOW).toISOString().slice(0, 10);
  const put = (k, v) =>
    sqlite.prepare("INSERT OR REPLACE INTO generation_quota(day,count) VALUES (?,?)").run(k, v);
  const read = (k) =>
    sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(k)?.count;
  // Primary neurons exhausted with one app attempt left: one fallback fits.
  put(day, DAILY_ATTEMPT_LIMIT - 1);
  put("!neurons:" + day, DAILY_NEURON_LIMIT);
  const r = await reserveFallback(db, cerebras, NOW, 100);
  assert.equal(r.attempts, DAILY_ATTEMPT_LIMIT);
  assert.equal(read(day), DAILY_ATTEMPT_LIMIT);
  assert.equal(read("!neurons:" + day), DAILY_NEURON_LIMIT, "no neuron charge");
  // The app cap is now reached: fallback cannot extend it, and nothing is charged.
  const before = sqlite.prepare("SELECT * FROM generation_quota ORDER BY day").all();
  assert.equal(await reserveFallback(db, cerebras, NOW + 1000, 100), null);
  assert.deepEqual(sqlite.prepare("SELECT * FROM generation_quota ORDER BY day").all(), before);
  // An out-of-range neuron row fails closed in the write guard, unchanged.
  for (const bad of [-1, DAILY_NEURON_LIMIT + 1]) {
    const d = bad < 0 ? "2026-12-11" : "2026-12-12";
    put(d, 1);
    put("!neurons:" + d, bad);
    assert.equal(await reserveFallback(db, cerebras, Date.parse(d + "T10:00:00Z"), 100), null);
    assert.deepEqual([read(d), read("!neurons:" + d)], [1, bad]);
    assert.equal(read("!fallback:cerebras:requests:" + d), undefined);
  }
  // An attempt row without its neuron row is an old-format day: fail closed.
  const next = "2026-12-10";
  put(next, 3);
  assert.equal(await reserveFallback(db, cerebras, Date.parse(next + "T10:00:00Z"), 100), null);
  assert.equal(read(next), 3);
  sqlite.close();
});

test("a reserved request does not dispatch across a hold set after reservation", async (t) => {
  const { sqlite, env, seen } = setup(t);
  const live = { PILOT_TOKEN: secret, ...env };
  const prepare = env.DB.prepare;
  live.DB = {
    prepare(sql) {
      const stmt = prepare(sql);
      if (!sql.includes("WITH c(k)")) return stmt;
      return {
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            all: async () => {
              const out = await bound.all();
              await holdProvider(env.DB, gemini);
              return out;
            },
          };
        },
      };
    },
  };
  const r = await worker.fetch(studioRequest(optIn), live);
  assert.equal(r.status, 503);
  assert.deepEqual(seen, []);
  assert.equal(
    sqlite
      .prepare("SELECT count FROM generation_quota WHERE day = ?")
      .get("!fallback:gemini:requests:" + GDAY).count,
    1,
  );
});

test("a fallback never extends the shared app attempt cap", async (t) => {
  const { sqlite, env, seen } = setup(t, { attempts: DAILY_ATTEMPT_LIMIT - 1 });
  const read = (k) =>
    sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(k)?.count;
  const first = await studioCall(optIn, env);
  assert.equal(first.status, 200);
  assert.equal(read(GDAY), DAILY_ATTEMPT_LIMIT, "the fallback took the last app attempt");
  assert.equal(read("!neurons:" + GDAY), DAILY_NEURON_LIMIT, "and no Cloudflare neurons");
  const second = await studioCall(optIn, env);
  assert.equal(second.status, 429);
  assert.equal(seen.length, 1, "no second provider call");
  assert.equal(read(GDAY), DAILY_ATTEMPT_LIMIT);
  assert.equal(read("!fallback:gemini:requests:" + GDAY), 1);
});

test("an oversized or unparseable provider body holds the provider", async () => {
  const env = { CEREBRAS_API_KEY: key };
  let holds = 0;
  const runner = (res) =>
    fallbackRunner(
      cerebras,
      env,
      BOUND,
      async () => res,
      async () => holds++,
    );
  const contract = (e) => e.code === "provider_contract";
  for (const body of ["not json", "x".repeat(MAX_RESPONSE_BYTES + 1)])
    await assert.rejects(
      runner(new Response(body, { status: 200 })).run("gpt-oss-120b", { messages: [] }),
      contract,
    );
  assert.equal(holds, 2);
  // A provider error status is not a usage unknown: no hold (the charge stays).
  await assert.rejects(
    runner(new Response("busy", { status: 503 })).run("gpt-oss-120b", { messages: [] }),
  );
  assert.equal(holds, 2);
});

test("Gemini: disclosed training exception, attested limits and paid-only regions", () => {
  assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, "US"), [gemini]);
  // EEA, Switzerland, UK and unknown origin never reach the free tier.
  for (const country of ["DE", "FR", "GB", "CH", "NO", undefined, "", "xx", "USA"])
    assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, country), [], String(country));
  // The attestation must state training truthfully and meet every minimum.
  for (const change of [
    { trainsOnData: false },
    { requestsPerDay: 199 },
    { requestsPerDay: undefined },
    { tokensPerMinute: 59999 },
    { billing: "card" },
  ]) {
    const record = { ...GEMINI_ATTESTED, ...change };
    const env = { ...GEMINI_ENV, FALLBACK_ELIGIBILITY: JSON.stringify({ gemini: record }) };
    assert.deepEqual(enabledFallbacks(env, GNOW, "US"), [], JSON.stringify(change));
  }
  // One provider at a time: listing Cerebras too enables none, even keyless.
  const both = { ...GEMINI_ENV, FALLBACK_PROVIDERS: "cerebras@2026-12-10,gemini@2026-12-10" };
  assert.deepEqual(enabledFallbacks(both, GNOW, "US"), []);
  assert.equal(consentedFallback(both, GNOW, "US"), null);
  // The Studio consent names Gemini, so only Gemini can be the consented fallback.
  assert.equal(consentedFallback(GEMINI_ENV, GNOW, "US"), gemini);
  assert.equal(consentedFallback(GEMINI_ENV, GNOW, "DE"), null);
  assert.equal(consentedFallback(ELIGIBLE, NOW), null);
  assert.deepEqual(enabledFallbacks(ELIGIBLE, NOW), [cerebras]);
  assert.equal(gemini.terms.trainsOnData, true);
  assert.equal(gemini.terms.humanReview, true);
  assert.equal(gemini.secret, "GEMINI_API_KEY");
});

test("Gemini request pins the exact model and leaves reasoning at its default", async () => {
  let sent;
  const runner = fallbackRunner(gemini, GEMINI_ENV, BOUND, async (url, init) => {
    sent = { url, init };
    return ok200();
  });
  await runner.run(gemini.model.id, { messages: [{ role: "user", content: "x" }] });
  assert.equal(
    sent.url,
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  );
  assert.equal(sent.init.headers.Authorization, "Bearer " + GEMINI_ENV.GEMINI_API_KEY);
  const body = JSON.parse(sent.init.body);
  assert.equal(body.model, "gemini-3.5-flash-lite");
  assert.equal(body.max_tokens, 8192);
  assert.equal(body.max_completion_tokens, undefined);
  // Reasoning can't be turned off on Gemini 3: nothing tries to.
  assert.equal("reasoning_effort" in body, false);
  assert.equal(body.stream, false);
  // A different (e.g. retired, auto-routed) model ID is refused before any send.
  await assert.rejects(runner.run("gemini-2.5-flash", { messages: [] }), /allowlisted/);
});

test("Gemini: unknown, special and unassigned origins fail closed", () => {
  for (const country of ["XX", "T1", "EU", "AP", "ZZ", "AA", "QQ", "UK", "us", " US", "US "])
    assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, country), [], country);
  for (const country of ["US", "CA", "JP", "BR", "IN", "AU"])
    assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, country), [gemini], country);
});

test("Gemini is never used for refinement; Cerebras still is", async () => {
  assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, "US", { refine: true }), []);
  assert.deepEqual(enabledFallbacks(GEMINI_ENV, GNOW, "US", { refine: false }), [gemini]);
  assert.deepEqual(enabledFallbacks(ELIGIBLE, NOW, undefined, { refine: true }), [cerebras]);
  const { sqlite, db } = sqliteDb();
  assert.equal(
    await reserveFirstFallback(db, GEMINI_ENV, GNOW, [{ role: "user", content: "x" }], "US", {
      refine: true,
    }),
    null,
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM generation_quota").get().n,
    0,
    "nothing reserved",
  );
  sqlite.close();
});

test("Gemini attestation must name this exact model and confirm human review", () => {
  for (const change of [
    { model: "gemini-2.5-flash" },
    { model: undefined },
    { humanReview: false },
    { humanReview: undefined },
  ]) {
    const record = { ...GEMINI_ATTESTED, ...change };
    const env = { ...GEMINI_ENV, FALLBACK_ELIGIBILITY: JSON.stringify({ gemini: record }) };
    assert.deepEqual(enabledFallbacks(env, GNOW, "US"), [], JSON.stringify(change));
  }
});

test("Gemini reservations and usage checks count thinking tokens", () => {
  const messages = [{ role: "user", content: "x" }];
  const bound = tokenBound(gemini, messages);
  assert.equal(bound.total - bound.input, 8192 + gemini.thinkingAllowance);
  const ok = (usage) =>
    validProviderResponse(
      { choices: [{ finish_reason: "stop", message: { content: html } }], usage },
      gemini,
      bound,
    );
  const held = (usage) =>
    assert.throws(
      () => ok(usage),
      (e) => e.code === "provider_contract" && e.overReservation === true,
      JSON.stringify(usage),
    );
  // Thinking reported only in the total.
  assert.equal(
    ok({ prompt_tokens: 100, completion_tokens: 500, total_tokens: 1600 }).usage.total_tokens,
    1600,
  );
  // Thinking reported inside completion_tokens, with a matching detail.
  ok({
    prompt_tokens: 100,
    completion_tokens: 1500,
    total_tokens: 1600,
    completion_tokens_details: { reasoning_tokens: 1000 },
  });
  // Thinking outside completion, with a matching detail.
  ok({
    prompt_tokens: 100,
    completion_tokens: 500,
    total_tokens: 1600,
    completion_tokens_details: { reasoning_tokens: 1000 },
  });
  // Missing, negative, contradictory or over-cap usage holds the provider.
  held(undefined);
  held({ prompt_tokens: 100, completion_tokens: 500 });
  held({ prompt_tokens: 100, completion_tokens: 500, total_tokens: 550 });
  held({
    prompt_tokens: 100,
    completion_tokens: 500,
    total_tokens: 1600,
    completion_tokens_details: { reasoning_tokens: 700 },
  });
  held({
    prompt_tokens: 100,
    completion_tokens: 500,
    total_tokens: 600,
    completion_tokens_details: { reasoning_tokens: 900 },
  });
  held({
    prompt_tokens: 100,
    completion_tokens: 500,
    total_tokens: 1600,
    completion_tokens_details: { reasoning_tokens: "1000" },
  });
  held({ prompt_tokens: 100, completion_tokens: 500, total_tokens: 100 + 16385 });
  held({ prompt_tokens: bound.input + 1, completion_tokens: 1, total_tokens: bound.input + 2 });
});

test("a held Gemini dispatch is not repeated", async () => {
  let sends = 0;
  let holds = 0;
  const runner = fallbackRunner(
    gemini,
    GEMINI_ENV,
    tokenBound(gemini, []),
    async () => {
      sends++;
      return ok200(html, "stop", { prompt_tokens: 10, completion_tokens: 10 });
    },
    async () => {
      holds++;
    },
  );
  await assert.rejects(runner.run(gemini.model.id, { messages: [] }), (e) => e.overReservation);
  assert.equal(sends, 1);
  assert.equal(holds, 1);
});
