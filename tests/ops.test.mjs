import test from "node:test";
import assert from "node:assert/strict";
import { readOps, recordMetric, deliveryMetrics } from "../src/ops.mjs";
import worker from "../src/worker.mjs";
test("snapshot delivery metrics distinguish measured proxies and unknown DORA metrics", () => {
  const m = deliveryMetrics();
  assert.equal(m.deployments, 6);
  assert.ok(m.mergeToDeployMedianSeconds > 30);
  assert.equal(m.changeFailureRate, null);
  assert.equal(m.changeLeadTime, null);
  assert.equal(m.failedDeploymentRecoveryTime, null);
  assert.equal(m.deploymentReworkRate, null);
});
test("existing quota and site aggregates work without telemetry migration", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const db = {
    prepare(sql) {
      if (sql.includes("operation_metrics")) throw Error("missing table");
      return {
        bind() {
          return { all: async () => ({ results: [{ day, count: 2 }] }) };
        },
        first: async () => ({ count: 1 }),
      };
    },
  };
  const m = await readOps(db, 7);
  assert.equal(m.product.attempts, 2);
  assert.equal(m.product.remaining, 8);
  assert.equal(m.product.activeSites, 1);
  assert.equal(m.product.telemetry, null);
  assert.equal(m.cost.actualBilledUsd, null);
  assert.equal(m.cost.grossEquivalentUsd, null);
});
test("telemetry stores only bounded metadata, tolerates unavailable storage", async () => {
  let args;
  const db = {
    prepare() {
      return {
        bind(...values) {
          args = values;
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  const event = {
    session: "12345678-1234-4123-8123-123456789abc",
    operation: "generate",
    status: 200,
    duration: 200,
    model: "@cf/qwen/qwen2.5-coder-32b-instruct",
    referenceCount: 2,
    inference: true,
    metrics: { neurons: 300 },
    prompt: "private prompt",
    html: "private html",
  };
  assert.equal(await recordMetric(db, event), true);
  assert.equal(args.at(-1), 300);
  assert.doesNotMatch(JSON.stringify(args), /private prompt|private html/);
  assert.equal(await recordMetric({}, event), false);
});
test("metrics API denies unauthorized requests before database access", async () => {
  const res = await worker.fetch(
    new Request("https://liveward.example/api/metrics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    { PILOT_TOKEN: "x".repeat(40) },
  );
  assert.equal(res.status, 401);
});
