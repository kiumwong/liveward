import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
import { productionWorkspaceRoute } from "../src/workspace-production-router.mjs";
import {
  fencedWorkspaceRequest,
  workspaceIngressFenced,
  legacyWorkspaceIngressDisabled,
} from "../src/workspace-ingress-fence.mjs";
const origin = "https://studio.example.invalid";
const request = (p, method = "GET") => new Request(origin + p, { method });
test("explicit maintenance fence refuses new legacy and Workspace requests before any external port", async () => {
  const env = {
    WORKSPACE_MAINTENANCE_FENCE: "true",
    get DB() {
      throw Error("DB must not read");
    },
    get AI() {
      throw Error("AI must not run");
    },
    get ASSETS() {
      throw Error("API must not fetch assets");
    },
  };
  for (const [path, method] of [
    ["/api/generate", "POST"],
    ["/api/publish", "POST"],
    ["/api/unpublish", "POST"],
    ["/api/references", "POST"],
    ["/api/metrics", "POST"],
    ["/api/projects", "GET"],
    ["/api/workspace/quota", "GET"],
    ["/api/auth/google/public/challenge", "POST"],
    ["/api/auth/google/public/start", "POST"],
    ["/api/auth/google/callback", "GET"],
    ["/api/auth/google/public/logout", "POST"],
    ["/api/auth/account/closure/confirm", "POST"],
    ["/auth/test", "GET"],
    ["/api/auth/session", "GET"],
    ["/s/abc", "GET"],
    ["/workspace-runtime/entry.mjs", "GET"],
    ["/api/health", "GET"],
    ["/unknown", "POST"],
  ]) {
    const res = await worker.fetch(request(path, method), env);
    assert.equal(res.status, 503, path);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(await res.json(), { status: "maintenance" }, path);
  }
  assert.deepEqual(await (await worker.fetch(request("/api/studio/config"), env)).json(), {
    workspaceMountEnabled: false,
  });
  for (const cron of ["17 * * * *", "37 * * * *", "57 * * * *"])
    await worker.scheduled({ cron }, env);
});
test("fence defaults off, ambiguous configuration fails closed, static GET may render maintenance UI", () => {
  for (const value of [undefined, "", "false"])
    assert.equal(workspaceIngressFenced({ WORKSPACE_MAINTENANCE_FENCE: value }), false);
  for (const value of [true, false, "TRUE", "typo", null])
    assert.equal(workspaceIngressFenced({ WORKSPACE_MAINTENANCE_FENCE: value }), true);
  assert.equal(
    fencedWorkspaceRequest(request("/index.html"), { WORKSPACE_MAINTENANCE_FENCE: "true" }),
    null,
  );
});

test("compatible post-migration flag-off rollback does not revive founder or guest routes", async () => {
  const env = {
    WORKSPACE_MOUNT_ENABLED: "false",
    WORKSPACE_LEGACY_INGRESS_DISABLED: "true",
    PILOT_TOKEN: "a".repeat(32),
    get DB() {
      throw Error("must not access DB");
    },
    get AI() {
      throw Error("must not infer");
    },
    get ASSETS() {
      throw Error("must not read assets");
    },
  };
  for (const path of [
    "/api/generate",
    "/api/publish",
    "/api/unpublish",
    "/api/references",
    "/api/metrics",
    "/api/projects",
    "/api/workspace/quota",
  ]) {
    const method = path.includes("projects") || path.includes("quota") ? "GET" : "POST";
    const res = await worker.fetch(
      new Request(origin + path, {
        method,
        headers: { Authorization: "Bearer " + env.PILOT_TOKEN },
      }),
      env,
    );
    assert.equal(res.status, 503, path);
    assert.deepEqual(await res.json(), { status: "unavailable" });
  }
  assert.deepEqual(await (await worker.fetch(request("/api/studio/config"), env)).json(), {
    workspaceMountEnabled: false,
  });
  assert.equal(
    await productionWorkspaceRoute(request("/api/auth/google/public/session"), env),
    null,
  );
  assert.equal(await productionWorkspaceRoute(request("/index.html"), env), null);
  assert.equal((await worker.fetch(request("/workspace-runtime/entry.mjs"), env)).status, 404);
  for (const value of [undefined, "", "false"])
    assert.equal(
      legacyWorkspaceIngressDisabled({ WORKSPACE_LEGACY_INGRESS_DISABLED: value }),
      false,
    );
  for (const value of [true, false, "TRUE", "typo", null])
    assert.equal(
      legacyWorkspaceIngressDisabled({ WORKSPACE_LEGACY_INGRESS_DISABLED: value }),
      true,
    );
});
