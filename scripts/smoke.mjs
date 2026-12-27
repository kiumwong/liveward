import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export async function runSmoke({
  baseUrl = "https://liveward.liveward-studio.workers.dev/",
  expectedModel,
  expectedVersion,
  expectGuest,
  expectWorkspace,
  expectedWorkspaceManifestSha256,
  readOnly = false,
  fetchImpl = fetch,
} = {}) {
  const base = new URL(baseUrl);
  assert.equal(base.protocol, "https:");
  if (expectWorkspace !== undefined) {
    assert.equal(typeof expectWorkspace, "boolean", "Workspace expectation must be boolean");
    assert.equal(readOnly, true, "Workspace smoke must be read-only");
    assert.ok(
      typeof expectedVersion === "string" && expectedVersion.length > 0,
      "Workspace smoke needs the exact release version",
    );
  }
  if (expectWorkspace === true)
    assert.match(
      expectedWorkspaceManifestSha256 ?? "",
      /^[0-9a-f]{64}$/,
      "Workspace smoke needs the exact reviewed asset manifest hash",
    );
  else
    assert.equal(
      expectedWorkspaceManifestSha256,
      undefined,
      "Manifest hash requires enabled Workspace smoke",
    );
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
    ["/app.js", expectWorkspace === undefined ? "Pilot" : "PUBLIC_WORKSPACE_BOOT"],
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
  assert.equal(healthData.configured, true, "runtime bindings");
  assert.ok(typeof healthData.version === "string" && healthData.version.length > 0, "version");
  if (expectedVersion !== undefined)
    assert.equal(healthData.version, expectedVersion, "release version mismatch");
  // Feature switches are reported as booleans only, never configuration.
  for (const flag of ["guestGeneration", "fallbackAvailable", "sectionRefine"])
    if (flag in healthData) assert.equal(typeof healthData[flag], "boolean", flag);
  if (expectGuest !== undefined)
    assert.equal(healthData.guestGeneration === true, expectGuest, "guest generation switch");

  if (expectWorkspace !== undefined) {
    const cfg = await request("/api/studio/config");
    assert.equal(cfg.status, 200, "Workspace config HTTP status");
    const config = await cfg.json();
    assert.equal(typeof config.workspaceMountEnabled, "boolean", "Workspace config type");
    assert.equal(config.workspaceMountEnabled, expectWorkspace, "Workspace config mismatch");
    assert.deepEqual(config, { workspaceMountEnabled: expectWorkspace }, "Workspace config shape");
    if (expectWorkspace) {
      const manifest = await request("/workspace-runtime/manifest.json");
      assert.equal(manifest.status, 200, "Workspace manifest HTTP status");
      assert.equal(
        manifest.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase(),
        "application/json",
        "Workspace manifest media type",
      );
      assert.ok(manifest.body, "Workspace manifest body");
      const reader = manifest.body.getReader(),
        hash = createHash("sha256");
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          assert.ok(bytes <= 16384, "Workspace manifest too large");
          hash.update(value);
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      assert.equal(
        hash.digest("hex"),
        expectedWorkspaceManifestSha256,
        "Workspace manifest hash mismatch",
      );
      const binding = await request("/api/workspace/account-binding");
      assert.equal(binding.status, 401, "anonymous Workspace binding must be refused");
      assert.deepEqual(
        await binding.json(),
        { status: "anonymous" },
        "anonymous Workspace binding",
      );
    }
  }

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
      "expect-workspace": { type: "string" },
      "expected-workspace-manifest-sha256": { type: "string" },
    },
  });
  assert.ok(positionals.length <= 1, "only one base URL is allowed");
  const result = await runSmoke({
    baseUrl: positionals[0],
    expectedModel: values["expected-model"],
    expectedVersion: values["expected-version"],
    expectedWorkspaceManifestSha256: values["expected-workspace-manifest-sha256"],
    readOnly: values["read-only"],
    expectWorkspace:
      values["expect-workspace"] === undefined
        ? undefined
        : ({ on: true, off: false }[values["expect-workspace"]] ??
          assert.fail("--expect-workspace must be on or off")),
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
