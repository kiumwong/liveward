import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { claimCheckpoint, finishCheckpoint } from "../src/checkpoint-store.mjs";

const now = Date.UTC(2026, 11, 6);
const day = "2026-12-06";
const quota = {
  day,
  verified: true,
  validUntil: now + 1000,
  availableNeurons: 1000,
  availableAttempts: 1,
  ledgerAttempts: 0,
  ledgerNeurons: 0,
};
const request = {
  ownerId: "owner",
  jobId: "job",
  stepId: "hero",
  revision: 0,
  token: "ticket-1",
  maxNeurons: 1000,
};

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  const migration = new URL("../migrations/0006_generation_checkpoints.sql", import.meta.url);
  db.exec(readFileSync(migration, "utf8"));
  const jobSql = "INSERT INTO generation_jobs(id,owner_id,state,expires_at,plan_json)";
  const insertJob = db.prepare(jobSql + " VALUES (?,?,'active',?,'{}')");
  const stepSql = "INSERT INTO generation_steps(job_id,id,position,max_neurons)";
  const insertSteps = db.prepare(stepSql + " VALUES (?,'hero',0,1000),(?,'menu',1,1000)");
  for (const job of ["job", "other"]) {
    insertJob.run(job, "owner", now + 10000);
    insertSteps.run(job, job);
  }
  const adapter = {
    prepare: (sql) => ({
      bind: (...values) => ({
        all: async () => {
          const params = Object.fromEntries(values.map((v, i) => ["?" + (i + 1), v]));
          return { success: true, results: db.prepare(sql).all(params) };
        },
      }),
    }),
  };
  return { db, adapter };
}

test("atomic claim rejects stale snapshots across jobs", async (t) => {
  const { db, adapter } = fixture(t);
  const first = await claimCheckpoint(adapter, request, quota, now);
  assert.equal(first.token, "ticket-1");
  assert.equal(db.prepare("SELECT count FROM generation_quota WHERE day=?").get(day).count, 1);
  const key = "!neurons:" + day;
  assert.equal(db.prepare("SELECT count FROM generation_quota WHERE day=?").get(key).count, 1000);
  const other = { ...request, jobId: "other", token: "ticket-2" };
  assert.equal(await claimCheckpoint(adapter, other, quota, now), null);
  assert.equal(await claimCheckpoint(adapter, request, quota, now), null);
  const job = db.prepare("SELECT revision FROM generation_jobs WHERE id='job'").get();
  assert.equal(job.revision, 1);
});

test("claim requires order, owner, fresh evidence and model bound", async (t) => {
  const { db, adapter } = fixture(t);
  for (const r of [
    { ...request, stepId: "menu" },
    { ...request, ownerId: "wrong" },
    { ...request, maxNeurons: 999 },
  ]) {
    assert.equal(await claimCheckpoint(adapter, r, quota, now), null);
  }
  for (const q of [
    { ...quota, validUntil: now },
    { ...quota, day: "2026-12-05" },
  ]) {
    assert.equal(await claimCheckpoint(adapter, request, q, now), null);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM generation_quota").get().n, 0);
});

test("completion fences tickets and cancellation retains quota", async (t) => {
  const { db, adapter } = fixture(t);
  const ticket = await claimCheckpoint(adapter, request, quota, now);
  const stale = { ...ticket, token: "bad" };
  assert.equal(await finishCheckpoint(adapter, stale, "owner", "html", now), false);
  assert.equal(await finishCheckpoint(adapter, ticket, "owner", "html", now), true);
  assert.equal(await finishCheckpoint(adapter, ticket, "owner", "again", now), false);
  const next = { ...request, stepId: "menu", revision: 2, token: "ticket-2" };
  const fresh = { ...quota, ledgerAttempts: 1, ledgerNeurons: 1000 };
  const second = await claimCheckpoint(adapter, next, fresh, now);
  db.exec("UPDATE generation_jobs SET state='cancelled' WHERE id='job'");
  assert.equal(await finishCheckpoint(adapter, second, "owner", "html", now), false);
  assert.equal(db.prepare("SELECT count FROM generation_quota WHERE day=?").get(day).count, 2);
});

test("ambiguous work remains reserved and cannot be reclaimed", async (t) => {
  const { db, adapter } = fixture(t);
  const ticket = await claimCheckpoint(adapter, request, quota, now);
  assert.equal(await finishCheckpoint(adapter, ticket, "owner", null, now), true);
  const fresh = { ...quota, ledgerAttempts: 1, ledgerNeurons: 1000 };
  assert.equal(await claimCheckpoint(adapter, { ...request, revision: 2 }, fresh, now), null);
  const sql = "SELECT state FROM generation_steps WHERE id='hero' AND job_id='job'";
  const row = db.prepare(sql).get();
  assert.equal(row.state, "uncertain");
});

test("checkpoint trigger caps match the shared daily limits", async () => {
  const { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } = await import("../src/generation.mjs");
  const sql = readFileSync(
    new URL("../migrations/0006_generation_checkpoints.sql", import.meta.url),
    "utf8",
  );
  const attempts = [...sql.matchAll(/NEW\.quota_day\), 0\) NOT BETWEEN 0 AND (\d+)$/gm)];
  const neurons = [...sql.matchAll(/NOT BETWEEN 0 AND (\d+) - NEW\.max_neurons/g)];
  assert.deepEqual(
    attempts.map((m) => Number(m[1])),
    [DAILY_ATTEMPT_LIMIT - 1],
  );
  assert.deepEqual(
    neurons.map((m) => Number(m[1])),
    [DAILY_NEURON_LIMIT],
  );
});
