// Real local D1 (workerd via Miniflare, persisted to a temp directory) for the
// #45/#46 checkpoint store. No credentials, no network, no inference.
// Proves on the D1 runtime, not just node:sqlite:
//   1. migrations 0001 + 0006 apply as D1 statements (including triggers);
//   2. the reservation trigger's RAISE(ABORT) rolls back a claim together
//      with its quota debit;
//   3. a claim is fenced against a concurrent debit from the main Studio
//      ledger (reserveGeneration) through the shared generation_quota table;
//   4. after a simulated process loss (Miniflare disposed and recreated on
//      the same persisted state), a running step is reported for
//      reconciliation, keeps its reservation, rejects a stale token, and a
//      completed step lets a fresh runner resume with the next step.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { CLAIM_SQL, claimCheckpoint, finishCheckpoint } from "../src/checkpoint-store.mjs";
import { nextGenerationStep } from "../src/resumable-generation.mjs";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "../src/generation.mjs";
import { reserveGeneration } from "../src/worker.mjs";

const persist = mkdtempSync(join(tmpdir(), "liveward-d1-"));
const start = () =>
  new Miniflare({
    resourcePersistencePath: persist,
    workers: [
      {
        config: {
          name: "d1-checkpoints",
          compatibilityDate: "2026-03-24",
          env: { DB: { type: "d1", id: "liveward-local" } },
          manifest: {
            mainModule: "m.mjs",
            modules: {
              "m.mjs": { type: "esm", contents: "export default{fetch(){return new Response()}}" },
            },
          },
        },
      },
    ],
    cf: false,
  });

// Splits a migration into statements the way D1 migrations apply them:
// semicolons end a statement except inside CREATE TRIGGER ... BEGIN ... END.
function statements(sql) {
  const out = [];
  let current = "";
  let inTrigger = false;
  for (const raw of sql.split("\n")) {
    const line = raw.replace(/--.*$/, "");
    if (!line.trim()) continue;
    current += line + "\n";
    if (/^\s*CREATE TRIGGER/i.test(line)) inTrigger = true;
    if (inTrigger ? /^\s*END;\s*$/i.test(line) : /;\s*$/.test(line)) {
      out.push(current.trim());
      current = "";
      inTrigger = false;
    }
  }
  assert.equal(current.trim(), "", "migration ends with a complete statement");
  return out;
}

const migration = (name) => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");
const day = "2030-01-15";
const now = Date.UTC(2030, 0, 15, 12);
const ledger = async (db) => ({
  attempts: (await db.prepare("SELECT count FROM generation_quota WHERE day=?").bind(day).first())
    ?.count,
  neurons: (
    await db
      .prepare("SELECT count FROM generation_quota WHERE day=?")
      .bind("!neurons:" + day)
      .first()
  )?.count,
});
async function snapshot(db) {
  const l = await ledger(db);
  const attempts = l.attempts ?? 0;
  const neurons = l.neurons ?? 0;
  return {
    day,
    verified: true,
    validUntil: now + 60000,
    ledgerAttempts: attempts,
    ledgerNeurons: neurons,
    availableAttempts: DAILY_ATTEMPT_LIMIT - attempts,
    availableNeurons: DAILY_NEURON_LIMIT - neurons,
    dailyCeiling: DAILY_NEURON_LIMIT,
  };
}
async function loadJob(db, jobId) {
  const job = await db
    .prepare("SELECT state, revision FROM generation_jobs WHERE id=?")
    .bind(jobId)
    .first();
  const steps = (
    await db
      .prepare(
        "SELECT id, state, max_neurons, artifact FROM generation_steps WHERE job_id=? ORDER BY position",
      )
      .bind(jobId)
      .all()
  ).results;
  return {
    state: job.state,
    revision: job.revision,
    steps: steps.map((s) => ({
      id: s.id,
      state: s.state,
      maxNeurons: s.max_neurons,
      ...(s.artifact ? { artifactId: s.id } : {}),
    })),
  };
}

let mf = start();
try {
  let db = await mf.getD1Database("DB");

  // 1. Migrations apply as D1 statements.
  for (const file of ["0001_initial.sql", "0006_generation_checkpoints.sql"])
    await db.batch(statements(migration(file)).map((s) => db.prepare(s)));
  const triggers = (
    await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all()
  ).results.map((r) => r.name);
  assert.deepEqual(triggers, ["generation_step_reservation", "generation_step_revision"]);
  for (const job of ["job-a", "job-b"]) {
    await db.batch([
      db
        .prepare(
          "INSERT INTO generation_jobs(id,owner_id,state,expires_at,plan_json) VALUES (?,'owner','active',?,'{}')",
        )
        .bind(job, now + 86400000),
      db
        .prepare(
          "INSERT INTO generation_steps(job_id,id,position,max_neurons) VALUES (?,'hero',0,600),(?,'menu',1,600)",
        )
        .bind(job, job),
    ]);
  }

  // 2. The trigger aborts an over-budget claim and rolls back the step change.
  await db
    .prepare("INSERT INTO generation_quota(day,count) VALUES (?,1),(?,9800)")
    .bind(day, "!neurons:" + day)
    .run();
  await assert.rejects(
    db
      .prepare(CLAIM_SQL)
      .bind("raw-ticket", day, "job-a", "hero", 600, "owner", 0, now, 1, 9800)
      .all(),
    /checkpoint quota unavailable/,
  );
  assert.equal(
    (
      await db
        .prepare("SELECT state FROM generation_steps WHERE job_id='job-a' AND id='hero'")
        .first()
    ).state,
    "pending",
  );
  assert.deepEqual(await ledger(db), { attempts: 1, neurons: 9800 });
  await db.prepare("DELETE FROM generation_quota").run();

  // 3. A Studio generation between snapshot and claim fences the claim.
  const stale = await snapshot(db);
  assert.ok(await reserveGeneration(db, day, 400));
  assert.equal(
    await claimCheckpoint(
      db,
      {
        ownerId: "owner",
        jobId: "job-a",
        stepId: "hero",
        revision: 0,
        token: "t-stale",
        maxNeurons: 600,
      },
      stale,
      now,
    ),
    null,
  );
  assert.deepEqual(await ledger(db), { attempts: 1, neurons: 400 });

  // A claim on a fresh snapshot debits the shared ledger once.
  const ticketA = await claimCheckpoint(
    db,
    {
      ownerId: "owner",
      jobId: "job-a",
      stepId: "hero",
      revision: 0,
      token: "t-a1",
      maxNeurons: 600,
    },
    await snapshot(db),
    now,
  );
  assert.ok(ticketA);
  const ticketB = await claimCheckpoint(
    db,
    {
      ownerId: "owner",
      jobId: "job-b",
      stepId: "hero",
      revision: 0,
      token: "t-b1",
      maxNeurons: 600,
    },
    await snapshot(db),
    now,
  );
  assert.ok(ticketB);
  assert.ok(await finishCheckpoint(db, ticketB, "owner", "<section>hero</section>", now));
  assert.deepEqual(await ledger(db), { attempts: 3, neurons: 1600 });

  // 4. Process loss: job-a was claimed (dispatch outcome unknown) and never finished.
  await mf.dispose();
  mf = start();
  db = await mf.getD1Database("DB");

  const a = await loadJob(db, "job-a");
  assert.deepEqual(nextGenerationStep(a, await snapshot(db), now), {
    status: "reconciliation_required",
    stepId: "hero",
  });
  // A stale or forged token cannot complete it; the reservation is kept.
  assert.equal(
    await finishCheckpoint(db, { ...ticketA, token: "t-forged" }, "owner", "<p>x</p>", now),
    false,
  );
  assert.equal(await finishCheckpoint(db, ticketA, "owner", null, now), true);
  assert.equal(
    (
      await db
        .prepare("SELECT state FROM generation_steps WHERE job_id='job-a' AND id='hero'")
        .first()
    ).state,
    "uncertain",
  );
  assert.equal(await finishCheckpoint(db, ticketA, "owner", "<p>late</p>", now), false);
  assert.deepEqual(await ledger(db), { attempts: 3, neurons: 1600 }, "no refund on uncertainty");
  assert.equal(
    nextGenerationStep(await loadJob(db, "job-a"), await snapshot(db), now).status,
    "reconciliation_required",
  );

  // job-b resumes with its next step from persisted state.
  const b = await loadJob(db, "job-b");
  const decision = nextGenerationStep(b, await snapshot(db), now);
  assert.deepEqual(decision, { status: "reservation_required", stepId: "menu", maxNeurons: 600 });
  const resumed = await claimCheckpoint(
    db,
    {
      ownerId: "owner",
      jobId: "job-b",
      stepId: "menu",
      revision: b.revision,
      token: "t-b2",
      maxNeurons: 600,
    },
    await snapshot(db),
    now,
  );
  assert.ok(resumed);
  assert.ok(await finishCheckpoint(db, resumed, "owner", "<section>menu</section>", now));
  assert.equal(
    nextGenerationStep(await loadJob(db, "job-b"), null, now).status,
    "ready_for_validation",
  );
  console.log(
    "PASS: local D1 migrations and triggers, trigger rollback, shared-ledger fencing, restart reconciliation and resume",
  );
} finally {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
