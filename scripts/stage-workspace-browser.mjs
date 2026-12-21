// Explicit local candidate only. One browser module graph, derived from src;
// no default network, production Worker routing, dependency or activation.
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dependencies = Object.freeze({
  "studio-binding-reader.mjs": [],
  "studio-binding-controller.mjs": ["studio-buffer.mjs"],
  "studio-buffer.mjs": ["document.mjs"],
  "document.mjs": [],
  "studio-bound-client.mjs": [
    "studio-bound-transport.mjs",
    "studio-bound-journal.mjs",
    "studio-save-client.mjs",
  ],
  "studio-bound-transport.mjs": [],
  "studio-bound-journal.mjs": ["studio-journal.mjs"],
  "studio-journal.mjs": [],
  "studio-save-client.mjs": ["document.mjs"],
});
const entry = [
  'export { createStudioBindingReader } from "./studio-binding-reader.mjs";',
  'export { createStudioBindingController, connectStudioBindingLifecycle } from "./studio-binding-controller.mjs";',
  'export { captureBoundWorkspaceClient } from "./studio-bound-client.mjs";',
  "",
].join("\n");
const expected = [...Object.keys(dependencies), "entry.mjs", "manifest.json"].sort();
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function stageWorkspaceBrowserAssets({ mode, outputDir } = {}) {
  if (mode !== "test" || typeof outputDir !== "string" || !outputDir)
    throw Error("Explicit local workspace browser output required");
  const files = new Map();
  for (const [name, allowed] of Object.entries(dependencies)) {
    const bytes = await readFile(new URL("../src/workspace/" + name, import.meta.url));
    const source = bytes.toString("utf8");
    // Fail closed if the reviewed graph changes. Actual module linking in
    // browser/Node fixtures independently verifies the static import graph.
    const imports = [...source.matchAll(/^\s*import\s+[^;]+?\sfrom\s+["']\.\/([^"']+)["'];/gm)].map(
      (m) => m[1],
    );
    const importCount = [...source.matchAll(/^\s*import\s/gm)].length;
    if (
      importCount !== imports.length ||
      /\bimport\s*\(/.test(source) ||
      /^\s*export\s+[^;]+?\sfrom\s/m.test(source) ||
      JSON.stringify(imports.sort()) !== JSON.stringify([...allowed].sort())
    )
      throw Error("Unexpected workspace browser dependency: " + name);
    files.set(name, bytes);
  }
  files.set("entry.mjs", Buffer.from(entry));
  const manifest = {
    version: 1,
    mode: "test",
    files: Object.fromEntries(
      [...files]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, bytes]) => [name, { sha256: sha(bytes), bytes: bytes.length }]),
    ),
  };
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
  await mkdir(outputDir, { recursive: true });
  if (!(await lstat(outputDir)).isDirectory() || (await lstat(outputDir)).isSymbolicLink())
    throw Error("Unsafe workspace browser output");
  // Never remove unrelated files, or write through a symlink.
  for (const name of await readdir(outputDir)) {
    if (!expected.includes(name) || !(await lstat(join(outputDir, name))).isFile())
      throw Error("Unexpected workspace browser output: " + name);
  }
  for (const [name, bytes] of files) await writeFile(join(outputDir, name), bytes);
  return manifest;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--test-only")
    throw Error("Usage: stage-workspace-browser.mjs --test-only");
  // Keep CLI rehearsal output outside the static asset tree. The fixture
  // maps its own temporary directory to the virtual browser URL.
  const tempRoot = await realpath(tmpdir());
  const publicRoot = await realpath(fileURLToPath(new URL("../public/", import.meta.url)));
  const fromPublic = relative(publicRoot, tempRoot);
  if (
    !fromPublic ||
    (!isAbsolute(fromPublic) && fromPublic !== ".." && !fromPublic.startsWith(".." + sep))
  )
    throw Error("Temporary staging root must be outside public assets");
  const outputDir = await mkdtemp(join(tempRoot, "lw-workspace-stage-"));
  try {
    await stageWorkspaceBrowserAssets({ mode: "test", outputDir });
    console.log(outputDir);
  } catch (error) {
    await rm(outputDir, { recursive: true, force: true });
    throw error;
  }
}
