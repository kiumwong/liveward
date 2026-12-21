import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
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
  assert.equal(Object.keys(manifest.files).length, 10);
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
  assert.equal(Object.keys(manifest.files).length, 10);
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
