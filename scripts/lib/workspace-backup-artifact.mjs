// Disposable operator rehearsal. Call only on cleanly stopped local storage,
// with exclusive access to its directories until verified staging is handed
// to the frozen runtime. This does not attest a hosted backup export.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

const maxEntries = 128;
const maxBytes = 64 * 1024 * 1024;
const weakStages = new WeakMap();
const sha = (data) => createHash("sha256").update(data).digest("hex");
const nameOk = (name) => /^[A-Za-z0-9_.:@-]{1,160}$/.test(name) && name !== "." && name !== "..";
const sameFile = (a, b) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
export const backupDigestValid = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

async function walk(directory, { clone } = {}) {
  const paths = [];
  let bytes = 0,
    files = 0;
  const sourceRoot = await realpath(directory);
  if (!(await lstat(directory)).isDirectory()) throw Error("Unexpected backup root");
  async function visit(from, to, rel, depth) {
    if (depth > 12) throw Error("Backup depth exceeded");
    for (const name of (await readdir(from)).sort()) {
      if (!nameOk(name) || paths.length >= maxEntries) throw Error("Unsupported backup entry");
      const file = join(from, name),
        destination = to ? join(to, name) : null;
      const key = rel ? rel + "/" + name : name;
      if (basename(file) !== name) throw Error("Unexpected backup entry");
      const state = await lstat(file);
      if (state.isDirectory()) {
        paths.push(["directory", key]);
        if (destination) await mkdir(destination, { mode: 0o700 });
        await visit(file, destination, key, depth + 1);
        continue;
      }
      if (!state.isFile() || state.nlink !== 1 || state.size < 0 || state.size > maxBytes - bytes)
        throw Error("Unsupported backup object");
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      let body;
      try {
        const before = await handle.stat();
        if (!sameFile(state, before)) throw Error("Backup entry changed");
        body = Buffer.alloc(before.size);
        let offset = 0;
        while (offset < body.length) {
          const result = await handle.read(body, offset, body.length - offset, offset);
          if (!result.bytesRead) throw Error("Incomplete backup entry");
          offset += result.bytesRead;
        }
        if (!sameFile(before, await handle.stat())) throw Error("Backup entry changed");
      } finally {
        await handle.close();
      }
      bytes += body.length;
      files++;
      paths.push(["file", key, body.length, sha(body)]);
      if (destination) await writeFile(destination, body, { mode: 0o600, flag: "wx" });
    }
  }
  await visit(sourceRoot, clone, "", 0);
  if (!files) throw Error("Empty backup");
  return sha(JSON.stringify(["liveward-stopped-backup-v1", paths]));
}

// The independent custodian captures this before restore, from the stopped
// source artifact. Never substitute a digest derived from the restore input.
export function digestStoppedWorkspaceBackup(directory) {
  return walk(directory);
}

export async function stageVerifiedWorkspaceBackup(directory, parent, pin) {
  let stage;
  try {
    const { mode, sourceId, runId, artifactRef, artifactDigest } = pin ?? {};
    if (
      mode !== "test" ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(runId) ||
      !sourceIdValid(artifactRef) ||
      !backupDigestValid(artifactDigest)
    )
      return null;
    if (!(await lstat(directory)).isDirectory()) return null;
    const sourceRoot = await realpath(directory),
      stagingRoot = await realpath(parent);
    if (stagingRoot === sourceRoot || stagingRoot.startsWith(sourceRoot + "/")) return null;
    stage = await mkdtemp(join(stagingRoot, "verified-workspace-"));
    if (
      (await walk(sourceRoot, { clone: stage })) !== artifactDigest ||
      (await walk(stage)) !== artifactDigest
    )
      throw Error("Backup does not match independent pin");
    const capability = Object.freeze({ path: stage });
    weakStages.set(capability, { sourceId, runId, artifactRef, artifactDigest, target: null });
    return capability;
  } catch {
    if (stage) await rm(stage, { recursive: true, force: true });
    return null;
  }
}

// Only the operator that opens the verified private path can bind its D1
// handle. One capability cannot be moved to a different restore handle.
export function bindVerifiedWorkspaceBackup(capability, target) {
  const pin = weakStages.get(capability);
  if (!pin || pin.target !== null || !target) return false;
  pin.target = target;
  return true;
}

export function matchesVerifiedWorkspaceBackup(target, plan) {
  const pin = weakStages.get(plan?.backupStage);
  return (
    !!pin &&
    pin.target === target &&
    pin.sourceId === plan.sourceId &&
    pin.runId === plan.runId &&
    pin.artifactRef === plan.artifactRef &&
    pin.artifactDigest === plan.artifactDigest
  );
}
