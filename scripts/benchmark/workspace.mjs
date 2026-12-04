// Restricted-workspace path helpers for the benchmark runner and harness.
// Every artifact the runner or harness writes must stay inside the
// operator-controlled benchmark workspace (outside the repository), and
// artifact paths must be private by default. Symlinks are resolved before
// any prefix check so a symlinked run directory cannot escape the workspace.
import { chmod, mkdir, readlink, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

export class WorkspaceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export function assertWorkspaceOutsideRepo(workspaceDir) {
  const workspace = resolve(workspaceDir);
  const repo = resolve(process.cwd());
  if (workspace === repo || workspace.startsWith(repo + sep))
    throw new WorkspaceError(
      "workspace_in_repo",
      "the benchmark workspace must be outside the repository (restricted local storage)",
    );
  return workspace;
}

// Resolve a path the way the filesystem will: the nearest existing ancestor
// is realpath-resolved (symlinks) and the remainder appended. A target that
// does not exist yet is resolved through its parent. A symlink component is
// resolved even when its target is missing (dangling), so a symlinked run
// directory cannot escape the workspace.
export async function resolveWithinFs(targetPath) {
  let current = resolve(targetPath);
  const suffix = [];
  let hops = 0;
  for (;;) {
    if (hops++ > 40)
      throw new WorkspaceError("path_unresolvable", `too many symlinks resolving ${targetPath}`);
    // Resolve a symlink component itself, even if its target is missing.
    const linkTarget = await readlink(current).catch(() => null);
    if (linkTarget !== null) {
      current = resolve(dirname(current), linkTarget);
      continue;
    }
    try {
      const real = await realpath(current);
      return suffix.length ? resolve(real, ...suffix.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(targetPath);
      suffix.push(current.slice(parent.length + 1));
      current = parent;
    }
  }
}

// Require `targetPath` to resolve inside `workspaceDir` (or equal it).
// Symlink escapes are rejected because both sides are realpath-resolved.
export async function assertPathWithinWorkspace(workspaceDir, targetPath) {
  const workspace = await resolveWithinFs(workspaceDir);
  const target = await resolveWithinFs(targetPath);
  if (target !== workspace && !target.startsWith(workspace + sep))
    throw new WorkspaceError(
      "path_outside_workspace",
      `resolved path ${target} is outside the benchmark workspace ${workspace}`,
    );
  return target;
}

// Create a directory (parents included) and set it to a private mode.
// An existing directory owned by the operator is tightened to the mode.
export async function ensurePrivateDir(dir, mode = 0o700) {
  await mkdir(dir, { recursive: true, mode });
  await chmod(dir, mode);
  return dir;
}

// Tighten permissions on finished artifacts: files to 0o600, directories
// to 0o700. Missing paths are skipped; any other failure is reported
// (never thrown) so a permissions problem cannot mask an audit result —
// the outcome is recorded in the report instead.
export async function tightenArtifacts(entries) {
  const tightened = [];
  const failed = [];
  for (const { path, isDirectory } of entries) {
    try {
      await chmod(path, isDirectory ? 0o700 : 0o600);
      tightened.push(path);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      failed.push({ path, message: String(error?.message ?? error) });
    }
  }
  return { tightened, failed };
}

// Write a file that must be private from creation (mode 0o600).
export async function writePrivateFile(path, data, { flag = "w" } = {}) {
  await writeFile(path, data, { flag, mode: 0o600 });
}
