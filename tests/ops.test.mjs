import test from "node:test";
import assert from "node:assert/strict";
import { readOps, recordMetric, recordReferenceMetric, deliveryMetrics } from "../src/ops.mjs";
import * as ops from "../src/ops.mjs";
import worker from "../src/worker.mjs";
const SESSION = "12345678-1234-4123-8123-123456789abc";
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
  assert.equal(m.product.remaining, 23);
  assert.equal(m.product.limit, 25);
  assert.equal(m.product.aboveCloudflareLimit, 0);
  assert.equal(m.product.sharedTotalLimit, 85);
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

test("readOps sums references requested over inference attempts", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const db = {
    prepare(sql) {
      const bind = () => {
        if (sql.includes("GROUP BY operation,model"))
          return {
            all: async () => ({
              results: [
                {
                  operation: "generate",
                  model: null,
                  requests: 3,
                  successes: 2,
                  avg_ms: 100,
                  inference_attempts: 2,
                  neuron_samples: 1,
                  neurons: 10,
                  tokens: 100,
                  input_tokens: 60,
                  output_tokens: 40,
                  guided_attempts: 1,
                  references_requested: 5,
                },
                {
                  operation: "refine",
                  model: null,
                  requests: 1,
                  successes: 1,
                  avg_ms: 50,
                  inference_attempts: 1,
                  neuron_samples: 0,
                  neurons: null,
                  tokens: 20,
                  input_tokens: 10,
                  output_tokens: 10,
                  guided_attempts: 0,
                  references_requested: 3,
                },
                {
                  operation: "publish",
                  model: null,
                  requests: 1,
                  successes: 1,
                  avg_ms: 10,
                  inference_attempts: 0,
                  neuron_samples: 0,
                  neurons: null,
                  tokens: null,
                  input_tokens: null,
                  output_tokens: null,
                  guided_attempts: 0,
                  // The query only counts reference_count on inference
                  // attempts, so a non-inference row contributes 0.
                  references_requested: 0,
                },
              ],
            }),
          };
        if (sql.includes("COUNT(DISTINCT session_id)"))
          return {
            first: async () => ({ active_sessions: 2, events: 5, first_day: day }),
          };
        if (sql.includes("GROUP BY day")) return { all: async () => ({ results: [] }) };
        if (sql.includes("reference_metrics")) return { all: async () => ({ results: [] }) };
        if (sql.includes("quality_metrics"))
          return {
            all: async () => ({
              // What is read here are repair-pass rows only: rows are
              // written only when a repair report exists (see worker).
              results: [
                {
                  operation: "generate",
                  requests: 2,
                  successes: 2,
                  images: 1,
                  navigation: 0,
                  embeds: 0,
                  styles: 0,
                  unsupported: 0,
                  visual_references: 1,
                  adjusted: 1,
                },
              ],
            }),
          };
        return { all: async () => ({ results: [{ day, count: 2 }] }) };
      };
      return { bind, first: async () => ({ count: 1 }) };
    },
  };
  const m = await readOps(db, 7);
  assert.equal(m.product.telemetry.references_requested, 8);
  assert.equal(m.product.quality.length, 1);
  assert.equal(m.product.quality[0].requests, 2);
  assert.equal(m.product.quality[0].visual_references, 1);
});

test("hostHashForUrl is gone: no host hash is computed or stored", () => {
  assert.equal(ops.hostHashForUrl, undefined);
});

test("recordReferenceMetric writes stage and dns_kind, never host or session identifiers", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 503,
      duration: 12,
      code: "dns_unavailable",
      dnsKind: "dns_transport",
      // A host hash passed in by an old caller must be ignored, not stored.
      hostHash: "a".repeat(64),
    }),
    true,
  );
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /stage,dns_kind/);
  assert.doesNotMatch(statements[0].sql, /host_hash|session_id|created_at/);
  assert.doesNotMatch(JSON.stringify(statements[0].args), /a{64}/);
  assert.deepEqual(statements[0].args, [
    day,
    "dns_unavailable",
    12,
    0,
    0,
    0,
    "dns",
    "dns_transport",
  ]);
});

test("recordReferenceMetric falls back to the derived stage for an unexpected stage value", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 503,
      duration: 12,
      code: "dns_unavailable",
      dnsKind: "dns_transport",
      stage: "not-a-stage",
    }),
    true,
  );
  assert.equal(statements.length, 1);
  // An unexpected stage must never be stored; the derived stage is used.
  assert.equal(statements[0].args[6], "dns");
  // A valid enum stage is stored as given.
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 503,
      duration: 12,
      code: "dns_unavailable",
      dnsKind: "dns_transport",
      stage: "fetch",
    }),
    true,
  );
  assert.equal(statements.length, 2);
  assert.equal(statements[1].args[6], "fetch");
});

test("recordReferenceMetric falls back to the legacy insert on a genuine missing-column error", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      if (sql.includes("stage,dns_kind"))
        return {
          bind() {
            return {
              run: async () => {
                // Exact error string observed from a local miniflare D1
                // instance with reference_metrics from migration 0003 only.
                throw Error(
                  "D1_ERROR: table reference_metrics has no column named stage: SQLITE_ERROR",
                );
              },
            };
          },
        };
      return {
        bind(...args) {
          statements.push({ sql, args });
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 200,
      duration: 5,
    }),
    true,
  );
  assert.equal(statements.length, 1);
  assert.doesNotMatch(statements[0].sql, /stage|dns_kind/);
  assert.equal(statements[0].args[1], "success");
});

test("recordReferenceMetric does not write twice for other errors", async () => {
  let calls = 0;
  const db = {
    prepare() {
      return {
        bind() {
          calls += 1;
          return {
            run: async () => {
              throw Error("D1_ERROR: database is locked: SQLITE_BUSY");
            },
          };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 200,
      duration: 5,
    }),
    false,
  );
  assert.equal(calls, 1);
});

test("fallback attempts above 25 never show negative Cloudflare headroom", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const db = {
    prepare(sql) {
      if (sql.includes("operation_metrics")) throw Error("missing table");
      return {
        bind() {
          return { all: async () => ({ results: [{ day, count: 31 }] }) };
        },
        first: async () => ({ count: 0 }),
      };
    },
  };
  const m = await readOps(db, 7);
  assert.equal(m.product.today, 31);
  assert.equal(m.product.remaining, 0);
  assert.equal(m.product.aboveCloudflareLimit, 6);
});
