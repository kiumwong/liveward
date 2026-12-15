// Dispatch gate and persistent attempt ledger for the benchmark runner.
//
// Every outbound inference call goes through DispatchGate.dispatch(), which
// (1) accepts it only for a job the runner authorized after its capacity
// check, once; (2) re-derives the worst-case neuron bound from the exact
// request and refuses anything above the checked bound; and (3) records the
// attempt in the ledger *before* the call, refusing it when the pilot's
// attempt allowance is used up. Failed and interrupted calls stay counted.
// The ledger is a file shared by every run of a pilot, so the count
// survives restarts, and a lock file serializes concurrent runs.
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

export const PILOT_ATTEMPT_LIMIT = 8; // founder-approved screening pilot: eight attempts total
const LOCK_WAIT_MS = 15000;

export const messagesHash = (messages) =>
  createHash("sha256").update(JSON.stringify(messages)).digest("hex");

// Worst-case neurons for a request, computed by the runner itself from the
// exact options it is about to send, with the runner's own model registry
// (the same arithmetic as dispatchBound in src/generation.mjs).
export function requestBound(models, modelId, options) {
  const model = Object.values(models).find((m) => m.id === modelId);
  if (!model || !options || !Array.isArray(options.messages)) return null;
  const allowed = new Set(["messages", "max_tokens", "max_completion_tokens"]);
  if (Object.keys(options).some((k) => !allowed.has(k))) return null;
  const output = options.max_tokens ?? options.max_completion_tokens;
  if (!Number.isSafeInteger(output) || output <= 0 || output > model.max) return null;
  const input = new TextEncoder().encode(JSON.stringify(options.messages)).byteLength + 1024;
  if (input + output > model.contextWindow) return null;
  return Math.ceil(
    (input * model.neuronsPerMTokens.input + model.max * model.neuronsPerMTokens.output) / 1e6,
  );
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class AttemptLedger {
  constructor(path, { limit = PILOT_ATTEMPT_LIMIT, lockWaitMs = LOCK_WAIT_MS } = {}) {
    this.path = path;
    this.lockWaitMs = lockWaitMs;
    this.lock = path + ".lock";
    this.limit = Math.min(limit, PILOT_ATTEMPT_LIMIT);
  }

  #withLock(fn) {
    const deadline = Date.now() + this.lockWaitMs;
    let fd;
    for (;;) {
      try {
        fd = openSync(this.lock, "wx");
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (Date.now() > deadline)
          throw new Error(
            `Attempt ledger is locked by another run (${this.lock}). If no run is active, delete the lock file.`,
          );
        sleep(100);
      }
    }
    try {
      return fn();
    } finally {
      closeSync(fd);
      unlinkSync(this.lock);
    }
  }

  #read() {
    if (!existsSync(this.path)) return { version: 1, limit: this.limit, attempts: [] };
    const data = JSON.parse(readFileSync(this.path, "utf8"));
    if (data?.version !== 1 || !Array.isArray(data.attempts))
      throw new Error("Attempt ledger is unreadable; refusing to dispatch.");
    return data;
  }

  #write(data) {
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
    renameSync(tmp, this.path);
  }

  snapshot() {
    return existsSync(this.path) ? this.#read() : { version: 1, limit: this.limit, attempts: [] };
  }

  remaining() {
    const data = this.snapshot();
    return Math.max(0, Math.min(this.limit, data.limit ?? this.limit) - data.attempts.length);
  }

  // Count the attempt before the call. Returns its number, or null when the
  // pilot allowance is used up.
  reserve(entry) {
    return this.#withLock(() => {
      const data = this.#read();
      const limit = Math.min(this.limit, data.limit ?? this.limit);
      if (data.attempts.length >= limit) return null;
      const n = data.attempts.length + 1;
      data.limit = limit;
      data.attempts.push({ n, at: new Date().toISOString(), status: "dispatched", ...entry });
      this.#write(data);
      return n;
    });
  }

  settle(n, outcome) {
    this.#withLock(() => {
      const data = this.#read();
      const a = data.attempts.find((x) => x.n === n);
      if (a) Object.assign(a, outcome, { settledAt: new Date().toISOString() });
      this.#write(data);
    });
  }

  lockAge() {
    return existsSync(this.lock) ? Date.now() - statSync(this.lock).mtimeMs : null;
  }
}

export class DispatchGate {
  // send(modelId, options) performs the real call and resolves to
  // { ok, status?, result?, message? }.
  constructor({ ledger, models, send, runId }) {
    this.ledger = ledger;
    this.models = models;
    this.send = send;
    this.runId = runId;
    this.tickets = new Map();
  }

  // Called by the runner after the capacity check passed for this job.
  authorize(job) {
    this.tickets.set(job.id, {
      jobId: job.id,
      ref: job.ref,
      modelId: job.modelId,
      hash: job.messagesHash,
      bound: job.bound,
      used: false,
    });
  }

  async dispatch(jobId, modelId, options) {
    const refuse = (message) => ({ ok: false, status: 403, message, refused: true });
    const t = this.tickets.get(jobId);
    if (!t) return refuse("dispatch not authorized for this job");
    if (t.used) return refuse("duplicate dispatch for this job");
    t.used = true;
    if (modelId !== t.modelId) return refuse("model differs from the authorized job");
    if (messagesHash(options?.messages) !== t.hash)
      return refuse("request differs from the authorized job");
    const bound = requestBound(this.models, modelId, options);
    if (bound === null || bound > t.bound) return refuse("request exceeds the checked bound");
    const n = this.ledger.reserve({
      runId: this.runId,
      jobId,
      ref: t.ref,
      modelId,
      bound,
    });
    if (n === null) return refuse("pilot attempt allowance used up");
    let reply;
    try {
      reply = await this.send(modelId, options);
    } catch (e) {
      reply = { ok: false, status: e?.name === "TimeoutError" ? 504 : 0, message: "network" };
    }
    const usage = reply.ok ? reply.result?.usage : null;
    this.ledger.settle(n, {
      status: reply.ok ? "returned" : `error ${reply.status}`,
      inputTokens: usage?.prompt_tokens ?? null,
      outputTokens: usage?.completion_tokens ?? null,
    });
    return reply;
  }
}
