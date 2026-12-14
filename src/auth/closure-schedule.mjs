// Candidate dispatch only. Do not add production triggers until approved.
import { runClosureMaintenance } from "./closure-maintenance.mjs";

export const closureSchedules = Object.freeze({
  erase: "37 * * * *",
  reconcile: "57 * * * *",
});

export async function dispatchClosureSchedule(event, env, run = runClosureMaintenance) {
  if (env.ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED !== "true") return { status: "disabled" };
  const cron = event?.cron;
  const operation =
    cron === closureSchedules.erase
      ? "erase"
      : cron === closureSchedules.reconcile
        ? "reconcile"
        : null;
  if (!operation) return { status: "invalid_schedule" };
  // One operation per invocation. Return only the runner's aggregate status.
  return run(env, operation);
}
