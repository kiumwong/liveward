import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { stageWorkspaceBrowserAssets } from "../scripts/stage-workspace-browser.mjs";

test("staged browser graph is deterministic, exact and excludes server-only modules", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-browser-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = join(root, "a"),
    second = join(root, "b");
  const manifest = await stageWorkspaceBrowserAssets({ mode: "test", outputDir });
  assert.deepEqual(
    await stageWorkspaceBrowserAssets({ mode: "test", outputDir: second }),
    manifest,
  );
  assert.deepEqual(await stageWorkspaceBrowserAssets({ mode: "test", outputDir }), manifest);
  assert.equal(Object.keys(manifest.files).length, 11);
  assert.deepEqual(
    (await readdir(outputDir)).sort(),
    [...Object.keys(manifest.files), "manifest.json"].sort(),
  );
  for (const [name, description] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(outputDir, name));
    assert.deepEqual(bytes, await readFile(join(second, name)));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), description.sha256);
    assert.equal(bytes.length, description.bytes);
    if (name !== "entry.mjs")
      assert.deepEqual(bytes, await readFile(new URL("../src/workspace/" + name, import.meta.url)));
  }
  for (const name of [
    "account-binding.mjs",
    "actor-scope.mjs",
    "bound-http.mjs",
    "d1.mjs",
    "http.mjs",
    "revisions.mjs",
  ])
    assert.equal(Object.hasOwn(manifest.files, name), false);
  assert.equal(
    await readFile(join(outputDir, "manifest.json"), "utf8"),
    await readFile(join(second, "manifest.json"), "utf8"),
  );
});

test("explicit test gate and output guard refuse public mode, unrelated files and symlinks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-browser-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = join(root, "output");
  await assert.rejects(stageWorkspaceBrowserAssets({ mode: "public", outputDir }), /Explicit/);
  await assert.rejects(stageWorkspaceBrowserAssets({ outputDir }), /Explicit/);
  await stageWorkspaceBrowserAssets({ mode: "test", outputDir });
  const foreign = join(outputDir, "unrelated.txt");
  await writeFile(foreign, "preserve");
  await assert.rejects(stageWorkspaceBrowserAssets({ mode: "test", outputDir }), /Unexpected/);
  assert.equal(await readFile(foreign, "utf8"), "preserve");
  await rm(foreign);
  const target = join(root, "outside");
  await writeFile(target, "preserve target");
  await rm(join(outputDir, "entry.mjs"));
  await symlink(target, join(outputDir, "entry.mjs"));
  await assert.rejects(stageWorkspaceBrowserAssets({ mode: "test", outputDir }), /Unexpected/);
  assert.equal(await readFile(target, "utf8"), "preserve target");
});

test("generated entry links without shims, remains test-gated and performs canonical captured reads", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-browser-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await stageWorkspaceBrowserAssets({ mode: "test", outputDir: root });
  const entry = await import(pathToFileURL(join(root, "entry.mjs")).href);
  assert.deepEqual(
    Object.keys(entry).sort(),
    [
      "captureBoundWorkspaceClient",
      "connectStudioBindingLifecycle",
      "createStudioBindingController",
      "createStudioBindingReader",
    ].sort(),
  );
  let calls = [];
  const accountRef = "w1_" + "a".repeat(43),
    expiry = new Date(Date.now() + 60000).toISOString();
  const transport = async (path, init) => {
    calls.push([path, init.method, init.headers?.get("X-Liveward-Account-Ref")]);
    return path === "/api/workspace/account-binding"
      ? Response.json(
          { status: "authenticated", accountRef, expiresAt: expiry },
          { headers: { "Cache-Control": "no-store" } },
        )
      : Response.json({ projects: [] });
  };
  assert.throws(
    () => entry.createStudioBindingReader({ mode: "public", transport }),
    /test configuration/,
  );
  assert.equal(await entry.captureBoundWorkspaceClient({ mode: "public", transport }), null);
  assert.deepEqual(calls, []);
  const readBinding = entry.createStudioBindingReader({ mode: "test", transport });
  const controller = entry.createStudioBindingController({
    mode: "test",
    readBinding,
    hide: () => {},
  });
  t.after(() => controller.dispose());
  assert.equal((await controller.refresh()).status, "authenticated");
  const captured = await entry.captureBoundWorkspaceClient({
    mode: "test",
    controller,
    transport,
    readIndexedDB: () => undefined,
    name: "lw-test-stage",
  });
  assert.ok(captured);
  t.after(() => captured.close());
  assert.deepEqual(await captured.client.list(), { status: "ok", projects: [] });
  assert.deepEqual(calls, [
    ["/api/workspace/account-binding", "GET", undefined],
    ["/api/projects", "GET", accountRef],
  ]);
});

test("CLI staging uses a disposable temp directory outside production static assets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-stage-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/stage-workspace-browser.mjs", import.meta.url));
  const outputDir = execFileSync(process.execPath, [script, "--test-only"], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root },
  }).trim();
  assert.ok(outputDir.startsWith(join(root, "lw-workspace-stage-")));
  assert.equal((await readdir(root)).length, 1);
  const manifest = JSON.parse(await readFile(join(outputDir, "manifest.json"), "utf8"));
  assert.equal(manifest.mode, "test");
  assert.equal(Object.keys(manifest.files).length, 11);
  assert.equal(
    (await readFile(new URL("../public/.assetsignore", import.meta.url), "utf8")).trim(),
    "/generated/workspace/",
  );
});

test("CLI refuses an OS temp root resolving into public assets", () => {
  const script = fileURLToPath(new URL("../scripts/stage-workspace-browser.mjs", import.meta.url));
  const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, "--test-only"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TMPDIR: publicRoot, TEMP: publicRoot, TMP: publicRoot },
      }),
    (error) => error.stderr.includes("Temporary staging root must be outside public assets"),
  );
});

test("production rehearsal emits exact single-source graph with production-only entry marker and no public copy", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-browser-production-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = join(root, "a"),
    b = join(root, "b");
  const first = await stageWorkspaceBrowserAssets({ mode: "production", outputDir: a });
  const second = await stageWorkspaceBrowserAssets({ mode: "production", outputDir: b });
  assert.deepEqual(first, second);
  assert.equal(first.mode, "production");
  assert.equal(Object.keys(first.files).length, 11);
  for (const [name, d] of Object.entries(first.files)) {
    const body = await readFile(join(a, name));
    assert.equal(createHash("sha256").update(body).digest("hex"), d.sha256);
    assert.deepEqual(body, await readFile(join(b, name)));
  }
  const entry = await import(pathToFileURL(join(a, "entry.mjs")).href);
  assert.equal(typeof entry.productionMode, "symbol");
  const fetchFn = async (path) =>
    path === "/api/workspace/account-binding"
      ? Response.json(
          {
            status: "authenticated",
            accountRef: "w1_" + "a".repeat(43),
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
          { headers: { "Cache-Control": "private, no-store" } },
        )
      : Response.json({ projects: [] });
  const controller = entry.createStudioBindingController({
    mode: entry.productionMode,
    readBinding: entry.createStudioBindingReader({
      mode: entry.productionMode,
      transport: fetchFn,
    }),
    hide: () => {},
  });
  t.after(() => controller.dispose());
  assert.equal((await controller.refresh()).status, "authenticated");
  const client = await entry.captureBoundWorkspaceClient({
    mode: entry.productionMode,
    controller,
    transport: fetchFn,
    readIndexedDB: () => undefined,
    name: "lw-workspace-v1-test-rehearsal",
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  assert.equal((await client.client.list()).status, "ok");
  await client.close();
  assert.throws(() => entry.createStudioBindingReader({ mode: "production", transport: fetchFn }));
  await assert.rejects(
    stageWorkspaceBrowserAssets({
      mode: "production",
      outputDir: fileURLToPath(new URL("../public/workspace-runtime/", import.meta.url)).replace(
        /\/$/,
        "",
      ),
    }),
    /outside public/,
  );
});

test("both staging modes refuse static-tree destinations before creating nested output", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-stage-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
  const alias = join(root, "public-alias");
  await symlink(publicRoot, alias, "dir");
  const before = await readdir(publicRoot);
  for (const mode of ["test", "production"]) {
    for (const outputDir of [
      publicRoot,
      join(publicRoot, "guard", "nested"),
      join(alias, "guard", "nested"),
    ]) {
      await assert.rejects(stageWorkspaceBrowserAssets({ mode, outputDir }), /outside public/);
    }
    await stageWorkspaceBrowserAssets({ mode, outputDir: join(root, mode, "nested") });
    assert.equal((await readdir(join(root, mode, "nested"))).length, 12);
  }
  assert.deepEqual(await readdir(publicRoot), before);
});

test("both staging modes refuse hardlinked files without changing their external target", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-stage-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "sentinel");
  await writeFile(target, "preserve");
  for (const mode of ["test", "production"]) {
    const dest = join(root, mode);
    await mkdir(dest);
    await link(target, join(dest, "entry.mjs"));
    await assert.rejects(stageWorkspaceBrowserAssets({ mode, outputDir: dest }), /Unexpected/);
    assert.equal(await readFile(target, "utf8"), "preserve");
    assert.deepEqual(await readdir(dest), ["entry.mjs"]);
  }
});

test("both staging modes reject ambiguous parent segments and leaf aliases", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw-stage-normalize-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "target");
  await mkdir(target);
  const alias = join(root, "alias");
  await symlink(target, alias, "dir");
  for (const mode of ["test", "production"]) {
    await assert.rejects(
      stageWorkspaceBrowserAssets({ mode, outputDir: root + "/target/../stage" }),
      /Unsafe workspace browser output/,
    );
    await assert.rejects(
      stageWorkspaceBrowserAssets({ mode, outputDir: alias }),
      /Unsafe workspace browser output/,
    );
  }
  assert.deepEqual(await readdir(target), []);
  assert.deepEqual((await readdir(root)).sort(), ["alias", "target"]);
});
