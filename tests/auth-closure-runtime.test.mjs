import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";

const origin = "https://studio.example";
const paths = [
  "/api/auth/account/closure/status",
  "/api/auth/account/closure/cancel",
  "/api/auth/account/closure/confirm",
  "/api/auth/google/reconfirm/start",
  "/api/auth/google/reconfirm/callback",
];
test("closure endpoints default off and never access storage or controlled auth", async () => {
  const db = {
    prepare() {
      assert.fail("disabled endpoint accessed storage");
    },
  };
  for (const GOOGLE_AUTH_MODE of ["test", "off", "public"]) {
    for (const path of paths) {
      const response = await worker.fetch(new Request(origin + path), {
        GOOGLE_AUTH_MODE,
        PUBLIC_GOOGLE_AUTH_ENABLED: "true",
        DB: db,
        STUDIO_ORIGIN: origin,
      });
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { status: "disabled" });
      assert.equal(response.headers.get("Cache-Control"), "no-store, private");
    }
  }
});
test("explicit closure switch cannot bypass other lifecycle flags or missing storage", async () => {
  const env = {
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    PUBLIC_ACCOUNT_CLOSURE_ENABLED: "true",
    PUBLIC_AUTH_CLEANUP_ENABLED: "true",
    ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
    STUDIO_ORIGIN: origin,
  };
  const request = () =>
    new Request(origin + paths[0], {
      headers: { Cookie: "__Host-liveward_session=" + "A".repeat(43) },
    });
  for (const key of [
    "GOOGLE_AUTH_MODE",
    "PUBLIC_GOOGLE_AUTH_ENABLED",
    "PUBLIC_ACCOUNT_CLOSURE_ENABLED",
    "PUBLIC_AUTH_CLEANUP_ENABLED",
    "ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED",
  ]) {
    assert.equal((await worker.fetch(request(), { ...env, [key]: undefined })).status, 404);
  }
  assert.equal((await worker.fetch(request(), env)).status, 503);
  assert.equal((await worker.fetch(new Request(origin + paths[0]), env)).status, 403);
});
