import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import {
  productionWorkspaceRoute,
  RELEASE_WORKSPACE_ASSETS,
} from "../src/workspace-production-router.mjs";
import {
  WORKSPACE_MODULES,
  WORKSPACE_MANIFEST_PATH,
  verifyProductionWorkspace,
  workspaceModeAllowed,
  workspaceRollingCapability,
  workspaceMetadataCapability,
} from "../src/workspace-production-policy.mjs";
const origin = "https://studio.example.invalid";
const manifest = JSON.stringify({
  version: 1,
  mode: "production",
  files: Object.fromEntries(
    WORKSPACE_MODULES.map((name) => [name, { sha256: "a".repeat(64), bytes: 100 }]),
  ),
});
const schemaProof = JSON.parse(
  await readFile(new URL("./fixtures/workspace-production-schema.json", import.meta.url)),
);
const sourceId = "a1234567-1234-4234-8234-a123456789ab";
const incarnation = "b1234567-1234-4234-8234-a123456789ab";
const protectedId = "c1234567-1234-4234-8234-a123456789ab";
const release = {
  schemaSha256: schemaProof.schemaSha256,
  receiptSchemaSha256: schemaProof.receiptSchemaSha256,
  sourceId,
  incarnation,
  assetPath: WORKSPACE_MANIFEST_PATH,
  manifestSha256: createHash("sha256").update(manifest).digest("hex"),
};
const req = (path, init = {}) => new Request(origin + path, init);
const envFixture = () => {
  const calls = [];
  const env = {
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_RELEASE_READY: "true",
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    STUDIO_ORIGIN: origin,
    WORKSPACE_ACCOUNT_REF_KEY: "0123456789abcdef".repeat(4),
    AI: {
      run() {
        calls.push("inference");
        throw Error("must not infer");
      },
    },
    ASSETS: {
      fetch(r) {
        calls.push("manifest");
        assert.equal(new URL(r.url).pathname, WORKSPACE_MANIFEST_PATH);
        return Response.json(JSON.parse(manifest));
      },
    },
    WORKSPACE_CLOSURE_LEDGER: {
      withSession(primary) {
        assert.equal(primary, "first-primary");
        return {
          prepare(sql) {
            if (sql.includes("ORDER BY type,name")) {
              calls.push("receipt_schema");
              return {
                all: async () => ({
                  success: true,
                  results: env.fixtureReceiptSchema ?? schemaProof.receiptRows,
                }),
              };
            }
            assert.match(sql, /workspace_lifecycle_control/);
            calls.push("receipt_ledger");
            return {
              first: async () => ({
                source_id: sourceId,
                incarnation,
                role: "workspace_receipt_ledger",
                protected_account_id: protectedId,
                frozen: env.fixtureLedgerFrozen ?? 0,
                ...env.fixtureLedger,
              }),
            };
          },
        };
      },
    },
    DB: {
      withSession(primary) {
        assert.equal(primary, "first-primary");
        return {
          prepare(sql) {
            if (sql.includes("FROM auth_account_sessions s")) {
              calls.push("session_preflight");
              return {
                bind: () => ({
                  first: async () => (env.fixtureAnonymous ? null : { authorized: 1 }),
                }),
              };
            }
            if (sql.includes("FROM deployment_identity")) {
              calls.push("restore_ready");
              return {
                first: async () => ({
                  id: env.fixtureSourceId ?? sourceId,
                  incarnation,
                  protected_account_id: protectedId,
                  restore_ready: env.fixtureRestoreReady ?? 1,
                }),
              };
            }
            calls.push("schema");
            assert.match(sql, /sqlite_schema/);
            return {
              all: async () => ({ success: true, results: env.fixtureSchema ?? schemaProof.rows }),
            };
          },
        };
      },
    },
  };
  return { env, calls };
};
test("default actual Worker cannot activate on fixture state even with all runtime flags and synthetic key, because the pinned descriptor does not match it", async () => {
  assert.match(RELEASE_WORKSPACE_ASSETS.manifestSha256, /^[0-9a-f]{64}$/);
  const { env, calls } = envFixture();
  const config = await worker.fetch(req("/api/studio/config"), env);
  assert.deepEqual(await config.json(), { workspaceMountEnabled: false });
  for (const path of [
    "/api/projects",
    "/api/workspace/quota",
    "/api/generate",
    "/api/publish",
    "/api/references",
  ]) {
    const r = await worker.fetch(
      req(path, {
        method: path === "/api/projects" ? "GET" : "POST",
        headers: { Authorization: "Bearer test-pilot" },
      }),
      env,
    );
    // Fixture requests are refused (503 unavailable or 403 forbidden); never served.
    assert.ok([403, 503].includes(r.status), path);
    assert.equal(r.headers.get("Cache-Control"), "private, no-store");
  }
  assert.ok(!calls.includes("inference"));
});
test("reviewed synthetic descriptor and exact runtime preconditions mint only internal capability", async () => {
  const { env, calls } = envFixture();
  const state = await verifyProductionWorkspace({
    env,
    release,
    request: req("/api/studio/config"),
  });
  assert.ok(state);
  assert.equal(workspaceModeAllowed(state.mode), true);
  assert.equal(workspaceModeAllowed("production"), false);
  assert.equal(workspaceModeAllowed({}), false);
  assert.deepEqual(calls, [
    "manifest",
    "schema",
    "receipt_schema",
    "restore_ready",
    "receipt_ledger",
  ]);
  const response = await productionWorkspaceRoute(req("/api/studio/config"), env, { release });
  assert.deepEqual(await response.json(), { workspaceMountEnabled: true });
  assert.ok(!calls.includes("inference"));
});
test("production proof fails closed on wrong flags/origin/key, stale manifest, missing schema, and no legacy bypass", async () => {
  for (const [name, value] of [
    ["WORKSPACE_MOUNT_ENABLED", true],
    ["WORKSPACE_RELEASE_READY", "false"],
    ["GOOGLE_AUTH_MODE", "test"],
    ["PUBLIC_GOOGLE_AUTH_ENABLED", true],
    ["STUDIO_ORIGIN", "https://evil.invalid"],
    ["WORKSPACE_ACCOUNT_REF_KEY", "0".repeat(64)],
    ["WORKSPACE_ACCOUNT_REF_KEY", "not-a-key"],
  ]) {
    const { env, calls } = envFixture();
    env[name] = value;
    assert.equal(
      await verifyProductionWorkspace({ env, release, request: req("/api/studio/config") }),
      null,
      name,
    );
    assert.ok(!calls.includes("inference"));
  }
  const f = envFixture();
  assert.equal(
    await verifyProductionWorkspace({
      env: f.env,
      release: { ...release, manifestSha256: "0".repeat(64) },
      request: req("/api/studio/config"),
    }),
    null,
  );
  const g = envFixture();
  g.env.DB.withSession = () => ({
    prepare: () => ({
      bind: () => ({ all: async () => ({ success: true, results: [{ name: "auth_accounts" }] }) }),
    }),
  });
  assert.equal(
    await verifyProductionWorkspace({ env: g.env, release, request: req("/api/studio/config") }),
    null,
  );
  const refused = await productionWorkspaceRoute(
    req("/api/generate", { method: "POST", headers: { Authorization: "Bearer test-pilot" } }),
    g.env,
    { release },
  );
  assert.equal(refused.status, 403);
});

import { stageWorkspaceBrowserAssets } from "../scripts/stage-workspace-browser.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("production route serves only exact reviewed asset bytes; rejects tamper, wrong MIME, and unreviewed URLs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-prod-asset-route-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const m = await stageWorkspaceBrowserAssets({ mode: "production", outputDir: root });
  const bytes = await readFile(join(root, "manifest.json"));
  const pinned = {
    ...release,
    assetPath: WORKSPACE_MANIFEST_PATH,
    manifestSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const { env } = envFixture();
  let tamper = false,
    wrongMime = false;
  env.ASSETS.fetch = async (request) => {
    const name = new URL(request.url).pathname.split("/").at(-1);
    const b = await readFile(join(root, name));
    return new Response(tamper && name === "entry.mjs" ? Buffer.from("tampered") : b, {
      headers: {
        "Content-Type":
          name === "manifest.json"
            ? "application/json"
            : wrongMime
              ? "text/html"
              : "text/javascript",
      },
    });
  };
  const manifestRes = await productionWorkspaceRoute(req(WORKSPACE_MANIFEST_PATH), env, {
    release: pinned,
  });
  assert.equal(manifestRes.status, 200);
  assert.deepEqual(Buffer.from(await manifestRes.arrayBuffer()), bytes);
  for (const [name, d] of Object.entries(m.files)) {
    const response = await productionWorkspaceRoute(req("/workspace-runtime/" + name), env, {
      release: pinned,
    });
    assert.equal(response.status, 200, name);
    assert.equal(
      createHash("sha256")
        .update(Buffer.from(await response.arrayBuffer()))
        .digest("hex"),
      d.sha256,
    );
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
  tamper = true;
  assert.equal(
    (await productionWorkspaceRoute(req("/workspace-runtime/entry.mjs"), env, { release: pinned }))
      .status,
    404,
  );
  tamper = false;
  wrongMime = true;
  assert.equal(
    (await productionWorkspaceRoute(req("/workspace-runtime/entry.mjs"), env, { release: pinned }))
      .status,
    404,
  );
  assert.equal(
    (await productionWorkspaceRoute(req("/workspace-runtime/extra.mjs"), env, { release: pinned }))
      .status,
    404,
  );
  assert.equal(
    (
      await productionWorkspaceRoute(req("/workspace-runtime/entry.mjs?old=1"), env, {
        release: pinned,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await worker.fetch(req("/workspace-runtime/entry.mjs"), {
        ...env,
        WORKSPACE_MOUNT_ENABLED: "false",
      })
    ).status,
    404,
  );
});

test("public config stays presentation only; frozen source refuses authenticated private work", async () => {
  const { env, calls } = envFixture();
  env.fixtureRestoreReady = 0;
  assert.equal(
    await verifyProductionWorkspace({ env, release, request: req("/api/studio/config") }),
    null,
  );
  calls.length = 0;
  assert.deepEqual(
    await (await productionWorkspaceRoute(req("/api/studio/config"), env, { release })).json(),
    { workspaceMountEnabled: true },
  );
  assert.deepEqual(calls, ["manifest"]);
  const cookie = "__Host-liveward_session=" + "a".repeat(42) + "A";
  assert.equal(
    (
      await productionWorkspaceRoute(
        req("/api/generate", { method: "POST", headers: { Cookie: cookie } }),
        env,
        { release },
      )
    ).status,
    503,
  );
  assert.ok(calls.includes("session_preflight"));
  assert.ok(!calls.includes("inference"));
});
test("anonymous and forged-cookie private traffic never enters expensive schema or receipt scans", async () => {
  const { env, calls } = envFixture();
  const anonymous = await productionWorkspaceRoute(req("/api/workspace/account-binding"), env, {
    release,
  });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { status: "anonymous" });
  assert.deepEqual(calls, ["manifest"]);
  calls.length = 0;
  env.fixtureAnonymous = true;
  const cookie = "__Host-liveward_session=" + "a".repeat(42) + "A";
  const forged = await productionWorkspaceRoute(
    req("/api/workspace/quota", { headers: { Cookie: cookie } }),
    env,
    { release },
  );
  assert.equal(forged.status, 401);
  assert.deepEqual(calls, ["manifest", "session_preflight"]);
});
test("changed DDL, unpinned source and wrong or frozen receipt ledger fail closed", async () => {
  for (const patch of [
    { fixtureSchema: schemaProof.rows.filter((row) => row.name !== "workspace_erasure_commit") },
    {
      fixtureSchema: schemaProof.rows.map((row) =>
        row.name === "account_operations_kept" ? { ...row, sql: row.sql + " " } : row,
      ),
    },
    {
      fixtureSchema: [
        ...schemaProof.rows,
        {
          type: "table",
          name: "unexpected",
          tbl_name: "unexpected",
          sql: "CREATE TABLE unexpected(owner TEXT)",
        },
      ],
    },
    { fixtureSourceId: "d1234567-1234-4234-8234-a123456789ab" },
    { fixtureLedgerFrozen: 1 },
    {
      fixtureReceiptSchema: schemaProof.receiptRows.filter(
        (row) => row.name !== "workspace_closure_receipt_preserve",
      ),
    },
    { fixtureLedger: { incarnation: "d1234567-1234-4234-8234-a123456789ab" } },
    { fixtureLedger: { protected_account_id: "d1234567-1234-4234-8234-a123456789ab" } },
    { fixtureLedger: { role: "legacy_receipt_ledger" } },
  ]) {
    const { env, calls } = envFixture();
    Object.assign(env, patch);
    assert.equal(
      await verifyProductionWorkspace({ env, release, request: req("/api/studio/config") }),
      null,
    );
    assert.ok(!calls.includes("inference"));
  }
  const { env } = envFixture();
  env.WORKSPACE_CLOSURE_LEDGER = env.DB;
  assert.equal(
    await verifyProductionWorkspace({ env, release, request: req("/api/studio/config") }),
    null,
  );
});

test("supplemental activation matrix: exact flags only; disabled post-migration routes never fall back to legacy", async () => {
  const mounts = ["true", "false", true],
    readiness = ["true", "false", true],
    modes = ["public", "test", undefined],
    publicFlags = ["true", "false", true];
  let cases = 0;
  for (const mount of mounts)
    for (const ready of readiness)
      for (const authMode of modes)
        for (const publicFlag of publicFlags) {
          const { env, calls } = envFixture();
          Object.assign(env, {
            WORKSPACE_MOUNT_ENABLED: mount,
            WORKSPACE_RELEASE_READY: ready,
            GOOGLE_AUTH_MODE: authMode,
            PUBLIC_GOOGLE_AUTH_ENABLED: publicFlag,
            WORKSPACE_LEGACY_INGRESS_DISABLED: "true",
          });
          const shouldEnable =
            mount === "true" && ready === "true" && authMode === "public" && publicFlag === "true";
          const config = await productionWorkspaceRoute(req("/api/studio/config"), env, {
            release,
          });
          const actual = config ?? (await worker.fetch(req("/api/studio/config"), env));
          assert.deepEqual(await actual.json(), { workspaceMountEnabled: shouldEnable });
          const privateRes = await productionWorkspaceRoute(req("/api/projects"), env, { release });
          assert.equal(privateRes?.status, shouldEnable ? 401 : 503);
          assert.equal(
            calls.some((c) => c !== "manifest"),
            false,
          );
          cases++;
        }
  assert.equal(cases, 81);
});

test("supplemental asset matrix: every reviewed module refuses same-size corruption, wrong MIME, oversize and missing files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-module-boundary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const m = await stageWorkspaceBrowserAssets({ mode: "production", outputDir: root });
  const manifestBytes = await readFile(join(root, "manifest.json"));
  const pinned = {
    ...release,
    manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
  };
  const { env, calls } = envFixture();
  let fault = "none";
  env.ASSETS.fetch = async (request) => {
    const name = new URL(request.url).pathname.split("/").at(-1);
    const b = await readFile(join(root, name));
    if (name === "manifest.json")
      return new Response(b, { headers: { "Content-Type": "application/json" } });
    if (fault === "missing") return new Response(null, { status: 404 });
    if (fault === "same-size") {
      b[0] ^= 1;
      return new Response(b, { headers: { "Content-Type": "text/javascript" } });
    }
    if (fault === "oversize")
      return new Response(Buffer.concat([b, Buffer.from("x")]), {
        headers: { "Content-Type": "text/javascript" },
      });
    return new Response(b, {
      headers: { "Content-Type": fault === "type" ? "text/html" : "text/javascript" },
    });
  };
  let cases = 0;
  for (const name of Object.keys(m.files)) {
    fault = "none";
    const good = await productionWorkspaceRoute(req("/workspace-runtime/" + name), env, {
      release: pinned,
    });
    assert.equal(good.status, 200, name);
    assert.equal(
      createHash("sha256")
        .update(Buffer.from(await good.arrayBuffer()))
        .digest("hex"),
      m.files[name].sha256,
    );
    for (fault of ["same-size", "oversize", "type", "missing"]) {
      const denied = await productionWorkspaceRoute(req("/workspace-runtime/" + name), env, {
        release: pinned,
      });
      assert.equal(denied.status, 404, `${name} ${fault}`);
      cases++;
    }
  }
  assert.equal(cases, 44);
  assert.deepEqual(calls, []);
});

test("section-config is a separate presentation boolean: off unless the workspace proof holds and the switch is exactly on (#69)", async () => {
  const path = "/api/studio/section-config";
  const read = async (env, init) =>
    (await productionWorkspaceRoute(req(path, init), env, { release })).json();
  const { env, calls } = envFixture();
  assert.deepEqual(await read(env), { sectionEditingEnabled: false });
  for (const value of ["true", "ON", "", "1"]) {
    env.WORKSPACE_SECTION_EDITING = value;
    assert.deepEqual(await read(env), { sectionEditingEnabled: false }, value);
  }
  env.WORKSPACE_SECTION_EDITING = "on";
  assert.deepEqual(await read(env), { sectionEditingEnabled: true });
  // The workspace config keeps its exact one-key shape.
  assert.deepEqual(
    await (await productionWorkspaceRoute(req("/api/studio/config"), env, { release })).json(),
    { workspaceMountEnabled: true },
  );
  // No workspace proof: false even with the switch on.
  const stale = envFixture().env;
  stale.WORKSPACE_SECTION_EDITING = "on";
  stale.WORKSPACE_MOUNT_ENABLED = "false";
  const off = await productionWorkspaceRoute(req(path), stale, { release });
  assert.ok(off === null || (await off.json()).sectionEditingEnabled === false);
  // Cross-site, query or bearer requests are refused before any proof work.
  calls.length = 0;
  for (const init of [
    { headers: { Origin: "https://evil.example" } },
    { headers: { "Sec-Fetch-Site": "cross-site" } },
    { headers: { Authorization: "Bearer x" } },
  ]) {
    const r = await productionWorkspaceRoute(req(path, init), env, { release });
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { sectionEditingEnabled: false });
  }
  const q = await productionWorkspaceRoute(req(path + "?on=1"), env, { release });
  assert.equal(q.status, 403);
  const post = await productionWorkspaceRoute(req(path, { method: "POST" }), env, { release });
  assert.equal(post.status, 405);
  assert.deepEqual(calls, []);
  assert.ok(!calls.includes("inference"));
});

test("the default Worker answers section-config false, whatever the switch says", async () => {
  const { env } = envFixture();
  env.WORKSPACE_SECTION_EDITING = "on";
  const r = await worker.fetch(req("/api/studio/section-config"), env);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(await r.json(), { sectionEditingEnabled: false });
  const bare = await worker.fetch(req("/api/studio/section-config"), {});
  assert.deepEqual(await bare.json(), { sectionEditingEnabled: false });
});

test("optional independently pinned rolling schemas allow compatible old/new proof, never flag-only or forged mode", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const type of ["table", "index", "trigger"])
    for (const row of schemaProof.rows) if (row.type === type) sql.exec(row.sql);
  const ddl = await readFile(
    new URL(
      "../local-production-review/migration-draft/workspace-rolling-autosave.proposed.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const publication = await readFile(
    new URL("../migrations/0013_publication.sql", import.meta.url),
    "utf8",
  );
  const { productionSchemaDigest, productionSchemaQuery } = await import(
    "../src/workspace/schema-attestation.mjs"
  );
  const compatible = {
    ...release,
    publishingSchemaSha256: RELEASE_WORKSPACE_ASSETS.publishingSchemaSha256,
    rollingSchemaSha256: "61b5485be4bceea9bec929660354d7e7b929d0b25f55f7985ab74b2cafcfb234",
    rollingPublishingSchemaSha256:
      "2c221ac6d22df6715844e3576c2c3bf6ecace55cb6578ca6fbbef81b8ebf67e0",
  };
  const { env } = envFixture();
  env.WORKSPACE_ROLLING_AUTOSAVE = "on";
  const verify = (desc = compatible) =>
    verifyProductionWorkspace({ env, release: desc, request: req("/api/studio/config") });
  const old = await verify();
  assert.ok(old);
  assert.deepEqual(workspaceRollingCapability(old.mode), { available: false, writeAllowed: false });
  assert.deepEqual(workspaceRollingCapability({ available: true, writeAllowed: true }), {
    available: false,
    writeAllowed: false,
  });
  sql.exec(ddl);
  env.fixtureSchema = sql.prepare(productionSchemaQuery).all();
  assert.equal(await productionSchemaDigest(env.fixtureSchema), compatible.rollingSchemaSha256);
  assert.equal(await verify(release), null, "old-only descriptor must refuse migrated schema");
  assert.equal(
    await verify({ ...compatible, rollingPublishingSchemaSha256: undefined }),
    null,
    "partial pin is invalid",
  );
  const newState = await verify();
  assert.ok(newState);
  assert.equal(newState.publishingSchema, false);
  assert.deepEqual(workspaceRollingCapability(newState.mode), {
    available: true,
    writeAllowed: true,
  });
  env.WORKSPACE_ROLLING_AUTOSAVE = "off";
  assert.deepEqual(workspaceRollingCapability((await verify()).mode), {
    available: true,
    writeAllowed: false,
  });
  sql.exec(publication);
  env.fixtureSchema = sql.prepare(productionSchemaQuery).all();
  assert.equal(
    await productionSchemaDigest(env.fixtureSchema),
    compatible.rollingPublishingSchemaSha256,
  );
  const published = await verify();
  assert.ok(published);
  assert.equal(published.publishingSchema, true);
  assert.deepEqual(workspaceRollingCapability(published.mode), {
    available: true,
    writeAllowed: false,
  });
  env.fixtureSchema = env.fixtureSchema.filter(
    (row) => row.name !== "workspace_rolling_draft_usage_delete",
  );
  assert.equal(await verify(), null, "changed trigger must fail exact schema pin");
});

test("metadata compatibility rehearsal pins every exact old/new variant without flag-only admission", async (t) => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const rolling = await read(
    "../local-production-review/migration-draft/workspace-rolling-autosave.proposed.sql",
  );
  const publishing = await read("../migrations/0013_publication.sql");
  const metadata = await read(
    "../local-production-review/migration-draft/workspace-project-metadata.proposed.sql",
  );
  const { productionSchemaDigest, productionSchemaQuery } = await import(
    "../src/workspace/schema-attestation.mjs"
  );
  // Independently constructed synthetic descriptors only; not serving constants.
  const pins = {
    base: "702a716ba048592f467576965dcd02ee80f5dd491941400f26239935008573e2",
    publishing: "9e930f0a9902a841416f3259bab3c9e52693f598baaf880b0042646bfbb5e863",
    rolling: "7ab4462d4fbca76ae680c8b9133f0b11f92f47e250f479ae5f4b62eb45fd508e",
    rollingPublishing: "ed4fd9053980fb12037dec42a3252902a789103bfb4136f854937b061b33a646",
  };
  const previous = {
    ...release,
    publishingSchemaSha256: RELEASE_WORKSPACE_ASSETS.publishingSchemaSha256,
    rollingSchemaSha256: RELEASE_WORKSPACE_ASSETS.rollingSchemaSha256,
    rollingPublishingSchemaSha256: RELEASE_WORKSPACE_ASSETS.rollingPublishingSchemaSha256,
  };
  const compatible = { ...previous, metadataSchemaPins: pins };
  const { env } = envFixture();
  env.WORKSPACE_PROJECT_METADATA = "on";
  env.WORKSPACE_ROLLING_AUTOSAVE = "on";
  const verify = (desc = compatible) =>
    verifyProductionWorkspace({ env, release: desc, request: req("/api/studio/config") });
  assert.deepEqual(workspaceMetadataCapability({ available: true, writeAllowed: true }), {
    available: false,
    writeAllowed: false,
  });
  for (const [variant, r, p, pin] of [
    ["base", false, false, previous.schemaSha256],
    ["publishing", false, true, previous.publishingSchemaSha256],
    ["rolling", true, false, previous.rollingSchemaSha256],
    ["rollingPublishing", true, true, previous.rollingPublishingSchemaSha256],
  ]) {
    const sql = new DatabaseSync(":memory:");
    t.after(() => sql.close());
    for (const type of ["table", "index", "view", "trigger"])
      for (const row of schemaProof.rows.filter((row) => row.type === type)) sql.exec(row.sql);
    if (r) sql.exec(rolling);
    if (p) sql.exec(publishing);
    env.fixtureSchema = sql.prepare(productionSchemaQuery).all();
    assert.equal(await productionSchemaDigest(env.fixtureSchema), pin);
    const before = await verify();
    assert.ok(before, variant + " old");
    assert.equal(before.publishingSchema, p);
    assert.deepEqual(workspaceRollingCapability(before.mode), { available: r, writeAllowed: r });
    assert.deepEqual(workspaceMetadataCapability(before.mode), {
      available: false,
      writeAllowed: false,
    });
    sql.exec(metadata);
    env.fixtureSchema = sql.prepare(productionSchemaQuery).all();
    assert.equal(await productionSchemaDigest(env.fixtureSchema), pins[variant]);
    assert.equal(await verify(previous), null, "old descriptor refuses a changed source");
    assert.equal(await verify({ ...compatible, metadataSchemaPins: { base: pins.base } }), null);
    assert.equal(
      await verify({ ...compatible, metadataSchemaPins: { ...pins, base: previous.schemaSha256 } }),
      null,
    );
    const after = await verify();
    assert.ok(after, variant + " upgraded");
    assert.equal(after.publishingSchema, p);
    assert.deepEqual(workspaceRollingCapability(after.mode), { available: r, writeAllowed: r });
    assert.deepEqual(workspaceMetadataCapability(after.mode), {
      available: true,
      writeAllowed: true,
    });
    env.WORKSPACE_PROJECT_METADATA = "off";
    assert.deepEqual(workspaceMetadataCapability((await verify()).mode), {
      available: true,
      writeAllowed: false,
    });
    env.WORKSPACE_PROJECT_METADATA = "on";
    env.fixtureSchema = env.fixtureSchema.filter(
      (row) => row.name !== "workspace_metadata_erasure_guard",
    );
    assert.equal(await verify(), null, "removed guard refuses exact pin");
  }
});
