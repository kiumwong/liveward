// Production-path proof: the real Worker, the real pinned descriptor and the
// real committed public/workspace-runtime bytes served through an ASSETS stub
// that reads the actual static tree. No descriptor is injected.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import worker from "../src/worker.mjs";
import { RELEASE_WORKSPACE_ASSETS } from "../src/workspace-production-router.mjs";
import { WORKSPACE_MODULES, WORKSPACE_MANIFEST_PATH } from "../src/workspace-production-policy.mjs";
import { buildWorkspaceRelease } from "../scripts/build-workspace-release.mjs";

const origin = "https://studio.example.invalid";
const dir = fileURLToPath(new URL("../public/workspace-runtime/", import.meta.url));
const proof = JSON.parse(
  await readFile(new URL("./fixtures/workspace-production-schema.json", import.meta.url)),
);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const protectedId = "c1234567-1234-4234-8234-a123456789ab";
const r = RELEASE_WORKSPACE_ASSETS;
const req = (path) => new Request(origin + path);
function fixture(over = {}) {
  const served = [];
  const env = {
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_RELEASE_READY: "true",
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    STUDIO_ORIGIN: origin,
    WORKSPACE_ACCOUNT_REF_KEY: "0123456789abcdef".repeat(4),
    AI: { run() {} },
    ASSETS: {
      async fetch(request) {
        const name = new URL(request.url).pathname.split("/").at(-1);
        served.push(name);
        const bytes = over.assets?.[name] ?? (await readFile(dir + name));
        return new Response(bytes, {
          headers: {
            "Content-Type": name.endsWith(".json") ? "application/json" : "text/javascript",
          },
        });
      },
    },
    DB: {
      withSession: () => ({
        prepare: (sql) =>
          sql.includes("FROM auth_account_sessions s")
            ? { bind: () => ({ first: async () => ({ authorized: 1 }) }) }
            : sql.includes("FROM deployment_identity")
              ? {
                  first: async () => ({
                    id: over.sourceId ?? r.sourceId,
                    incarnation: over.incarnation ?? r.incarnation,
                    protected_account_id: protectedId,
                    restore_ready: over.restoreReady ?? 1,
                  }),
                }
              : { all: async () => ({ success: true, results: over.schema ?? proof.rows }) },
      }),
    },
    WORKSPACE_CLOSURE_LEDGER: {
      withSession: () => ({
        prepare: (sql) =>
          sql.includes("ORDER BY type,name")
            ? {
                all: async () => ({
                  success: true,
                  results: over.receiptSchema ?? proof.receiptRows,
                }),
              }
            : {
                first: async () => ({
                  source_id: r.sourceId,
                  incarnation: r.incarnation,
                  role: "workspace_receipt_ledger",
                  protected_account_id: protectedId,
                  frozen: over.frozen ?? 0,
                }),
              },
      }),
    },
  };
  if (over.noLedger) delete env.WORKSPACE_CLOSURE_LEDGER;
  return { env, served };
}
const cookie = "__Host-liveward_session=" + "a".repeat(42) + "A";
const privateStatus = async (env) =>
  (await worker.fetch(new Request(origin + "/api/projects", { headers: { Cookie: cookie } }), env))
    .status;
const config = async (env) => (await worker.fetch(req("/api/studio/config"), env)).json();

test("pinned descriptor is complete and matches the committed runtime build and reviewed schema", async () => {
  assert.equal(r.assetPath, WORKSPACE_MANIFEST_PATH);
  assert.equal(r.schemaSha256, proof.schemaSha256);
  assert.equal(r.receiptSchemaSha256, proof.receiptSchemaSha256);
  assert.equal(r.sourceId === r.incarnation, false);
  assert.equal(sha(await readFile(dir + "manifest.json")), r.manifestSha256);
  assert.deepEqual((await readdir(dir)).sort(), [...WORKSPACE_MODULES, "manifest.json"].sort());
  assert.deepEqual(await buildWorkspaceRelease({ check: true }), {
    manifestSha256: r.manifestSha256,
    files: 12,
  });
});

test("default Worker activates with the real pinned descriptor and serves exact packaged bytes", async () => {
  const { env } = fixture();
  assert.deepEqual(await config(env), { workspaceMountEnabled: true });
  assert.notEqual(await privateStatus(env), 503);
  for (const name of WORKSPACE_MODULES) {
    const res = await worker.fetch(req("/workspace-runtime/" + name), env);
    assert.equal(res.status, 200, name);
    assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(await readFile(dir + name)));
  }
  const manifest = await worker.fetch(req(WORKSPACE_MANIFEST_PATH), env);
  assert.equal(sha(Buffer.from(await manifest.arrayBuffer())), r.manifestSha256);
});

test("fail closed on every runtime prerequisite with the real descriptor", async () => {
  for (const over of [
    { sourceId: "d1234567-1234-4234-8234-a123456789ab" },
    { incarnation: "d1234567-1234-4234-8234-a123456789ab" },
    { restoreReady: 0 },
    { frozen: 1 },
    { noLedger: true },
    { schema: proof.rows.slice(1) },
    { receiptSchema: proof.receiptRows.slice(1) },
  ]) {
    const { env } = fixture(over);
    assert.equal(await privateStatus(env), 503, JSON.stringify(Object.keys(over)));
  }
  for (const name of ["WORKSPACE_MOUNT_ENABLED", "WORKSPACE_RELEASE_READY"]) {
    const { env } = fixture();
    env[name] = "false";
    assert.deepEqual(await config(env), { workspaceMountEnabled: false }, name);
    // Flag off falls through to the unchanged legacy path (never workspace).
    assert.ok([401, 503].includes(await privateStatus(env)), name);
  }
});

test("tampered or substituted packaged assets are refused", async () => {
  const manifestBytes = await readFile(dir + "manifest.json");
  for (const name of ["manifest.json", "entry.mjs", "document.mjs"]) {
    const bytes = Buffer.concat([await readFile(dir + name), Buffer.from("\n")]);
    const { env } = fixture({ assets: { [name]: bytes } });
    if (name === "manifest.json") {
      assert.deepEqual(await config(env), { workspaceMountEnabled: false });
      continue;
    }
    assert.deepEqual(await config(env), { workspaceMountEnabled: true });
    assert.notEqual((await worker.fetch(req("/workspace-runtime/" + name), env)).status, 200, name);
  }
  assert.equal(sha(manifestBytes), r.manifestSha256);
});

test("flag-off default serves no workspace asset and no workspace API", async () => {
  const { env, served } = fixture();
  delete env.WORKSPACE_MOUNT_ENABLED;
  assert.equal((await worker.fetch(req("/workspace-runtime/entry.mjs"), env)).status, 404);
  assert.deepEqual(await config(env), { workspaceMountEnabled: false });
  assert.deepEqual(served, []);
});
