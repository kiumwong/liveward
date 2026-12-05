import assert from "node:assert/strict";
import test from "node:test";
import { runSmoke } from "../scripts/smoke.mjs";

const gemma = "@cf/google/gemma-4-26b-a4b-it";
const buildId = "12345678-1234-1234-1234-123456789abc";

function fixture(overrides = {}) {
  const calls = [];
  const responses = {
    "/": new Response("Liveward"),
    "/style.css": new Response("--accent"),
    "/app.js": new Response("Pilot"),
    "/api/health": Response.json({ status: "ok", configured: true, version: "0.5.0", buildId }),
    "/api/model-default": Response.json({ id: gemma, label: "Gemma 4 26B" }),
    "/api/publish": new Response(null, { status: 401 }),
    ...overrides,
  };
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ path: url.pathname, method: options.method || "GET" });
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
    expectedBuildId: buildId,
    readOnly: true,
    fetchImpl,
  });
  assert.deepEqual(result, { version: "0.5.0", buildId, model: gemma, readOnly: true });
  assert.deepEqual(
    calls.map((call) => call.method),
    Array(5).fill("GET"),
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
  assert.deepEqual(calls.at(-1), { path: "/api/publish", method: "POST" });
});

test("insecure URL is rejected before dispatch", async () => {
  const { calls, fetchImpl } = fixture();
  await assert.rejects(runSmoke({ baseUrl: "http://example.com", fetchImpl }));
  assert.equal(calls.length, 0);
});

test("same-version stale builds and missing metadata fail before mutation", async () => {
  for (const id of [undefined, null, "abcdef12-1234-1234-1234-123456789abc"]) {
    const { calls, fetchImpl } = fixture({
      "/api/health": Response.json({
        status: "ok",
        configured: true,
        version: "0.5.0",
        buildId: id,
      }),
    });
    await assert.rejects(
      runSmoke({ expectedVersion: "0.5.0", expectedBuildId: buildId, fetchImpl }),
      /serving build ID mismatch/,
    );
    assert.ok(calls.every((call) => call.method === "GET"));
  }
});
