import test from "node:test";
import assert from "node:assert/strict";
import { closureSchedules, dispatchClosureSchedule } from "../src/auth/closure-schedule.mjs";

test("disabled or unknown schedules never invoke lifecycle maintenance", async () => {
  const env = { ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true" };
  let calls = 0;
  const run = async () => {
    calls++;
    return { status: "completed" };
  };
  assert.deepEqual(await dispatchClosureSchedule({ cron: closureSchedules.erase }, {}, run), {
    status: "disabled",
  });
  assert.deepEqual(await dispatchClosureSchedule({ cron: "17 * * * *" }, env, run), {
    status: "invalid_schedule",
  });
  assert.deepEqual(await dispatchClosureSchedule({}, env, run), {
    status: "invalid_schedule",
  });
  assert.equal(calls, 0);
});

test("each candidate schedule invokes exactly one bounded operation", async () => {
  const env = { ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true" };
  const calls = [];
  const run = async (config, operation) => {
    assert.equal(config, env);
    calls.push(operation);
    return { status: "completed" };
  };
  for (const [operation, cron] of Object.entries(closureSchedules)) {
    assert.deepEqual(await dispatchClosureSchedule({ cron }, env, run), {
      status: "completed",
    });
    assert.equal(calls.at(-1), operation);
  }
  assert.deepEqual(calls, ["erase", "reconcile"]);
  assert.equal(new Set(Object.values(closureSchedules)).size, 2);
});
