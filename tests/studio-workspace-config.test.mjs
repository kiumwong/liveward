import assert from "node:assert/strict";
import test from "node:test";
import { STUDIO_CONFIG_PATH, studioWorkspaceConfig } from "../src/studio-workspace-config.mjs";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";

const origin = "https://studio.example.invalid";
const request = (path = STUDIO_CONFIG_PATH, options = {}, base = origin) =>
  new Request(base + path, options);
const check = async (response, status, enabled) => {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.has("Access-Control-Allow-Origin"), false);
  assert.deepEqual(await response.json(), { workspaceMountEnabled: enabled });
};

test("default config is inert: no account, cookie, private fields, or bearer", async () => {
  await check(studioWorkspaceConfig(request()), 200, false);
  await check(studioWorkspaceConfig(request(), { enabled: "true" }), 200, false);
  assert.equal(studioWorkspaceConfig(request("/other")), null);
});

for (const [label, req] of [
  ["query override", request(STUDIO_CONFIG_PATH + "?WORKSPACE_MOUNT_ENABLED=true")],
  ["cross-origin", request(STUDIO_CONFIG_PATH, { headers: { Origin: "https://evil.invalid" } })],
  ["cross-site", request(STUDIO_CONFIG_PATH, { headers: { "Sec-Fetch-Site": "cross-site" } })],
  [
    "same-site sibling",
    request(STUDIO_CONFIG_PATH, { headers: { "Sec-Fetch-Site": "same-site" } }),
  ],
  ["unauthorized bearer", request(STUDIO_CONFIG_PATH, { headers: { Authorization: "Bearer x" } })],
  ["wrong URL origin", request(STUDIO_CONFIG_PATH, {}, "https://evil.invalid")],
  ["insecure URL", request(STUDIO_CONFIG_PATH, {}, "http://studio.example.invalid")],
]) {
  test(label + " cannot return enabled", async () => {
    await check(studioWorkspaceConfig(req, { studioOrigin: origin, enabled: true }), 403, false);
  });
}

for (const method of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) {
  test(method + " denied even with enabled option", async () => {
    await check(
      studioWorkspaceConfig(request(STUDIO_CONFIG_PATH, { method }), {
        studioOrigin: origin,
        enabled: true,
      }),
      405,
      false,
    );
  });
}

test("explicit local candidate uses only exact server flag; no database/provider or account read", async () => {
  const db = {
    withSession() {
      throw Error("unexpected database read");
    },
  };
  const options = {
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32),
    ledgerForRequest() {
      throw Error("unexpected ledger");
    },
    readQuota() {
      throw Error("unexpected quota read");
    },
    provider: {
      run() {
        throw Error("unexpected inference");
      },
    },
  };
  const candidate = createAccountWorkspaceCandidateRouter(options);
  for (const value of [undefined, false, true, 1, "", "false", "TRUE", " true", "true "]) {
    await check(await candidate(request(), { DB: db, WORKSPACE_MOUNT_ENABLED: value }), 200, false);
  }
  await check(
    await candidate(
      request(STUDIO_CONFIG_PATH, {
        headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", Cookie: "ignored=1" },
      }),
      { DB: db, WORKSPACE_MOUNT_ENABLED: "true" },
    ),
    200,
    true,
  );
  await check(await candidate(request(), { WORKSPACE_MOUNT_ENABLED: "true" }), 200, false);
  const missingProjection = createAccountWorkspaceCandidateRouter({
    ...options,
    readQuota: undefined,
  });
  await check(
    await missingProjection(request(), { DB: db, WORKSPACE_MOUNT_ENABLED: "true" }),
    200,
    false,
  );
  await check(await candidate(request(STUDIO_CONFIG_PATH + "?enabled=true"), {}), 403, false);
  await check(
    await candidate(request(STUDIO_CONFIG_PATH, {}, "https://evil.invalid"), {
      WORKSPACE_MOUNT_ENABLED: "true",
    }),
    403,
    false,
  );
  assert.equal(await candidate(request("/"), { WORKSPACE_MOUNT_ENABLED: "true" }), null);
});

test("candidate constructor rejects a purported production mode", () => {
  assert.throws(
    () =>
      createAccountWorkspaceCandidateRouter({
        mode: "production",
        studioOrigin: origin,
        key: new Uint8Array(32),
        ledgerForRequest() {},
        provider: { run() {} },
      }),
    /Explicit local candidate/,
  );
});

test("local candidate section-config needs the same mount readiness and the exact switch (#69)", async () => {
  const db = { withSession() {} };
  const candidate = createAccountWorkspaceCandidateRouter({
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32),
    ledgerForRequest() {
      throw Error("unexpected ledger");
    },
    readQuota() {
      throw Error("unexpected quota read");
    },
    provider: {
      run() {
        throw Error("unexpected inference");
      },
    },
  });
  const read = async (env) => (await candidate(request("/api/studio/section-config"), env)).json();
  const ready = { DB: db, WORKSPACE_MOUNT_ENABLED: "true" };
  assert.deepEqual(await read(ready), { sectionEditingEnabled: false });
  assert.deepEqual(await read({ ...ready, WORKSPACE_SECTION_EDITING: "true" }), {
    sectionEditingEnabled: false,
  });
  assert.deepEqual(await read({ ...ready, WORKSPACE_SECTION_EDITING: "on" }), {
    sectionEditingEnabled: true,
  });
  assert.deepEqual(
    await read({ WORKSPACE_MOUNT_ENABLED: "true", WORKSPACE_SECTION_EDITING: "on" }),
    {
      sectionEditingEnabled: false,
    },
  );
  // The workspace config is unchanged by the section switch.
  await check(await candidate(request(), { ...ready, WORKSPACE_SECTION_EDITING: "on" }), 200, true);
});

test("publishing needs the mount, the composed ports and its own exact switch (#62)", async () => {
  const PATH = "/api/studio/publishing-config";
  const db = { withSession() {} };
  const options = {
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32),
    ledgerForRequest() {},
    readQuota() {},
    provider: { run() {} },
  };
  const ready = { DB: db, WORKSPACE_MOUNT_ENABLED: "true", WORKSPACE_PUBLISHING: "on" };
  const read = async (publishing, env) => {
    const router = createAccountWorkspaceCandidateRouter({ ...options, publishing });
    const { publishingEnabled } = await (await router(request(PATH), env)).json();
    const route = await router(
      request("/api/projects/" + crypto.randomUUID() + "/publication"),
      env,
    );
    // Off answers "disabled"; on reaches the publishing requests, which ask to sign in.
    assert.equal(route.status, publishingEnabled ? 401 : 404);
    return publishingEnabled;
  };
  const ports = { sitesOrigin: "https://sites.example.invalid" };
  assert.equal(await read(ports, ready), true);
  assert.equal(await read(undefined, ready), false);
  assert.equal(await read(ports, { ...ready, WORKSPACE_PUBLISHING: "true" }), false);
  assert.equal(await read(ports, { ...ready, WORKSPACE_MOUNT_ENABLED: undefined }), false);
  // The released Worker never composes those ports.
  const { default: worker } = await import("../src/worker.mjs");
  const live = await worker.fetch(request(PATH), { WORKSPACE_PUBLISHING: "on" });
  assert.deepEqual(await live.json(), { publishingEnabled: false });
});
