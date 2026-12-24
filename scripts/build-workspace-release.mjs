// Qualified production asset build for the pinned V0.5.9 release descriptor.
// Derives public/workspace-runtime from the reviewed src/workspace graph and
// refuses anything else. `--check` verifies the committed bytes without writing.
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, lstat } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";

const target = fileURLToPath(new URL("../public/workspace-runtime/", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function buildWorkspaceRelease({ check = false, outputDir = target } = {}) {
  const stage = await mkdtemp(join(await realpath(tmpdir()), "lw-workspace-release-"));
  try {
    const manifest = await stageWorkspaceBrowserAssets({ mode: "production", outputDir: stage });
    const names = (await readdir(stage)).sort();
    if (manifest.mode !== "production" || names.length !== Object.keys(manifest.files).length + 1)
      throw Error("Unexpected production workspace build");
    const built = new Map();
    for (const name of names) built.set(name, await readFile(join(stage, name)));
    if (check) {
      const present = (await readdir(outputDir).catch(() => [])).sort();
      if (JSON.stringify(present) !== JSON.stringify(names))
        throw Error("Committed workspace runtime file set differs from the reviewed build");
      for (const [name, bytes] of built) {
        const entry = await lstat(join(outputDir, name));
        if (
          !entry.isFile() ||
          entry.isSymbolicLink() ||
          !bytes.equals(await readFile(join(outputDir, name)))
        )
          throw Error("Committed workspace runtime differs from the reviewed build: " + name);
      }
    } else {
      await mkdir(outputDir, { recursive: true });
      for (const name of await readdir(outputDir))
        if (!built.has(name)) throw Error("Unexpected file in workspace runtime: " + name);
      for (const [name, bytes] of built) await writeFile(join(outputDir, name), bytes);
    }
    return { manifestSha256: sha(built.get("manifest.json")), files: names.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && args[0] !== "--check"))
    throw Error("Usage: build-workspace-release.mjs [--check]");
  console.log(JSON.stringify(await buildWorkspaceRelease({ check: args[0] === "--check" })));
}
