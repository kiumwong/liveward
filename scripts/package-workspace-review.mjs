// Offline, non-deployable review artifact. No credentials, Wrangler config,
// migration runner, test assets, or deploy command are included.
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
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";
import { buildWorkspaceRelease } from "./build-workspace-release.mjs";
import { RELEASE_WORKSPACE_ASSETS } from "../src/workspace-production-router.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const assetExtensions = new Set([".js", ".mjs", ".css", ".html", ".webp"]);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function walk(dir, base, allow, result, skip = []) {
  for (const name of (await readdir(dir)).sort()) {
    const p = join(dir, name),
      rel = relative(base, p).split(sep).join("/");
    const stat = await lstat(p);
    if (stat.isSymbolicLink()) throw Error("Symbolic link in review input");
    if (stat.isDirectory()) {
      // The committed production runtime is verified against a fresh build and
      // packaged from that build, never copied from the static tree.
      if (skip.includes(rel)) continue;
      if (rel === "generated" || rel === "workspace-runtime" || name.startsWith(".")) {
        throw Error("Unexpected asset directory");
      }
      await walk(p, base, allow, result);
    } else if (stat.isFile() && allow(rel)) result.set(rel, await readFile(p));
    else throw Error("Unexpected review input: " + rel);
  }
}
export async function packageWorkspaceReview() {
  void RELEASE_WORKSPACE_ASSETS;
  const output = await mkdtemp(join(await realpath(tmpdir()), "lw-workspace-review-"));
  try {
    await buildWorkspaceRelease({ check: true });
    const stage = join(output, "runtime-input");
    await stageWorkspaceBrowserAssets({ mode: "production", outputDir: stage });
    const files = new Map();
    const assets = new Map();
    await walk(
      join(root, "public"),
      join(root, "public"),
      (p) => p === ".assetsignore" || assetExtensions.has(extname(p)),
      assets,
      ["workspace-runtime"],
    );
    for (const [name, bytes] of assets) files.set("public/" + name, bytes);
    const server = new Map();
    await walk(join(root, "src"), join(root, "src"), (p) => extname(p) === ".mjs", server);
    for (const [name, bytes] of server) files.set("src/" + name, bytes);
    const runtime = new Map();
    await walk(stage, stage, (p) => p === "manifest.json" || extname(p) === ".mjs", runtime);
    for (const [name, bytes] of runtime) files.set("public/workspace-runtime/" + name, bytes);
    const manifest = {
      format: "liveward-local-workspace-review-v1",
      deployable: false,
      workspaceActivation: "disabled",
      proposedAssetDescriptor: {
        assetPath: "/workspace-runtime/manifest.json",
        manifestSha256: sha(runtime.get("manifest.json")),
      },
      files: Object.fromEntries(
        [...files]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, bytes]) => [name, { bytes: bytes.length, sha256: sha(bytes) }]),
      ),
    };
    for (const [name, bytes] of files) {
      const p = join(output, name);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, bytes, { flag: "wx" });
      if (sha(await readFile(p)) !== sha(bytes)) throw Error("Copy verification failed");
    }
    await rm(stage, { recursive: true, force: true });
    await writeFile(
      join(output, "review-manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      { flag: "wx" },
    );
    return { output, manifest };
  } catch (e) {
    await rm(output, { recursive: true, force: true });
    throw e;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) throw Error("No deployment arguments supported");
  const { output, manifest } = await packageWorkspaceReview();
  console.log(
    JSON.stringify({
      output,
      files: Object.keys(manifest.files).length,
      proposedAssetDescriptor: manifest.proposedAssetDescriptor,
      deployable: false,
    }),
  );
}
