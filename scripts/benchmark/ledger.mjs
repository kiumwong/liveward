// Durable operator-controlled reservation ledger for benchmark attempts
// (finding 1 of ChatGPT's PR #34 review).
//
// Problem with the first draft: runAttempt checked for an existing attempt
// record before inference and wrote it afterwards. Two processes could both
// pass the check, and an interruption after dispatch left a billed attempt
// available for replay. Preflight also subtracted only production D1 usage,
// although runner calls never increment D1 — so runner usage was invisible
// to the allowance.
//
// Design: one reservation file per attempt, created atomically with O_EXCL
// ("wx"). The reservation is made BEFORE dispatch and counts as consumed
// from the moment it exists — including across restart and after an
// interrupted dispatch. State transitions (reserved -> dispatched ->
// completed/failed) are atomic renames of the reservation file. The daily
// accounting is:
//   consumed = D1 quotaToday (app usage, read fresh by the runner
//   immediately before reserving)
//            + ledger reservations for the UTC day (every state counts)
//            + attempt records without a reservation (pre-ledger records)
// and the cost accounting holds each reservation at its conservative bound
// for the UTC day (never released downward: a failed or interrupted attempt
// may still have been billed). Only non-identifying aggregates leave the
// workspace; the ledger itself stays in the restricted workspace.
import { mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { assertPathWithinWorkspace, ensurePrivateDir } from "./workspace.mjs";

export class LedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

export function utcDayOf(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function ledgerDir(workspaceDir, runId) {
  return join(workspaceDir, runId, "ledger");
}

function reservationsDir(workspaceDir, runId) {
  return join(ledgerDir(workspaceDir, runId), "reservations");
}

function reservationPath(workspaceDir, runId, attemptId) {
  return join(reservationsDir(workspaceDir, runId), `${attemptId}.json`);
}

// Only a genuinely absent directory denotes an empty ledger. A failed read
// (permissions, ENOTDIR, IO) must never restore the free allowance.
async function readNames(dir) {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw new LedgerError("ledger_unreadable", "cannot read benchmark ledger directory");
  }
}

function assertIdentifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value))
    throw new LedgerError("ledger_identifier", "invalid ledger identifier");
}

// A directory creation is atomic across local processes. Never steal a lock
// based on age. Recovery requires positive operator confirmation of quiescence.
async function withWorkspaceLock(workspaceDir, action) {
  await ensurePrivateDir(workspaceDir).catch(() => {
    throw new LedgerError("ledger_unreadable", "cannot prepare ledger workspace");
  });
  const lock = join(workspaceDir, ".ledger-lock");
  const ownerPath = join(lock, "owner.json");
  await assertPathWithinWorkspace(workspaceDir, ownerPath);
  for (let i = 0; ; i++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if (error?.code !== "EEXIST")
        throw new LedgerError("ledger_unreadable", "cannot acquire ledger lock");
      if (i >= 100)
        throw new LedgerError("ledger_locked", "ledger locked; inspect owner before recovery");
      await delay(20);
    }
  }
  try {
    await writeFile(
      ownerPath,
      JSON.stringify({
        pid: process.pid,
        hostname: hostname(),
        acquiredAtUtc: new Date().toISOString(),
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch {
    // No action ran under this lock, so release it rather than wedging the
    // pilot with a lock that carries no owner evidence.
    await rmdir(lock).catch(() => {});
    throw new LedgerError("ledger_unreadable", "cannot record lock owner; lock released");
  }
  let result;
  let failed = false;
  let failure;
  try {
    result = await action();
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await unlink(ownerPath);
    await rmdir(lock);
  } catch {
    // Preserve the original failure; a leftover lock blocks future reservations.
    if (!failed) throw new LedgerError("ledger_unreadable", "cannot release ledger lock");
  }
  if (failed) throw failure;
  return result;
}

// Read-only evidence for manual recovery. Liveness is one of "present" (the
// owner PID is alive on this host), "missing" (same host, PID gone),
// "unknown" (a lock exists but its owner evidence is missing, malformed or
// foreign) or "absent" (no lock directory at all). A same-host missing PID
// is evidence, not permission to remove a lock: PID namespaces and reuse
// remain possible.
export async function inspectWorkspaceLock(workspaceDir) {
  const lock = join(workspaceDir, ".ledger-lock");
  const path = join(lock, "owner.json");
  await assertPathWithinWorkspace(workspaceDir, path);
  try {
    await readdir(lock);
  } catch (error) {
    if (error?.code === "ENOENT") return { owner: null, liveness: "absent" };
    throw new LedgerError("ledger_unreadable", "cannot inspect ledger lock");
  }
  let owner;
  try {
    owner = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return { owner: null, liveness: "unknown" };
  }
  if (
    !owner ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid <= 0 ||
    typeof owner.hostname !== "string" ||
    !Number.isFinite(Date.parse(owner.acquiredAtUtc))
  )
    return { owner: null, liveness: "unknown" };
  if (owner.hostname !== hostname()) return { owner, liveness: "unknown" };
  try {
    process.kill(owner.pid, 0);
    return { owner, liveness: "present" };
  } catch (error) {
    return { owner, liveness: error?.code === "ESRCH" ? "missing" : "unknown" };
  }
}

// One frozen pilot per restricted workspace. This prevents a second run ID
// from bypassing the shared day allowance. Other accounts/workspaces and
// production usage still require operator-side coordination.
async function claimWorkspaceRun(workspaceDir, runId) {
  const marker = join(workspaceDir, ".ledger-run");
  await assertPathWithinWorkspace(workspaceDir, marker);
  let owner;
  try {
    owner = await readFile(marker, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT")
      throw new LedgerError("ledger_unreadable", "cannot read workspace run marker");
    // A pre-marker workspace may already contain a different pilot.
    const entries = await readdir(workspaceDir, { withFileTypes: true }).catch(() => {
      throw new LedgerError("ledger_unreadable", "cannot scan workspace for existing pilot");
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === runId || entry.name === ".ledger-lock") continue;
      const other = join(workspaceDir, entry.name);
      if (
        (await readNames(join(other, "ledger", "reservations"))).length ||
        (await readNames(join(other, "attempts"))).length
      )
        throw new LedgerError("ledger_run_conflict", "workspace contains a different pilot");
    }
    const temp = marker + ".tmp-" + randomUUID();
    await writeFile(temp, runId, { flag: "wx", mode: 0o600 });
    await rename(temp, marker);
    return;
  }
  if (owner !== runId)
    throw new LedgerError("ledger_run_conflict", "workspace belongs to a different pilot");
}

async function writeJsonAtomic(path, value) {
  const tempPath = `${path}.tmp-${randomUUID()}`;
  await writeFile(tempPath, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
  await rename(tempPath, path);
}

async function readReservationFile(path) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new LedgerError(
      "ledger_corrupt",
      `reservation file ${path} is unreadable: ${error.message}`,
    );
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.attemptId !== "string" ||
    typeof parsed.runId !== "string" ||
    !["reserved", "dispatched", "completed", "failed"].includes(parsed.state) ||
    !Number.isFinite(parsed.maxNeurons) ||
    parsed.maxNeurons <= 0 ||
    typeof parsed.utcDay !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.utcDay)
  )
    throw new LedgerError("ledger_corrupt", "invalid reservation metadata");
  return parsed;
}

// All reservation files for a run, in attempt order. A corrupt file fails
// closed: an unreadable ledger must block the run, never be ignored.
export async function readReservations({ workspaceDir, runId }) {
  assertIdentifier(runId);
  const dir = reservationsDir(workspaceDir, runId);
  await assertPathWithinWorkspace(workspaceDir, dir);
  const names = await readNames(dir);
  const reservations = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json") || name.includes(".tmp-")) continue;
    const path = join(dir, name);
    await assertPathWithinWorkspace(workspaceDir, path);
    const entry = await readReservationFile(path);
    if (entry.runId !== runId || name !== `${entry.attemptId}.json`)
      throw new LedgerError("ledger_corrupt", "reservation identity mismatch");
    reservations.push(entry);
  }
  return reservations;
}

// Attempt ids that already have a record file (the pre-ledger path and the
// crash-after-record case). An unreadable record blocks dispatch.
async function readAttemptRecordIds({ workspaceDir, runId, nowMs = Date.now() }) {
  const dir = join(workspaceDir, runId, "attempts");
  await assertPathWithinWorkspace(workspaceDir, dir);
  const names = await readNames(dir);
  const records = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const attemptId = name.slice(0, -".json".length);
    const path = join(dir, name);
    await assertPathWithinWorkspace(workspaceDir, path);
    let day = utcDayOf(nowMs);
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (typeof parsed?.createdAtUtc === "string") day = parsed.createdAtUtc.slice(0, 10);
    } catch {
      throw new LedgerError("ledger_corrupt", "attempt record is unreadable");
    }
    records.push({ attemptId, utcDay: day, readable: true });
  }
  return records;
}

// Reconcile the caller's fresh D1 read (taken immediately before reserving)
// against the durable ledger. Other app usage between that read and
// reservation is not serialized here.
// Unresolved reservations
// (reserved/dispatched) count as consumed, including across restart; settled
// reservations keep their bound held for the UTC day.
export async function reconcileLedger({
  workspaceDir,
  runId,
  quotaToday,
  dailyAttemptCeiling,
  dashboardRemainingNeurons,
  nowMs = Date.now(),
}) {
  if (!Number.isInteger(quotaToday) || quotaToday < 0)
    throw new LedgerError("allowance_unknown", "today's app generation count is unknown");
  if (!Number.isInteger(dailyAttemptCeiling) || dailyAttemptCeiling <= 0)
    throw new LedgerError("allowance_unknown", "daily attempt ceiling is not set");
  if (!Number.isFinite(dashboardRemainingNeurons) || dashboardRemainingNeurons < 0)
    throw new LedgerError("cost_unknown", "remaining free neuron allowance is unknown");
  const day = utcDayOf(nowMs);
  const reservations = await readReservations({ workspaceDir, runId });
  const records = await readAttemptRecordIds({ workspaceDir, runId, nowMs });
  const todayReservations = reservations.filter((entry) => entry.utcDay === day);
  const todayRecordIds = new Set(
    records.filter((entry) => entry.utcDay === day).map((r) => r.attemptId),
  );
  const unreservedRecords = [...todayRecordIds].filter(
    (id) => !todayReservations.some((entry) => entry.attemptId === id),
  );
  const consumedIds = new Set([
    ...todayReservations.map((entry) => entry.attemptId),
    ...todayRecordIds,
  ]);
  const reservedNeuronsToday = todayReservations.reduce((sum, entry) => sum + entry.maxNeurons, 0);
  return {
    utcDay: day,
    quotaToday,
    ledgerToday: todayReservations.length,
    recordedToday: todayRecordIds.size,
    unreservedRecords,
    totalConsumedToday: quotaToday + consumedIds.size,
    remainingAttempts: Math.max(0, dailyAttemptCeiling - quotaToday - consumedIds.size),
    reservedNeuronsToday,
    remainingNeurons: unreservedRecords.length
      ? 0
      : Math.max(0, dashboardRemainingNeurons - reservedNeuronsToday),
    reservations: todayReservations.map((entry) => ({
      attemptId: entry.attemptId,
      state: entry.state,
      maxNeurons: entry.maxNeurons,
    })),
  };
}

// Atomically reserve one attempt BEFORE dispatch. The reservation file is
// created with O_EXCL, so exactly one process wins a concurrent start; the
// loser gets attempt_reserved. Allowance and cost are checked against the
// reconciled ledger (fresh D1 quota + every reservation + every record).
export async function reserveAttempt(args) {
  assertIdentifier(args.runId);
  assertIdentifier(args.attemptId);
  return withWorkspaceLock(args.workspaceDir, async () => {
    await claimWorkspaceRun(args.workspaceDir, args.runId);
    return reserveUnderLock(args);
  });
}

async function reserveUnderLock({
  workspaceDir,
  runId,
  attemptId,
  modelKey,
  condition,
  maxNeurons,
  dailyAttemptCeiling,
  quotaToday,
  dashboardRemainingNeurons,
  nowMs = Date.now(),
}) {
  if (!Number.isFinite(maxNeurons) || maxNeurons <= 0)
    throw new LedgerError("cost_unknown", `cost bound unknown for ${attemptId}`);
  const dir = reservationsDir(workspaceDir, runId);
  await assertPathWithinWorkspace(workspaceDir, dir);
  await ensurePrivateDir(dir, 0o700);
  const summary = await reconcileLedger({
    workspaceDir,
    runId,
    quotaToday,
    dailyAttemptCeiling,
    dashboardRemainingNeurons,
    nowMs,
  });
  // Check identity independently of the UTC day, including older records.
  const existing = await readReservations({ workspaceDir, runId });
  const records = await readAttemptRecordIds({ workspaceDir, runId, nowMs });
  if (
    existing.some((entry) => entry.attemptId === attemptId) ||
    records.some((entry) => entry.attemptId === attemptId)
  )
    throw new LedgerError(
      "attempt_reserved",
      `attempt ${attemptId} already has a reservation or record`,
    );
  if (summary.remainingAttempts < 1)
    throw new LedgerError(
      "allowance_insufficient",
      `only ${summary.remainingAttempts} of ${dailyAttemptCeiling} daily attempts remain ` +
        `(D1 ${quotaToday} + ledger ${summary.ledgerToday} + records ${summary.recordedToday}); ` +
        `attempt ${attemptId} not reserved`,
    );
  if (summary.unreservedRecords.length)
    throw new LedgerError("cost_unknown", "pre-ledger attempt has no conservative cost bound");
  if (summary.remainingNeurons < maxNeurons)
    throw new LedgerError(
      "cost_exceeds_allowance",
      `attempt bound ${maxNeurons} neurons exceeds remaining free allowance ` +
        `${summary.remainingNeurons} neurons for ${attemptId}`,
    );
  const reservation = {
    attemptId,
    runId,
    modelKey,
    condition,
    state: "reserved",
    maxNeurons,
    utcDay: summary.utcDay,
    reservedAtUtc: new Date(nowMs).toISOString(),
    dispatchedAtUtc: null,
    settledAtUtc: null,
    actualNeurons: null,
    actualInputTokens: null,
    actualOutputTokens: null,
    quotaTodayAtReserve: quotaToday,
    dashboardRemainingNeuronsAtReserve: dashboardRemainingNeurons,
    pid: process.pid,
  };
  const path = reservationPath(workspaceDir, runId, attemptId);
  await assertPathWithinWorkspace(workspaceDir, path);
  try {
    await writeFile(path, JSON.stringify(reservation, null, 2), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST")
      throw new LedgerError(
        "attempt_reserved",
        `attempt ${attemptId} already has a reservation; concurrent start refused`,
      );
    const wrapped = new LedgerError(
      "ledger_unreadable",
      `cannot write reservation for ${attemptId}: ${error.message}`,
    );
    wrapped.cause = error;
    throw wrapped;
  }
  return reservation;
}

// Mark a reservation dispatched, immediately before the provider call.
// The rewrite is an atomic rename; a crash between reserve and dispatch
// leaves the reservation "reserved", which still counts as consumed.
export async function markDispatched({ workspaceDir, runId, attemptId, nowMs = Date.now() }) {
  assertIdentifier(runId);
  assertIdentifier(attemptId);
  const path = reservationPath(workspaceDir, runId, attemptId);
  await assertPathWithinWorkspace(workspaceDir, path);
  const reservation = await readReservationFile(path);
  if (reservation.runId !== runId || reservation.attemptId !== attemptId)
    throw new LedgerError("ledger_corrupt", "reservation identity mismatch");
  if (reservation.state !== "reserved")
    throw new LedgerError(
      "reservation_state",
      `attempt ${attemptId} is ${reservation.state}, not reserved`,
    );
  reservation.state = "dispatched";
  reservation.dispatchedAtUtc = new Date(nowMs).toISOString();
  await writeJsonAtomic(path, reservation);
  return reservation;
}

// Settle a reservation after the attempt record is written. The bound stays
// held for the UTC day even for failed attempts (a failed dispatch may
// still have been billed); the actual usage is recorded for audit.
export async function settleReservation({
  workspaceDir,
  runId,
  attemptId,
  status,
  actualNeurons = null,
  actualInputTokens = null,
  actualOutputTokens = null,
  nowMs = Date.now(),
}) {
  if (!["completed", "failed"].includes(status))
    throw new LedgerError("reservation_state", `cannot settle as ${status}`);
  assertIdentifier(runId);
  assertIdentifier(attemptId);
  const path = reservationPath(workspaceDir, runId, attemptId);
  await assertPathWithinWorkspace(workspaceDir, path);
  const reservation = await readReservationFile(path);
  if (reservation.runId !== runId || reservation.attemptId !== attemptId)
    throw new LedgerError("ledger_corrupt", "reservation identity mismatch");
  if (!["reserved", "dispatched"].includes(reservation.state))
    throw new LedgerError(
      "reservation_state",
      `attempt ${attemptId} is ${reservation.state}, not open`,
    );
  reservation.state = status;
  reservation.settledAtUtc = new Date(nowMs).toISOString();
  reservation.actualNeurons = actualNeurons;
  reservation.actualInputTokens = actualInputTokens;
  reservation.actualOutputTokens = actualOutputTokens;
  await writeJsonAtomic(path, reservation);
  return reservation;
}
