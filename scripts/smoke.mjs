import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export async function runSmoke({
  baseUrl = "https://liveward.liveward-studio.workers.dev/",
  expectedModel,
  expectedVersion,
  expectGuest,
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
    if (path === "/") {
      // The Studio page keeps its security headers.
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff", "nosniff");
      // frame-ancestors must be exactly 'none', not 'none' among others.
      const directive = (res.headers.get("Content-Security-Policy") ?? "")
        .split(";")
        .map((d) => d.trim().split(/\s+/))
        .find(([name]) => name?.toLowerCase() === "frame-ancestors");
      assert.deepEqual(directive?.slice(1), ["'none'"], "Studio CSP frame-ancestors");
    }
  }
  const health = await request("/api/health");
  assert.equal(health.status, 200, "health HTTP status");
  const healthData = await health.json();
  assert.equal(healthData.status, "ok", "runtime health");
  assert.equal(healthData.configured, true, "runtime bindings/secret");
  assert.ok(typeof healthData.version === "string" && healthData.version.length > 0, "version");
  if (expectedVersion !== undefined)
    assert.equal(healthData.version, expectedVersion, "release version mismatch");
  // Feature switches are reported as booleans only, never configuration.
  for (const flag of ["guestGeneration", "fallbackAvailable", "sectionRefine"])
    if (flag in healthData) assert.equal(typeof healthData[flag], "boolean", flag);
  if (expectGuest !== undefined)
    assert.equal(healthData.guestGeneration === true, expectGuest, "guest generation switch");

  // Without a cookie, the session route answers signed out and grants nothing.
  const session = await request("/api/auth/session");
  assert.equal(session.status, 200, "session HTTP status");
  const sessionData = await session.json();
  assert.equal(sessionData.status, "anonymous", "signed-out session");
  // The capabilities object and its known keys must be present and false;
  // a missing object must not pass vacuously.
  const capabilities = sessionData.capabilities;
  assert.ok(capabilities && typeof capabilities === "object", "signed-out capabilities");
  for (const key of ["generate", "refine", "manageInvites", "publish"])
    assert.equal(capabilities[key], false, "signed-out capabilities: " + key);
  assert.ok(
    Object.values(capabilities).every((v) => v === false),
    "signed-out capabilities",
  );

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
    // A tokenless generate from outside the Studio is refused before any
    // quota is charged, whether or not guest generation is on. The body is
    // empty, so even a broken auth check stops at validation (400, which
    // fails this check) and never reaches a reservation or the model.
    const generate = await request("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(generate.status, 401, "unauthorized generate");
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
      "expect-guest": { type: "string" },
    },
  });
  assert.ok(positionals.length <= 1, "only one base URL is allowed");
  const result = await runSmoke({
    baseUrl: positionals[0],
    expectedModel: values["expected-model"],
    expectedVersion: values["expected-version"],
    readOnly: values["read-only"],
    expectGuest:
      values["expect-guest"] === undefined
        ? undefined
        : ({ on: true, off: false }[values["expect-guest"]] ??
          assert.fail("--expect-guest must be on or off")),
  });
  console.log(
    "PASS: assets and security headers, health and switches, signed-out session, effective default model",
    result,
  );
  if (!result.readOnly) console.log("PASS: unauthorized publish and generate rejected");
}
