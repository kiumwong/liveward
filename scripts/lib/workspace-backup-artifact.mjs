// Disposable operator rehearsal. Call only on cleanly stopped local storage,
// with exclusive access to its directories until verified staging is handed
// to the frozen runtime. This does not attest a hosted backup export.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Miniflare } from "miniflare";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

const maxEntries = 128;
const maxBytes = 64 * 1024 * 1024;
const weakStages = new WeakMap();
const maxActiveStages = 2;
const chunkBytes = 64 * 1024;
let activeStages = 0;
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
    const names = [];
    const dir = await opendir(from);
    for await (const entry of dir) {
      if (!nameOk(entry.name) || names.length + paths.length >= maxEntries)
        throw Error("Unsupported backup entry");
      names.push(entry.name);
    }
    for (const name of names.sort()) {
      if (paths.length >= maxEntries) throw Error("Backup entry limit exceeded");
      const file = join(from, name),
        destination = to ? join(to, name) : null;
      const key = rel ? rel + "/" + name : name;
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
      const digest = createHash("sha256");
      let output;
      try {
        const before = await handle.stat();
        if (!sameFile(state, before)) throw Error("Backup entry changed");
        if (destination) output = await open(destination, "wx", 0o600);
        const chunk = Buffer.alloc(Math.min(chunkBytes, Math.max(1, before.size)));
        let offset = 0;
        while (offset < before.size) {
          const wanted = Math.min(chunk.length, before.size - offset);
          const { bytesRead } = await handle.read(chunk, 0, wanted, offset);
          if (!bytesRead) throw Error("Incomplete backup entry");
          digest.update(chunk.subarray(0, bytesRead));
          if (output) {
            let copied = 0;
            while (copied < bytesRead) {
              const { bytesWritten } = await output.write(
                chunk,
                copied,
                bytesRead - copied,
                offset + copied,
              );
              if (!bytesWritten) throw Error("Incomplete staging write");
              copied += bytesWritten;
            }
          }
          offset += bytesRead;
        }
        if (!sameFile(before, await handle.stat())) throw Error("Backup entry changed");
        if (output) await output.sync();
      } finally {
        try {
          await handle.close();
        } finally {
          if (output) await output.close();
        }
      }
      bytes += state.size;
      files++;
      paths.push(["file", key, state.size, digest.digest("hex")]);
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
  let stage,
    taken = false;
  try {
    const { mode, sourceId, runId, artifactRef, artifactDigest } = pin ?? {};
    if (
      mode !== "test" ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(runId) ||
      !sourceIdValid(artifactRef) ||
      !backupDigestValid(artifactDigest) ||
      activeStages >= maxActiveStages
    )
      return null;
    activeStages++;
    taken = true;
    if (!(await lstat(directory)).isDirectory()) throw Error("Unexpected backup root");
    const sourceRoot = await realpath(directory),
      stagingRoot = await realpath(parent);
    if (stagingRoot === sourceRoot || stagingRoot.startsWith(sourceRoot + "/"))
      throw Error("Private stage required");
    stage = await mkdtemp(join(stagingRoot, "verified-workspace-"));
    if (
      (await walk(sourceRoot, { clone: stage })) !== artifactDigest ||
      (await walk(stage)) !== artifactDigest
    )
      throw Error("Backup does not match independent pin");
    const capability = Object.freeze({});
    weakStages.set(capability, {
      sourceId,
      runId,
      artifactRef,
      artifactDigest,
      path: stage,
      state: "staged",
      target: null,
    });
    return capability;
  } catch {
    try {
      if (stage) await rm(stage, { recursive: true, force: true });
      if (taken) activeStages--;
    } catch {
      // Quarantine any stage that could not be removed. Its slot stays held.
    }
    return null;
  }
}

export async function disposeUnopenedWorkspaceBackup(capability) {
  const pin = weakStages.get(capability);
  if (pin?.state !== "staged") return false;
  weakStages.delete(capability);
  try {
    await rm(pin.path, { recursive: true, force: true });
    activeStages--;
    return true;
  } catch {
    return false;
  }
}

// No caller-supplied D1 handle, runtime factory, path or public traffic.
// This opener owns the exact configuration of the disposable fixture.
export async function openVerifiedWorkspaceBackup(capability) {
  const pin = weakStages.get(capability);
  if (pin?.state !== "staged") return null;
  // Consume synchronously before any I/O; this token can never be reopened.
  pin.state = "opening";
  let runtime, registry, cleanupPromise;
  const close = () => {
    if (cleanupPromise) return cleanupPromise;
    weakStages.delete(capability);
    cleanupPromise = (async () => {
      try {
        if (runtime) await runtime.dispose();
        await rm(pin.path, { recursive: true, force: true });
        if (registry) await rm(registry, { recursive: true, force: true });
        activeStages--;
        return true;
      } catch {
        // A failed disposal means quarantine, not reuse or trusted recovery.
        return false;
      }
    })();
    return cleanupPromise;
  };
  try {
    if ((await walk(pin.path)) !== pin.artifactDigest) throw Error("Private backup stage changed");
    registry = await mkdtemp(join(dirname(pin.path), "workspace-restore-runtime-"));
    runtime = new Miniflare({
      resourcePersistencePath: pin.path,
      unsafeDevRegistryPath: registry,
      workers: [
        {
          config: {
            name: "workspace-frozen-restore-fixture",
            compatibilityDate: "2026-03-24",
            env: { DB: { type: "d1", id: "source-db" } },
            manifest: {
              mainModule: "restore.mjs",
              modules: {
                "restore.mjs": {
                  type: "esm",
                  contents: "export default {fetch(){return new Response(null,{status:404})}}",
                },
              },
            },
          },
        },
      ],
      cf: false,
    });
    const target = await runtime.getD1Database("DB");
    const [frozen, run] = await target.batch([
      target
        .prepare(
          "UPDATE deployment_identity SET restore_ready=0 WHERE singleton=1 AND id=? RETURNING restore_ready",
        )
        .bind(pin.sourceId),
      target
        .prepare(
          `INSERT INTO workspace_restore_run(singleton,source_id,run_id,artifact_ref,artifact_digest)
        SELECT 1,?1,?2,?3,?4 WHERE EXISTS (
          SELECT 1 FROM deployment_identity WHERE singleton=1 AND id=?1 AND restore_ready=0)
        RETURNING singleton`,
        )
        .bind(pin.sourceId, pin.runId, pin.artifactRef, pin.artifactDigest),
    ]);
    if (
      frozen?.success !== true ||
      frozen.results?.length !== 1 ||
      frozen.results[0].restore_ready !== 0 ||
      run?.success !== true ||
      run.results?.length !== 1
    )
      throw Error("Frozen backup identity not confirmed");
    pin.target = target;
    pin.state = "open";
    return Object.freeze({ target, close });
  } catch {
    await close();
    return null;
  }
}

export function matchesVerifiedWorkspaceBackup(target, plan) {
  const pin = weakStages.get(plan?.backupStage);
  return (
    pin?.state === "open" &&
    pin.target === target &&
    pin.sourceId === plan.sourceId &&
    pin.runId === plan.runId &&
    pin.artifactRef === plan.artifactRef &&
    pin.artifactDigest === plan.artifactDigest
  );
}
