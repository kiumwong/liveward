import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export async function runSmoke({
  baseUrl = "https://liveward.liveward-studio.workers.dev/",
  expectedModel,
  expectedVersion,
  readOnly = false,
  fetchImpl = fetch,
} = {}) {
  const base = new URL(baseUrl);
  assert.equal(base.protocol, "https:");
  async function request(path, options = {}) {
    return fetchImpl(new URL(path, base), {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  }
  for (const [path, needle] of [
    ["/", "liveward"],
    ["/style.css", "--accent"],
    ["/app.js", "Pilot"],
  ]) {
    const res = await request(path);
    assert.equal(res.status, 200, path);
    assert.ok((await res.text()).toLowerCase().includes(needle.toLowerCase()), path);
  }
  const health = await request("/api/health");
  assert.equal(health.status, 200, "health HTTP status");
  const healthData = await health.json();
  assert.equal(healthData.status, "ok", "runtime health");
  assert.equal(healthData.configured, true, "runtime bindings/secret");
  assert.ok(typeof healthData.version === "string" && healthData.version.length > 0, "version");
  if (expectedVersion !== undefined)
    assert.equal(healthData.version, expectedVersion, "release version mismatch");

  const model = await request("/api/model-default");
  assert.equal(model.status, 200, "model-default HTTP status");
  const modelData = await model.json();
  assert.ok(typeof modelData.id === "string" && modelData.id.length > 0, "default model ID");
  assert.ok(
    typeof modelData.label === "string" && modelData.label.length > 0,
    "default model label",
  );
  if (expectedModel !== undefined)
    assert.equal(modelData.id, expectedModel, "effective default model mismatch");

  if (!readOnly) {
    const blocked = await request("/api/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(blocked.status, 401, "unauthorized publish");
  }
  return { version: healthData.version, model: modelData.id, readOnly };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "expected-model": { type: "string" },
      "expected-version": { type: "string" },
      "read-only": { type: "boolean", default: false },
    },
  });
  assert.ok(positionals.length <= 1, "only one base URL is allowed");
  const result = await runSmoke({
    baseUrl: positionals[0],
    expectedModel: values["expected-model"],
    expectedVersion: values["expected-version"],
    readOnly: values["read-only"],
  });
  console.log("PASS: assets, health, effective default model", result);
  if (!result.readOnly) console.log("PASS: unauthorized publish rejected");
}
