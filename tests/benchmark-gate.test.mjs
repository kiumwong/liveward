// Credential-free tests for the benchmark dispatch gate and attempt ledger:
// a refused dispatch must never reach the provider.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AttemptLedger,
  DispatchGate,
  PILOT_ATTEMPT_LIMIT,
  messagesHash,
  requestBound,
} from "../scripts/benchmark/gate.mjs";
import { MODELS } from "../src/generation.mjs";

const gemma = MODELS.gemma;
const messages = [
  { role: "system", content: "brief" },
  { role: "user", content: "Website for a café" },
];
const options = { messages, max_tokens: gemma.max };
const bound = requestBound(MODELS, gemma.id, options);

function setup(dir = mkdtempSync(join(tmpdir(), "gate-"))) {
  const calls = [];
  const ledger = new AttemptLedger(join(dir, "pilot.json"));
  const gate = new DispatchGate({
    ledger,
    models: MODELS,
    runId: "r",
    send: async (modelId, opts) => {
      calls.push({ modelId, opts });
      return { ok: true, result: { usage: { prompt_tokens: 10, completion_tokens: 20 } } };
    },
  });
  const authorize = (id, extra = {}) =>
    gate.authorize({
      id,
      ref: "HEAD",
      modelId: gemma.id,
      messagesHash: messagesHash(messages),
      bound,
      ...extra,
    });
  return { dir, calls, ledger, gate, authorize };
}

test("the pilot allowance is eight attempts", () => {
  assert.equal(PILOT_ATTEMPT_LIMIT, 8);
  assert.ok(bound > 0);
});

test("an authorized job dispatches once; a duplicate never reaches the provider", async () => {
  const { gate, calls, authorize, ledger } = setup();
  authorize("g01");
  assert.equal((await gate.dispatch("g01", gemma.id, options)).ok, true);
  const dup = await gate.dispatch("g01", gemma.id, options);
  assert.equal(dup.ok, false);
  assert.match(dup.message, /duplicate/);
  assert.equal(calls.length, 1);
  assert.equal(ledger.snapshot().attempts.length, 1);
});

test("unauthorized, altered or larger requests never reach the provider", async () => {
  const { gate, calls, authorize, ledger } = setup();
  assert.match((await gate.dispatch("g09", gemma.id, options)).message, /not authorized/);
  authorize("g01");
  assert.match(
    (
      await gate.dispatch("g01", gemma.id, {
        messages: [...messages, { role: "user", content: "x" }],
        max_tokens: gemma.max,
      })
    ).message,
    /differs/,
  );
  authorize("g02");
  assert.match((await gate.dispatch("g02", MODELS.qwen.id, options)).message, /model differs/);
  authorize("g03", { bound: bound - 1 });
  assert.match((await gate.dispatch("g03", gemma.id, options)).message, /bound/);
  authorize("g04");
  assert.match(
    (await gate.dispatch("g04", gemma.id, { ...options, max_tokens: gemma.max + 1 })).message,
    /bound/,
  );
  authorize("g05");
  assert.match(
    (await gate.dispatch("g05", gemma.id, { ...options, stream: true })).message,
    /bound/,
  );
  assert.equal(calls.length, 0);
  assert.equal(ledger.snapshot().attempts.length, 0);
});

test("failed and interrupted attempts stay counted", async () => {
  const { dir, ledger } = setup();
  const failing = new DispatchGate({
    ledger,
    models: MODELS,
    runId: "r",
    send: async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    },
  });
  failing.authorize({
    id: "g01",
    ref: "HEAD",
    modelId: gemma.id,
    messagesHash: messagesHash(messages),
    bound,
  });
  const r = await failing.dispatch("g01", gemma.id, options);
  assert.equal(r.status, 504);
  // An interrupted run leaves its attempt as "dispatched".
  ledger.reserve({ runId: "killed", jobId: "g02", ref: "HEAD", modelId: gemma.id, bound });
  const data = JSON.parse(readFileSync(join(dir, "pilot.json"), "utf8"));
  assert.deepEqual(
    data.attempts.map((a) => a.status),
    ["error 504", "dispatched"],
  );
  assert.equal(ledger.remaining(), 6);
});

test("the count survives a restart, and a ninth attempt never reaches the provider", async () => {
  const first = setup();
  for (let i = 1; i <= 5; i++) {
    first.authorize("a" + i);
    assert.equal((await first.gate.dispatch("a" + i, gemma.id, options)).ok, true);
  }
  // Restart: a new process, gate and ledger object on the same file.
  const second = setup(first.dir);
  assert.equal(second.ledger.remaining(), 3);
  for (let i = 1; i <= 3; i++) {
    second.authorize("b" + i);
    assert.equal((await second.gate.dispatch("b" + i, gemma.id, options)).ok, true);
  }
  second.authorize("b4");
  const ninth = await second.gate.dispatch("b4", gemma.id, options);
  assert.equal(ninth.ok, false);
  assert.match(ninth.message, /allowance used up/);
  assert.equal(first.calls.length + second.calls.length, 8);
  assert.equal(second.ledger.snapshot().attempts.length, 8);
});

test("a ledger cannot raise its own limit, and a held lock blocks dispatch", async () => {
  const { dir, ledger, gate, authorize, calls } = setup();
  writeFileSync(
    join(dir, "pilot.json"),
    JSON.stringify({
      version: 1,
      limit: 100,
      attempts: Array.from({ length: 8 }, (_, i) => ({ n: i + 1 })),
    }),
  );
  assert.equal(ledger.remaining(), 0);
  authorize("g01");
  assert.match((await gate.dispatch("g01", gemma.id, options)).message, /used up/);
  // Another run holds the lock: the dispatch fails without calling the provider.
  writeFileSync(join(dir, "pilot.json"), JSON.stringify({ version: 1, attempts: [] }));
  writeFileSync(join(dir, "pilot.json.lock"), "");
  const locked = new DispatchGate({
    ledger: new AttemptLedger(join(dir, "pilot.json"), { lockWaitMs: 200 }),
    models: MODELS,
    runId: "r2",
    send: async () => {
      calls.push("locked");
      return { ok: true };
    },
  });
  locked.authorize({
    id: "g02",
    ref: "HEAD",
    modelId: gemma.id,
    messagesHash: messagesHash(messages),
    bound,
  });
  await assert.rejects(locked.dispatch("g02", gemma.id, options), /locked by another run/);
  assert.equal(calls.length, 0);
});

test("unreadable ledgers refuse to dispatch", () => {
  const { dir, ledger } = setup();
  writeFileSync(join(dir, "pilot.json"), "{}");
  assert.throws(() => ledger.reserve({ jobId: "g01" }), /unreadable/);
});
