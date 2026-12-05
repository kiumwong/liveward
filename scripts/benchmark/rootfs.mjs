// Minimal allowlisted filesystem + credential-free child environment for
// the offline audit harness (finding 3 of ChatGPT's PR #34 review).
//
// The first draft only bind-masked selected host paths, leaving the rest of
// the host filesystem mounted inside the namespace. This revision replaces
// masking with a chroot into a root filesystem built from an explicit
// allowlist: the Chrome install directory, the system library directories,
// the font directories, fresh /dev /proc /sys /tmp, the restricted
// benchmark workspace (read-write), and synthetic /etc/passwd, /etc/group
// and empty /etc/shadow, /etc/gshadow. No home directory, no credential
// path and no other host directory exists inside the new root. The agent
// enters the new root (via the `chroot(1)` command, see the correction
// below) after the loopback, route and canary checks and before Chrome is
// launched or any document rendered, so isolation is proven on synthetic
// inputs before captured content is rendered. The old root stays mounted
// but is unreachable after the chroot (pivot_root is a possible future
// hardening; the process cannot traverse outside its new root).
//
// CORRECTION (revision 2): `process.chroot` does NOT exist in modern Node
// — it is `undefined` on Node 22 and Node 24 (verified: `typeof
// process.chroot === "undefined"`), so the old applyMinimalRootfs could
// never chroot; it always threw "process.chroot is unavailable". The
// chroot is therefore done with the `chroot(1)` OS command, a supported
// launcher: the namespace agent builds the rootfs (buildMinimalRootfs),
// stages its own code into the workspace, then re-execs itself inside the
// new root as `chroot <rootfs> <node> <staged-agent> --inside`. The Node
// binary is bind-mounted into the rootfs at its own path (planMinimalRootfs
// `nodeBin`) so the inner agent can run. The inner agent's first act is
// the sentinel check — the host-only sentinel must be absent inside the
// new root — which proves the chroot happened before Chrome is launched or
// any document rendered. The `chroot(1)` path is proven by the subprocess
// test in tests/benchmark-rootfs.test.mjs (real chroot command, real Node,
// synthetic sentinel) and by the E2E fixture gate in CI.
//
// The file-access probe is a dedicated benign host-only sentinel, not the
// passwd file: the harness creates a sentinel file on the host (outside the
// workspace and outside every allowlisted path) and verifies it exists
// before launching the agent; the agent then requires it to be absent
// (ENOENT) after the chroot, and requires a fetch() of it from the audited
// document to reject. Both checks are deterministic — no timed navigation,
// no body-text comparison.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

export class RootfsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RootfsError";
    this.code = code;
  }
}

export const SENTINEL_PREFIX = "liveward-bench-sentinel-";

// Synthetic identity files inside the new root: root + the browser uid
// only, so name resolution works while no host user or credential data is
// visible. Shadow files are empty (they do not exist on the host side of
// the allowlist at all).
export const MASK_PASSWD =
  "root:x:0:0:root:/root:/bin/sh\nbenchmark:x:1000:1000:benchmark:/tmp:/usr/sbin/nologin\n";
export const MASK_GROUP = "root:x:0:\nbenchmark:x:1000:\n";

// Paths that must never appear in the allowlist, even indirectly.
const CREDENTIAL_PATHS = Object.freeze(["/etc/shadow", "/etc/gshadow", "/root", "/home"]);

function isUnder(path, parent) {
  return path === parent || path.startsWith(parent + sep);
}

// Child environment: only the allowlisted names survive, with fixed safe
// values. The host PATH is replaced (a hostile PATH could redirect the
// `mount`/`ip` lookups the agent makes before the chroot), HOME points at
// a scratch directory inside the workspace, and no credential or CI variable
// is inherited.
export function scrubEnvironment(env, { home }) {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: env.LANG ?? "C.UTF-8",
    LC_ALL: env.LC_ALL ?? "C.UTF-8",
    LANGUAGE: env.LANGUAGE ?? "en",
    TZ: env.TZ ?? "UTC",
    TMPDIR: home,
    HOME: home,
    USER: "benchmark",
    LOGNAME: "benchmark",
  };
}

// Build the mount plan for the minimal root. Pure (no filesystem writes
// except resolving the Chrome install directory): the plan is unit-testable
// and the agent refuses to chroot a plan that fails validation.
// `nodeBin` (optional) is the absolute path of the Node binary to
// bind-mount into the rootfs as a FILE, so the inner agent (re-exec'd via
// `chroot(1)`) can run Node inside the new root. Node's shared libraries
// live in /lib and /usr/lib, which are already allowlisted.
export function planMinimalRootfs({
  chromeBin,
  chromeInstallDir,
  workspaceDir,
  workDir,
  nodeBin = null,
}) {
  if (typeof chromeBin !== "string" || !chromeBin)
    throw new RootfsError("rootfs_invalid", "a resolved Chrome binary path is required");
  if (typeof chromeInstallDir !== "string" || !chromeInstallDir)
    throw new RootfsError("rootfs_invalid", "a Chrome install directory is required");
  if (typeof workspaceDir !== "string" || !workspaceDir)
    throw new RootfsError("rootfs_invalid", "a benchmark workspace directory is required");
  if (typeof workDir !== "string" || !workDir)
    throw new RootfsError("rootfs_invalid", "a run work directory is required");
  if (nodeBin !== null && (typeof nodeBin !== "string" || !nodeBin.startsWith("/")))
    throw new RootfsError("rootfs_invalid", "nodeBin must be an absolute path");
  const workspace = resolve(workspaceDir);
  const work = resolve(workDir);
  const chromeDir = resolve(chromeInstallDir);
  const chrome = resolve(chromeBin);
  if (!isUnder(chrome, chromeDir))
    throw new RootfsError(
      "rootfs_invalid",
      `Chrome binary ${chrome} is outside its install directory ${chromeDir}`,
    );
  if (!isUnder(work, workspace))
    throw new RootfsError(
      "rootfs_invalid",
      `work directory ${work} is outside the benchmark workspace ${workspace}`,
    );
  const rootfsDir = join(work, "rootfs");
  // Read-only system mounts + the read-write workspace. Every source is
  // checked against the credential deny-list below.
  const mounts = [
    { source: chromeDir, target: chromeDir, readOnly: true, kind: "bind" },
    { source: "/lib", target: "/lib", readOnly: true, kind: "bind" },
    { source: "/lib64", target: "/lib64", readOnly: true, kind: "bind" },
    { source: "/usr/lib", target: "/usr/lib", readOnly: true, kind: "bind" },
    { source: "/usr/share/fonts", target: "/usr/share/fonts", readOnly: true, kind: "bind" },
    { source: "/etc/fonts", target: "/etc/fonts", readOnly: true, kind: "bind" },
    { source: workspace, target: workspace, readOnly: false, kind: "bind" },
  ];
  if (nodeBin) {
    const node = resolve(nodeBin);
    mounts.push({ source: node, target: node, readOnly: true, kind: "file" });
  }
  const specialMounts = [
    { kind: "tmpfs", target: "/dev" },
    { kind: "tmpfs", target: "/tmp" },
    { kind: "proc", target: "/proc" },
    { kind: "sysfs", target: "/sys" },
  ];
  // Safe device nodes bind-mounted individually (mknod is not available
  // inside a user namespace); the workspace tmpfs gives Chrome its /tmp.
  const devices = [
    "/dev/null",
    "/dev/zero",
    "/dev/full",
    "/dev/random",
    "/dev/urandom",
    "/dev/tty",
  ];
  const syntheticFiles = [
    { path: "/etc/passwd", content: MASK_PASSWD },
    { path: "/etc/group", content: MASK_GROUP },
    { path: "/etc/shadow", content: "" },
    { path: "/etc/gshadow", content: "" },
  ];
  for (const mount of mounts) {
    // A single-file bind-mount (the Node binary) exposes exactly that one
    // file, so it cannot leak a credential directory even when the binary
    // lives under a credential path (e.g. an operator Node installed in
    // $HOME). Directory mounts are still refused if they overlap a
    // credential path.
    if (mount.kind === "file") continue;
    for (const denied of CREDENTIAL_PATHS) {
      if (isUnder(resolve(mount.source), denied) || isUnder(denied, resolve(mount.source)))
        throw new RootfsError(
          "rootfs_invalid",
          `allowlisted mount ${mount.source} overlaps credential path ${denied}`,
        );
    }
  }
  const home = process.env.HOME;
  if (home) {
    for (const mount of mounts) {
      // Same single-file exemption as the credential-path check above:
      // the Node binary alone cannot leak the home directory.
      if (mount.kind === "file") continue;
      if (isUnder(resolve(mount.source), resolve(home)) && resolve(mount.source) !== workspace)
        throw new RootfsError(
          "rootfs_invalid",
          `allowlisted mount ${mount.source} overlaps the operator home directory`,
        );
    }
  }
  return {
    rootfsDir,
    workspace,
    workDir: work,
    chromeBin: chrome,
    chromeInstallDir: chromeDir,
    nodeBin: nodeBin ? resolve(nodeBin) : null,
    mounts,
    specialMounts,
    devices,
    syntheticFiles,
  };
}

async function bindMount(run, source, target, readOnly) {
  await mkdir(dirname(target), { recursive: true });
  await run("mount", ["--bind", source, target]);
  if (readOnly) await run("mount", ["-o", "remount,ro,bind", target]);
}

// Build a plan's rootfs: create the mount points, bind-mount the
// allowlisted directories (read-only except the workspace), mount the
// virtual filesystems, bind-mount the device nodes, and write the synthetic
// identity files. `run` executes host commands (injectable for tests).
// This function does NOT chroot: the chroot is done by the `chroot(1)`
// command, which re-execs the agent inside the new root (see the header
// note — `process.chroot` does not exist in modern Node). Any failure here
// throws and the agent aborts before Chrome is launched or any document
// rendered — except /proc and /sys, which are best-effort: mounting a fresh
// proc/sysfs requires a pid namespace the user namespace owns plus a kernel
// that permits it, and some restricted environments (this sandbox) deny it.
// A skipped /proc or /sys is recorded in the returned specialMounts and in
// the agent's rootfs check entry; Chrome's launch is then the arbiter
// (if Chrome needs /proc and it is absent, the launch fails closed with a
// clear error). Bind mounts, the /dev and /tmp tmpfs mounts and the device
// nodes are required and fail closed.
export async function buildMinimalRootfs(plan, { run }) {
  if (typeof run !== "function")
    throw new RootfsError("rootfs_unavailable", "a host command runner is required");
  const { rootfsDir } = plan;
  await mkdir(rootfsDir, { recursive: true });
  const target = (path) => join(rootfsDir, path);
  // Special mounts FIRST: the virtual filesystems (/dev, /tmp, /proc,
  // /sys) must exist before anything is mounted on top of them. In
  // particular, a workspace under /tmp would be shadowed if the /tmp tmpfs
  // were mounted after the workspace bind-mount; mounting the virtual
  // filesystems first keeps every bind mount visible.
  const specialMounts = [];
  for (const special of plan.specialMounts) {
    await mkdir(target(special.target), { recursive: true });
    try {
      await run("mount", ["-t", special.kind, special.kind, target(special.target)]);
      specialMounts.push({ kind: special.kind, target: special.target, status: "mounted" });
    } catch (error) {
      if (special.kind === "proc" || special.kind === "sysfs") {
        specialMounts.push({
          kind: special.kind,
          target: special.target,
          status: "skipped",
          reason: String(error?.message ?? error).slice(0, 200),
        });
      } else {
        throw error;
      }
    }
  }
  for (const mount of plan.mounts) {
    if (mount.kind === "file") {
      // A file bind-mount needs the target file to exist first.
      await mkdir(dirname(target(mount.target)), { recursive: true });
      await writeFile(target(mount.target), "");
    } else {
      await mkdir(target(mount.target), { recursive: true });
    }
    await bindMount(run, mount.source, target(mount.target), mount.readOnly);
  }
  for (const device of plan.devices) {
    await writeFile(target(device), "");
    await run("mount", ["--bind", device, target(device)]);
  }
  for (const file of plan.syntheticFiles) {
    await mkdir(dirname(target(file.path)), { recursive: true });
    await writeFile(target(file.path), file.content, { mode: 0o644 });
  }
  return { rootfsDir, mode: "chroot", specialMounts };
}

// The argv for re-execing the agent inside the new root with the `chroot(1)`
// command: chroot <rootfs> <node> <script> <args...>. The caller spawns it
// and waits for the result file the inner agent writes.
export function chrootArgv({ rootfsDir, nodeBin, script, args = [] }) {
  if (typeof rootfsDir !== "string" || !rootfsDir)
    throw new RootfsError("rootfs_invalid", "a rootfs directory is required");
  if (typeof nodeBin !== "string" || !nodeBin)
    throw new RootfsError("rootfs_invalid", "a Node binary path is required");
  if (typeof script !== "string" || !script)
    throw new RootfsError("rootfs_invalid", "an agent script path is required");
  return ["chroot", rootfsDir, nodeBin, script, ...args];
}

// Deterministic sentinel check, run after the chroot: the sentinel must not
// exist inside the new root (ENOENT). A sentinel inside the workspace would
// be visible by design, so that is a configuration error, not a pass.
export async function checkSentinel(sentinelPath, workspaceDir) {
  if (typeof sentinelPath !== "string" || !sentinelPath)
    throw new RootfsError("sentinel_missing", "no sentinel path was supplied");
  const workspace = resolve(workspaceDir);
  const sentinel = resolve(sentinelPath);
  if (isUnder(sentinel, workspace))
    throw new RootfsError(
      "sentinel_invalid",
      "the sentinel must live outside the benchmark workspace",
    );
  const info = await stat(sentinel).catch((error) =>
    error?.code === "ENOENT" ? null : Promise.reject(error),
  );
  if (info !== null)
    throw new RootfsError(
      "sentinel_visible",
      "the host-only sentinel is visible inside the namespace; isolation failed",
    );
  return { check: "sentinel", status: "pass" };
}

export async function readSentinelHostSide(sentinelPath) {
  return readFile(sentinelPath, "utf8");
}
