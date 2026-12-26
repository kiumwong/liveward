import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { runSmoke } from "../scripts/smoke.mjs";

const gemma = "@cf/google/gemma-4-26b-a4b-it";

function fixture(overrides = {}) {
  const calls = [];
  const responses = {
    "/": new Response("Liveward", {
      headers: {
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
      },
    }),
    "/style.css": new Response("--accent"),
    "/app.js": new Response("Pilot"),
    "/api/health": Response.json({ status: "ok", configured: true, version: "0.5.0" }),
    "/api/model-default": Response.json({ id: gemma, label: "Gemma 4 26B" }),
    "/api/publish": new Response(null, { status: 401 }),
    "/api/generate": new Response(null, { status: 401 }),
    "/api/auth/session": Response.json({
      status: "anonymous",
      capabilities: { generate: false, refine: false, manageInvites: false, publish: false },
    }),
    ...overrides,
  };
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ path: url.pathname, method: options.method || "GET" });
      if (options.method === "POST") assert.equal(options.body, "{}", "POST bodies are empty");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(responses[url.pathname], `unexpected request: ${url.pathname}`);
      return responses[url.pathname];
    },
  };
}

test("release smoke verifies exact model and version without writes", async () => {
  const { calls, fetchImpl } = fixture();
  const result = await runSmoke({
    expectedModel: gemma,
    expectedVersion: "0.5.0",
    readOnly: true,
    fetchImpl,
  });
  assert.deepEqual(result, { version: "0.5.0", model: gemma, readOnly: true });
  assert.deepEqual(
    calls.map((call) => call.method),
    Array(6).fill("GET"),
  );
  assert.equal(calls.at(-1).path, "/api/model-default");
});

test("a stale default or version fails acceptance before any POST", async () => {
  const stale = fixture({
    "/api/model-default": Response.json({
      id: "@cf/qwen/qwen2.5-coder-32b-instruct",
      label: "Qwen",
    }),
  });
  await assert.rejects(
    runSmoke({ expectedModel: gemma, fetchImpl: stale.fetchImpl }),
    /default model mismatch/,
  );
  assert.ok(stale.calls.every((call) => call.method === "GET"));
  const wrongVersion = fixture();
  await assert.rejects(
    runSmoke({ expectedVersion: "0.5.1", fetchImpl: wrongVersion.fetchImpl }),
    /version mismatch/,
  );
  assert.ok(wrongVersion.calls.every((call) => call.method === "GET"));
});

test("missing or invalid default endpoint fails closed", async () => {
  for (const res of [
    new Response(null, { status: 503 }),
    Response.json({ id: "", label: "Gemma" }),
    Response.json({ id: gemma }),
  ]) {
    const { calls, fetchImpl } = fixture({ "/api/model-default": res });
    await assert.rejects(runSmoke({ fetchImpl }), /model-default HTTP status|default model/);
    assert.ok(calls.every((call) => call.method === "GET"));
  }
});

test("legacy smoke still checks rejection of unauthorized publish", async () => {
  const { calls, fetchImpl } = fixture();
  await runSmoke({ fetchImpl });
  assert.deepEqual(calls.slice(-2), [
    { path: "/api/publish", method: "POST" },
    { path: "/api/generate", method: "POST" },
  ]);
});

test("insecure URL is rejected before dispatch", async () => {
  const { calls, fetchImpl } = fixture();
  await assert.rejects(runSmoke({ baseUrl: "http://example.com", fetchImpl }));
  assert.equal(calls.length, 0);
});

test("security headers, switches and a signed-out session are checked (v0.6 smoke)", async () => {
  const cases = [
    [{ "/": new Response("Liveward") }, /nosniff/],
    [
      { "/": new Response("Liveward", { headers: { "X-Content-Type-Options": "nosniff" } }) },
      /frame-ancestors/,
    ],
    [
      {
        "/api/health": Response.json({
          status: "ok",
          configured: true,
          version: "0.6.0",
          guestGeneration: "on",
        }),
      },
      /guestGeneration/,
    ],
    [
      { "/api/auth/session": Response.json({ status: "authenticated", capabilities: {} }) },
      /signed-out session/,
    ],
    [
      {
        "/api/auth/session": Response.json({
          status: "anonymous",
          capabilities: { publish: true },
        }),
      },
      /signed-out capabilities/,
    ],
    [{ "/api/auth/session": Response.json({ status: "anonymous" }) }, /signed-out capabilities/],
    [
      {
        "/api/auth/session": Response.json({
          status: "anonymous",
          capabilities: { generate: false },
        }),
      },
      /signed-out capabilities: refine/,
    ],
    [{ "/api/generate": new Response(null, { status: 200 }) }, /unauthorized generate/],
    [{ "/api/generate": new Response(null, { status: 400 }) }, /unauthorized generate/],
    [
      {
        "/": new Response("Liveward", {
          headers: {
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy":
              "default-src 'self'; frame-ancestors 'none' https://evil.example",
          },
        }),
      },
      /frame-ancestors/,
    ],
  ];
  for (const [over, error] of cases) {
    const { fetchImpl } = fixture(over);
    await assert.rejects(runSmoke({ fetchImpl }), error);
  }
  const guestOn = fixture({
    "/api/health": Response.json({
      status: "ok",
      configured: true,
      version: "0.6.0",
      guestGeneration: true,
    }),
  });
  await assert.rejects(
    runSmoke({ expectGuest: false, readOnly: true, fetchImpl: guestOn.fetchImpl }),
    /guest generation switch/,
  );
  const guestOff = fixture();
  await runSmoke({ expectGuest: false, readOnly: true, fetchImpl: guestOff.fetchImpl });
});

const workspaceManifest = JSON.stringify({ version: 1, mode: "production", files: {} });
const workspaceSmokeOptions = {
  expectWorkspace: true,
  expectedVersion: "0.5.0",
  expectedWorkspaceManifestSha256: createHash("sha256").update(workspaceManifest).digest("hex"),
  readOnly: true,
};
function workspaceFixture(overrides = {}) {
  return fixture({
    "/app.js": new Response("const PUBLIC_WORKSPACE_BOOT = true;"),
    "/api/studio/config": Response.json({ workspaceMountEnabled: true }),
    "/workspace-runtime/manifest.json": new Response(workspaceManifest, {
      headers: { "Content-Type": "application/json" },
    }),
    "/api/workspace/account-binding": Response.json({ status: "anonymous" }, { status: 401 }),
    ...overrides,
  });
}
test("Workspace smoke proves public configuration and refuses anonymous binding with GET only", async () => {
  const { calls, fetchImpl } = workspaceFixture();
  await runSmoke({ ...workspaceSmokeOptions, fetchImpl });
  assert.ok(calls.every((c) => c.method === "GET"));
  assert.ok(calls.some((c) => c.path === "/api/workspace/account-binding"));
  const off = workspaceFixture({
    "/api/studio/config": Response.json({ workspaceMountEnabled: false }),
  });
  await runSmoke({
    expectWorkspace: false,
    expectedVersion: "0.5.0",
    readOnly: true,
    fetchImpl: off.fetchImpl,
  });
  assert.ok(!off.calls.some((c) => c.path === "/api/workspace/account-binding"));
});
test("Workspace smoke cannot dispatch after a mismatch or without read-only mode", async () => {
  const notReadOnly = workspaceFixture();
  await assert.rejects(
    runSmoke({ ...workspaceSmokeOptions, readOnly: false, fetchImpl: notReadOnly.fetchImpl }),
    /read-only/,
  );
  assert.deepEqual(notReadOnly.calls, []);
  for (const [overrides, error] of [
    [{ "/api/studio/config": Response.json({ workspaceMountEnabled: false }) }, /config mismatch/],
    [{ "/api/studio/config": Response.json({ workspaceMountEnabled: "true" }) }, /config type/],
    [{ "/api/studio/config": new Response(null, { status: 503 }) }, /config HTTP/],
    [
      { "/api/studio/config": Response.json({ workspaceMountEnabled: true, publishing: true }) },
      /config shape/,
    ],
    [
      {
        "/api/workspace/account-binding": Response.json({ status: "unavailable" }, { status: 503 }),
      },
      /must be refused/,
    ],
    [
      {
        "/api/workspace/account-binding": Response.json(
          { status: "authenticated" },
          { status: 401 },
        ),
      },
      /anonymous Workspace binding/,
    ],
  ]) {
    const { calls, fetchImpl } = workspaceFixture(overrides);
    await assert.rejects(runSmoke({ ...workspaceSmokeOptions, fetchImpl }), error);
    assert.ok(calls.every((c) => c.method === "GET"));
  }
});

test("Workspace smoke refuses missing, stale or oversized release identity before private binding checks", async () => {
  for (const overrides of [
    { expectedVersion: undefined },
    { expectedWorkspaceManifestSha256: undefined },
  ]) {
    const { calls, fetchImpl } = workspaceFixture();
    await assert.rejects(runSmoke({ ...workspaceSmokeOptions, ...overrides, fetchImpl }), /exact/);
    assert.deepEqual(calls, []);
  }
  for (const [override, error] of [
    [
      { "/api/health": Response.json({ status: "ok", configured: true, version: "0.5.8" }) },
      /release version mismatch/,
    ],
    [
      { "/workspace-runtime/manifest.json": Response.json({ mode: "different" }) },
      /manifest hash mismatch/,
    ],
    [
      {
        "/workspace-runtime/manifest.json": new Response("x".repeat(16385), {
          headers: { "Content-Type": "application/json" },
        }),
      },
      /manifest too large/,
    ],
    [
      { "/workspace-runtime/manifest.json": new Response(workspaceManifest) },
      /manifest media type/,
    ],
  ]) {
    const { calls, fetchImpl } = workspaceFixture(override);
    await assert.rejects(runSmoke({ ...workspaceSmokeOptions, fetchImpl }), error);
    assert.ok(calls.every((c) => c.method === "GET"));
    assert.ok(!calls.some((c) => c.path === "/api/workspace/account-binding"));
  }
});
