// Tests for the durable reservation ledger (finding 1 of ChatGPT's PR #34
// review). All fixtures are synthetic; the ledger lives in a temp
// workspace and never touches production.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  inspectWorkspaceLock,
  markDispatched,
  readReservations,
  reconcileLedger,
  reserveAttempt,
  settleReservation,
} from "../scripts/benchmark/ledger.mjs";

const NOW = new Date("2026-12-04T10:00:00.000Z").getTime();
const RUN_ID = "pilot-test-001";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "liveward-bench-ledger-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function reserve(workspaceDir, attemptId, overrides = {}) {
  return reserveAttempt({
    workspaceDir,
    runId: RUN_ID,
    attemptId,
    modelKey: "qwen",
    condition: "unguided",
    maxNeurons: 10000,
    dailyAttemptCeiling: 8,
    quotaToday: 3,
    dashboardRemainingNeurons: 1000000,
    nowMs: NOW,
    ...overrides,
  });
}

test("reserveAttempt creates a private reservation file and reads it back", async (t) => {
  const dir = await tempDir(t);
  const reservation = await reserve(dir, "B01");
  assert.equal(reservation.state, "reserved");
  assert.equal(reservation.attemptId, "B01");
  assert.equal(reservation.utcDay, "2026-12-04");
  const stored = await readReservations({ workspaceDir: dir, runId: RUN_ID });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].attemptId, "B01");
  const info = await stat(join(dir, RUN_ID, "ledger", "reservations", "B01.json"));
  assert.equal(info.mode & 0o777, 0o600);
  const ledgerInfo = await stat(join(dir, RUN_ID, "ledger", "reservations"));
  assert.equal(ledgerInfo.mode & 0o777, 0o700);
});

test("concurrent starts for the same attempt: exactly one reservation wins", async (t) => {
  const dir = await tempDir(t);
  const results = await Promise.allSettled([reserve(dir, "B01"), reserve(dir, "B01")]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.match(lost[0].reason.message, /already has a reservation/);
  assert.equal(lost[0].reason.code, "attempt_reserved");
  assert.equal((await readReservations({ workspaceDir: dir, runId: RUN_ID })).length, 1);
});

test("multiple distinct attempts against a nearly exhausted allowance", async (t) => {
  const dir = await tempDir(t);
  // Ceiling 8, D1 already 7: only one attempt remains.
  await reserve(dir, "B01", { quotaToday: 7 });
  await assert.rejects(
    () => reserve(dir, "B02", { quotaToday: 7 }),
    /only 0 of 8 daily attempts remain/,
  );
  // The first reservation still counts after a fresh read (restart).
  const summary = await reconcileLedger({
    workspaceDir: dir,
    runId: RUN_ID,
    quotaToday: 7,
    dailyAttemptCeiling: 8,
    dashboardRemainingNeurons: 1000000,
    nowMs: NOW,
  });
  assert.equal(summary.totalConsumedToday, 8);
  assert.equal(summary.remainingAttempts, 0);
});

test("an interrupted dispatch stays consumed across restart", async (t) => {
  const dir = await tempDir(t);
  await reserve(dir, "B01", { quotaToday: 7 });
  // Simulate a crash after dispatch: mark dispatched, never settle.
  await markDispatched({ workspaceDir: dir, runId: RUN_ID, attemptId: "B01", nowMs: NOW });
  // A fresh process reading the ledger still counts it.
  const summary = await reconcileLedger({
    workspaceDir: dir,
    runId: RUN_ID,
    quotaToday: 7,
    dailyAttemptCeiling: 8,
    dashboardRemainingNeurons: 1000000,
    nowMs: NOW,
  });
  assert.equal(summary.ledgerToday, 1);
  assert.equal(summary.totalConsumedToday, 8);
  assert.equal(summary.remainingAttempts, 0);
  await assert.rejects(() => reserve(dir, "B02", { quotaToday: 7 }), /daily attempts remain/);
  // Settling it does not release the attempt (the bound stays held).
  await settleReservation({
    workspaceDir: dir,
    runId: RUN_ID,
    attemptId: "B01",
    status: "failed",
    actualNeurons: 500,
    nowMs: NOW,
  });
  const after = await reconcileLedger({
    workspaceDir: dir,
    runId: RUN_ID,
    quotaToday: 7,
    dailyAttemptCeiling: 8,
    dashboardRemainingNeurons: 1000000,
    nowMs: NOW,
  });
  assert.equal(after.remainingAttempts, 0);
  assert.equal(after.reservedNeuronsToday, 10000);
});

test("reconciliation counts competing D1 usage and pre-ledger records", async (t) => {
  const dir = await tempDir(t);
  // A record file with no reservation (written by the pre-ledger path).
  const attemptsDir = join(dir, RUN_ID, "attempts");
  await mkdir(attemptsDir, { recursive: true });
  await writeFile(
    join(attemptsDir, "B09.json"),
    JSON.stringify({ attemptId: "B09", createdAtUtc: "2026-12-04T09:00:00.000Z" }),
  );
  const summary = await reconcileLedger({
    workspaceDir: dir,
    runId: RUN_ID,
    quotaToday: 3,
    dailyAttemptCeiling: 8,
    dashboardRemainingNeurons: 1000000,
    nowMs: NOW,
  });
  assert.equal(summary.recordedToday, 1);
  assert.deepEqual(summary.unreservedRecords, ["B09"]);
  assert.equal(summary.totalConsumedToday, 4);
  // Without a reservation there is no known cost bound: never dispatch again.
  assert.equal(summary.remainingNeurons, 0);
  await assert.rejects(() => reserve(dir, "B01"), { code: "cost_unknown" });
});

test("cost reservations hold the bound against the dashboard allowance", async (t) => {
  const dir = await tempDir(t);
  await reserve(dir, "B01", { dashboardRemainingNeurons: 15000 });
  // 10000 reserved + 10000 more exceeds the 15000 remaining.
  await assert.rejects(
    () => reserve(dir, "B02", { dashboardRemainingNeurons: 15000 }),
    /exceeds remaining free allowance/,
  );
  const summary = await reconcileLedger({
    workspaceDir: dir,
    runId: RUN_ID,
    quotaToday: 3,
    dailyAttemptCeiling: 8,
    dashboardRemainingNeurons: 15000,
    nowMs: NOW,
  });
  assert.equal(summary.reservedNeuronsToday, 10000);
  assert.equal(summary.remainingNeurons, 5000);
});

test("a corrupt reservation file fails closed", async (t) => {
  const dir = await tempDir(t);
  await reserve(dir, "B01");
  await writeFile(join(dir, RUN_ID, "ledger", "reservations", "B01.json"), "{not json");
  const isCorrupt = (error) => {
    assert.equal(error.code, "ledger_corrupt");
    return true;
  };
  await assert.rejects(() => readReservations({ workspaceDir: dir, runId: RUN_ID }), isCorrupt);
  await assert.rejects(() => reserve(dir, "B02"), isCorrupt);
});

test("markDispatched and settleReservation enforce state order", async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    () => markDispatched({ workspaceDir: dir, runId: RUN_ID, attemptId: "B01", nowMs: NOW }),
    /unreadable|ENOENT/,
  );
  await reserve(dir, "B01");
  const dispatched = await markDispatched({
    workspaceDir: dir,
    runId: RUN_ID,
    attemptId: "B01",
    nowMs: NOW,
  });
  assert.equal(dispatched.state, "dispatched");
  assert.ok(dispatched.dispatchedAtUtc);
  await assert.rejects(
    () => markDispatched({ workspaceDir: dir, runId: RUN_ID, attemptId: "B01", nowMs: NOW }),
    /not reserved/,
  );
  const settled = await settleReservation({
    workspaceDir: dir,
    runId: RUN_ID,
    attemptId: "B01",
    status: "completed",
    actualNeurons: 9000,
    actualInputTokens: 3000,
    actualOutputTokens: 5000,
    nowMs: NOW,
  });
  assert.equal(settled.state, "completed");
  assert.equal(settled.actualNeurons, 9000);
  await assert.rejects(
    () =>
      settleReservation({
        workspaceDir: dir,
        runId: RUN_ID,
        attemptId: "B01",
        status: "completed",
        nowMs: NOW,
      }),
    /not open/,
  );
});

test("simultaneous distinct cells cannot both claim the last daily attempt", async (t) => {
  const dir = await tempDir(t);
  const results = await Promise.allSettled([
    reserve(dir, "B01", { quotaToday: 7 }),
    reserve(dir, "B02", { quotaToday: 7 }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.code, "allowance_insufficient");
});

test("simultaneous distinct cells cannot both spend the last neuron balance", async (t) => {
  const dir = await tempDir(t);
  const results = await Promise.allSettled([
    reserve(dir, "B01", { dashboardRemainingNeurons: 15000 }),
    reserve(dir, "B02", { dashboardRemainingNeurons: 15000 }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.code, "cost_exceeds_allowance");
});

test("a second run cannot bypass the workspace reservation ledger", async (t) => {
  const dir = await tempDir(t);
  await reserve(dir, "B01");
  await assert.rejects(() => reserve(dir, "B01", { runId: "other-pilot" }), {
    code: "ledger_run_conflict",
  });
});

test("directory read failures cannot be treated as empty allowance", async (t) => {
  const dir = await tempDir(t);
  const parent = join(dir, RUN_ID, "ledger");
  await mkdir(parent, { recursive: true });
  await writeFile(join(parent, "reservations"), "not a directory");
  await assert.rejects(() => readReservations({ workspaceDir: dir, runId: RUN_ID }), {
    code: "ledger_unreadable",
  });
});

test("a corrupt reservation bound fails closed instead of counting zero cost", async (t) => {
  const dir = await tempDir(t);
  const reservation = await reserve(dir, "B01");
  await writeFile(
    join(dir, RUN_ID, "ledger", "reservations", "B01.json"),
    JSON.stringify({ ...reservation, maxNeurons: null }),
  );
  await assert.rejects(() => reserve(dir, "B02"), { code: "ledger_corrupt" });
});

test("a prior-day cell cannot be reserved again", async (t) => {
  const dir = await tempDir(t);
  await reserve(dir, "B01");
  await assert.rejects(() => reserve(dir, "B01", { nowMs: NOW + 86400000 }), {
    code: "attempt_reserved",
  });
});

test("a legacy workspace cannot switch run IDs before marker creation", async (t) => {
  const dir = await tempDir(t);
  const attempts = join(dir, "old-run", "attempts");
  await mkdir(attempts, { recursive: true });
  await writeFile(join(attempts, "B01.json"), "{}");
  await assert.rejects(() => reserve(dir, "B01"), { code: "ledger_run_conflict" });
});

test("a retained lock exposes owner evidence and never steals a live lock", async (t) => {
  const dir = await tempDir(t);
  const lock = join(dir, ".ledger-lock");
  await mkdir(lock);
  const owner = {
    pid: process.pid,
    hostname: hostname(),
    acquiredAtUtc: new Date(NOW).toISOString(),
  };
  await writeFile(join(lock, "owner.json"), JSON.stringify(owner));
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner, liveness: "present" });
  await assert.rejects(() => reserve(dir, "B01"), { code: "ledger_locked" });
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner, liveness: "present" });
});

test("missing or foreign lock owner evidence cannot authorize recovery", async (t) => {
  const dir = await tempDir(t);
  const lock = join(dir, ".ledger-lock");
  await mkdir(lock);
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner: null, liveness: "unknown" });
  const owner = {
    pid: process.pid,
    hostname: hostname() + "-other",
    acquiredAtUtc: new Date(NOW).toISOString(),
  };
  await writeFile(join(lock, "owner.json"), JSON.stringify(owner));
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner, liveness: "unknown" });
});

test("inspectWorkspaceLock distinguishes an absent lock from one without evidence", async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner: null, liveness: "absent" });
  const lock = join(dir, ".ledger-lock");
  await mkdir(lock);
  assert.deepEqual(await inspectWorkspaceLock(dir), { owner: null, liveness: "unknown" });
});

test("both state transitions reject invalid run and attempt identifiers", async (t) => {
  const dir = await tempDir(t);
  for (const invalid of [
    { runId: "../outside", attemptId: "B01" },
    { runId: RUN_ID, attemptId: "../outside" },
  ]) {
    const args = { workspaceDir: dir, ...invalid };
    await assert.rejects(() => markDispatched(args), { code: "ledger_identifier" });
    await assert.rejects(() => settleReservation({ ...args, status: "failed" }), {
      code: "ledger_identifier",
    });
  }
});
